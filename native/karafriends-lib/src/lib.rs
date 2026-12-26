#![allow(non_snake_case)]

mod pitch_detector;
mod pitch_framer;
mod reverb_module;

#[cfg(not(target_os = "linux"))]
use std::cmp::Ordering;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::{Arc, LazyLock, Mutex};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use itertools::{EitherOrBoth, Itertools};
use neon::prelude::Finalize;
use ringbuf::traits::{Consumer, Observer, Producer, Split};
use rubato::audioadapter_buffers::direct::InterleavedSlice;
use rubato::Resampler;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

// How many pitch-detection windows of headroom the input ring carries.
//
// Deep now, rather than just enough for jitter: nothing is discarded on the
// consumer side any more, so the ring has to hold whatever a renderer stall
// leaves unread. Forty windows is a full second at 48kHz (~176KB per mic),
// past which PitchFramer's own cap drops the oldest audio anyway.
const PITCH_RING_WINDOWS: usize = 40;

// The detector's analysis window, as a divisor of the sample rate: 1/40th of a
// second, 25ms. Bounded below by the lowest pitch worth resolving, already
// only two cycles at 80Hz, so it does not shrink.
const PITCH_WINDOW_DIVISOR: u32 = 40;

// How far the window slides between readings: 1/100th of a second, 10ms. This,
// not the window, is what sets how finely a *change* in pitch can be measured,
// and it is why vibrato rate was unmeasurable while the two were the same
// number. See pitch_framer.
const PITCH_HOP_DIVISOR: u32 = 100;

// Audio older than this is dropped unanalysed: a stall that long means the
// singer has moved on, and it bounds both the work one poll can do and the
// memory the framer holds.
const PITCH_MAX_BACKLOG_SECS: f32 = 1.0;

// How much of the mic may wait for the speakers without ever being needed, how
// much of that is left when it is more, and how often this is looked at.
const OUTPUT_MAX_BACKLOG_SECS: f32 = 0.010;
const OUTPUT_KEPT_BACKLOG_SECS: f32 = 0.005;
const OUTPUT_BACKLOG_CHECK_SECS: f32 = 5.0;

// Resampler chunk when the backend does not say how large its buffers are.
const DEFAULT_RESAMPLER_CHUNK: usize = 256;

/// Rounds a window length up to the next size the FFT is fast at: even, and
/// with no prime factor above 5.
///
/// The window doubles as the detector's FFT length (see PitchDetector, which
/// plans both transforms for it), and that length's factorisation decides
/// whether rustfft gets to use its mixed-radix butterflies or has to fall back
/// on Bluestein's. `sample_rate / 40` lands on a good size by luck, not by
/// design: 48000 gives 1200 (2^4 * 3 * 5^2), but **44100 gives 1103, which is
/// prime**. Measured on an M-series Mac, the three transforms one detect() runs
/// cost 31.6us at 1103 against 5.9us at 1200 and 4.3us at 1152 -- a 5-7x tax
/// paid by anyone whose mic happens to open at 44.1kHz, on the renderer's main
/// thread, 100 times a second per mic.
///
/// Rounding up rather than down keeps the window from dropping below the 25ms
/// floor the divisor above exists to hold. At 44.1kHz it moves 1103 -> 1152,
/// so the window grows by about 1ms.
fn fft_friendly_window(samples: usize) -> usize {
    fn is_smooth(mut n: usize) -> bool {
        for factor in [2, 3, 5] {
            while n.is_multiple_of(factor) {
                n /= factor;
            }
        }
        n == 1
    }
    // Even, because a real-input FFT of odd length has no radix-2 step at all.
    (samples..)
        .find(|&n| n.is_multiple_of(2) && is_smooth(n))
        .unwrap()
}

#[cfg(feature = "asio")]
static CPAL_ASIO_HOST: LazyLock<std::result::Result<cpal::Host, cpal::Error>> =
    LazyLock::new(|| cpal::host_from_id(cpal::HostId::Asio));

static INPUT_DEVICES: LazyLock<Mutex<HashMap<String, cpal::Device>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

enum DeviceType {
    #[cfg(feature = "asio")]
    Asio,
    Usb,
}

/// A mic that can be picked.
pub struct InputDeviceInfo {
    /// Its id, which stays the same: the mic is opened and remembered by it.
    pub name: String,
    /// What to call it on screen.
    pub label: String,
    pub channel_count: u16,
}

pub struct InputDevice {
    // The mic's stream and the speakers'. None once stopped.
    streams: Option<(cpal::Stream, cpal::Stream)>,
    pitch_rx: ringbuf::HeapCons<f32>,
    pitch_framer: pitch_framer::PitchFramer,
    // Shared with the input callback, which reads it every buffer. Gates only
    // the mic's path out to the speakers (dry + reverb); pitch tracking
    // always sees the raw mic signal.
    mic_output_enabled: Arc<AtomicBool>,
}

unsafe impl Send for InputDevice {}

impl Finalize for InputDevice {}

impl InputDevice {
    pub fn collect_devices() -> Result<Vec<InputDeviceInfo>> {
        // One device that won't open mustn't hide the others. ALSA lists plugins
        // that can't record, and a mic can be in use or have just been unplugged.
        let mut infos: Vec<_> = _input_devices()?
            .filter_map(|(input_device, device_type)| {
                let name = _device_name(&input_device, &device_type);
                let configs = match input_device.supported_input_configs() {
                    Ok(configs) => configs,
                    Err(e) => {
                        eprintln!("Leaving out input device {}: {}", name, e);
                        return None;
                    }
                };
                let (input_config, _) = best_config(configs, None)?;
                Some(InputDeviceInfo {
                    label: _device_label(&input_device, &device_type)
                        .unwrap_or_else(|| name.clone()),
                    name,
                    channel_count: input_config.channels,
                })
            })
            .collect();

        // Two of the same mic, or ALSA's many ways to open one, share a label.
        let label_counts = infos.iter().map(|info| info.label.clone()).counts();
        for info in &mut infos {
            if label_counts[&info.label] > 1 && info.label != info.name {
                info.label = format!("{}, {}", info.label, info.name);
            }
        }
        Ok(infos)
    }

    pub fn new(name: &str, channel_selection: usize) -> Result<Self> {
        let mut input_devices = INPUT_DEVICES.lock().unwrap();
        // A cached device can go stale: CoreAudio gives a replugged mic a new ID.
        if !input_devices
            .get(name)
            .is_some_and(DeviceTrait::supports_input)
        {
            if let Some((device, _)) = _input_devices()?
                .find(|(device, device_type)| _device_name(device, device_type) == name)
            {
                input_devices.insert(name.to_string(), device);
            }
        }
        let input_device = input_devices
            .get(name)
            .ok_or(format!("Could not find device: {}", name))?;
        retry_open(OPEN_TRIES, || {
            Self::open(name, input_device, channel_selection)
        })
    }

    fn open(name: &str, input_device: &cpal::Device, channel_selection: usize) -> Result<Self> {
        let (input_config, input_format) =
            best_config(input_device.supported_input_configs()?, None)
                .ok_or("No supported input configs")?;
        // Out of range would panic in the audio callback and take the process down.
        if channel_selection >= input_config.channels as usize {
            return Err(format!("{} has no channel {}", name, channel_selection).into());
        }

        println!(
            "Created input device {} with config {:#?}, sample format {:#?}",
            input_device.id()?,
            input_config,
            input_format,
        );

        let output_host = cpal::default_host();
        let output_device = output_host
            .default_output_device()
            .ok_or("No default output device")?;
        let (output_config, output_format) = best_config(
            output_device.supported_output_configs()?,
            Some(input_config.sample_rate),
        )
        .ok_or("No supported output configs")?;
        let output_channels = output_config.channels as usize;

        println!(
            "Created output device {} with config {:#?}, sample format {:#?}",
            output_device.id()?,
            output_config,
            output_format,
        );

        let pitch_sample_count =
            fft_friendly_window(input_config.sample_rate.div_ceil(PITCH_WINDOW_DIVISOR) as usize);
        // Deep enough to hold a stall. The consumer is a JS setInterval sharing
        // a renderer with a WebGL draw loop, so it runs late routinely, and
        // push_slice writes only what fits and drops the rest, so a shallow
        // ring loses the *newest* audio precisely when the poll is behind.
        // Nothing is discarded on the read side any more, so the ring is sized
        // to survive the stall rather than to paper over it.
        let (pitch_tx, pitch_rx) =
            ringbuf::HeapRb::new(pitch_sample_count * PITCH_RING_WINDOWS).split();

        // TODO: rationalize how to pick this size.
        // It needs to be large enough for the input buffer provided by the OS,
        // which can be large on Windows with no known upper bound.
        let (output_tx, output_rx) = ringbuf::HeapRb::new(
            (2048.0 * output_channels as f32 * output_config.sample_rate as f32
                / input_config.sample_rate as f32) as usize,
        )
        .split();

        // Windows overlap: 25ms of audio analysed every 10ms. See pitch_framer
        // for why the hop is what matters.
        let pitch_framer = pitch_framer::PitchFramer::new(
            input_config.sample_rate as f32,
            pitch_sample_count,
            input_config.sample_rate.div_ceil(PITCH_HOP_DIVISOR) as usize,
            (input_config.sample_rate as f32 * PITCH_MAX_BACKLOG_SECS) as usize,
        );

        // Not fatal: backends report recoverable hiccups through here too (an
        // ALSA underrun, for one), and panicking killed the mic for the rest of
        // the session over them.
        let error_callback = |e: cpal::Error| eprintln!("audio stream error: {}", e);

        let mic_output_enabled = Arc::new(AtomicBool::new(true));

        // Each sample format needs its own monomorphized callback, so the
        // match is driven by a macro rather than repeating this block per arm.
        macro_rules! input_stream_for {
            ($sample:ty) => {{
                let mut input_callback = Self::input_data_callback::<$sample>(
                    &input_config,
                    &output_config,
                    channel_selection,
                    pitch_tx,
                    output_tx,
                    Arc::clone(&mic_output_enabled),
                )?;
                input_device.build_input_stream(
                    input_config,
                    move |samples: _, _| input_callback(samples),
                    error_callback,
                    None,
                )
            }};
        }
        let input_stream = match input_format {
            cpal::SampleFormat::U8 => input_stream_for!(u8),
            cpal::SampleFormat::U16 => input_stream_for!(u16),
            cpal::SampleFormat::U32 => input_stream_for!(u32),
            cpal::SampleFormat::U64 => input_stream_for!(u64),
            cpal::SampleFormat::I8 => input_stream_for!(i8),
            cpal::SampleFormat::I16 => input_stream_for!(i16),
            cpal::SampleFormat::I24 => input_stream_for!(cpal::I24),
            cpal::SampleFormat::U24 => input_stream_for!(cpal::U24),
            cpal::SampleFormat::I32 => input_stream_for!(i32),
            cpal::SampleFormat::I64 => input_stream_for!(i64),
            cpal::SampleFormat::F32 => input_stream_for!(f32),
            cpal::SampleFormat::F64 => input_stream_for!(f64),
            _ => Err(cpal::Error::new(cpal::ErrorKind::UnsupportedConfig)),
        }?;

        macro_rules! output_stream_for {
            ($sample:ty) => {{
                let mut output_callback =
                    Self::output_data_callback::<$sample>(&output_config, output_rx)?;
                output_device.build_output_stream(
                    output_config,
                    move |samples: _, _| output_callback(samples),
                    error_callback,
                    None,
                )
            }};
        }
        let output_stream = match output_format {
            cpal::SampleFormat::U8 => output_stream_for!(u8),
            cpal::SampleFormat::U16 => output_stream_for!(u16),
            cpal::SampleFormat::U32 => output_stream_for!(u32),
            cpal::SampleFormat::U64 => output_stream_for!(u64),
            cpal::SampleFormat::I8 => output_stream_for!(i8),
            cpal::SampleFormat::I16 => output_stream_for!(i16),
            cpal::SampleFormat::I24 => output_stream_for!(cpal::I24),
            cpal::SampleFormat::U24 => output_stream_for!(cpal::U24),
            cpal::SampleFormat::I32 => output_stream_for!(i32),
            cpal::SampleFormat::I64 => output_stream_for!(i64),
            cpal::SampleFormat::F32 => output_stream_for!(f32),
            cpal::SampleFormat::F64 => output_stream_for!(f64),
            _ => Err(cpal::Error::new(cpal::ErrorKind::UnsupportedConfig)),
        }?;

        input_stream.play()?;
        output_stream.play()?;

        Ok(InputDevice {
            streams: Some((input_stream, output_stream)),
            pitch_rx,
            pitch_framer,
            mic_output_enabled,
        })
    }

    // Mute/unmute the mic in the room's speakers without touching pitch
    // tracking, so the mics can be mixed through external hardware while
    // scoring and the piano roll keep working.
    pub fn set_mic_output_enabled(&self, enabled: bool) {
        self.mic_output_enabled
            .store(enabled, AtomicOrdering::Relaxed);
    }

    /// Every pitch reading captured since the last call, oldest first.
    ///
    /// A batch rather than a single value because the analysis hop (10ms) is
    /// finer than the caller's poll interval, and deliberately independent of
    /// it: how often JS gets round to asking now affects only how many readings
    /// come back at once, not how finely the singing was measured. Each carries
    /// an age so the caller can place it at the moment it was sung.
    ///
    /// Empty when less than one window has arrived since the last call.
    pub fn get_pitches(&mut self) -> Result<Vec<pitch_framer::PitchEstimate>> {
        // Drain the whole ring: a backlog is real singing that happened while
        // the poll was late, not staleness to skip past. PitchFramer caps how
        // far back that goes.
        let available = self.pitch_rx.occupied_len();
        let mut samples = vec![0.0; available];
        let popped = self.pitch_rx.pop_slice(&mut samples);
        Ok(self.pitch_framer.analyze(&samples[..popped]))
    }

    /// Closes both streams. Pausing them is not enough: ALSA's PulseAudio and
    /// PipeWire plugins can't pause, nor can a mic that has been unplugged, and
    /// a paused one stays open until the garbage collector gets to it.
    pub fn stop(&mut self) {
        drop(self.streams.take());
    }

    fn input_data_callback<Sample: cpal::Sample + Copy>(
        input_config: &cpal::StreamConfig,
        output_config: &cpal::StreamConfig,
        channel_selection: usize,
        mut pitch_tx: ringbuf::HeapProd<f32>,
        mut output_tx: ringbuf::HeapProd<f32>,
        mic_output_enabled: Arc<AtomicBool>,
    ) -> Result<impl FnMut(&[Sample]) + Send + 'static>
    where
        f32: cpal::FromSample<Sample>,
    {
        let input_config = *input_config;
        let output_config = *output_config;

        let input_channels = input_config.channels as usize;
        let output_channels = output_config.channels as usize;

        let mut reverbs = [
            reverb_module::ReverbModule::new(input_config.sample_rate, 0.09920, 0.750),
            reverb_module::ReverbModule::new(input_config.sample_rate, 0.06930, 0.720),
            reverb_module::ReverbModule::new(input_config.sample_rate, 0.04836, 0.691),
            reverb_module::ReverbModule::new(input_config.sample_rate, 0.03570, 0.649),
            reverb_module::ReverbModule::new(input_config.sample_rate, 0.02196, 0.662),
        ];

        let resampler_chunk_size = match input_config.buffer_size {
            cpal::BufferSize::Fixed(count) => count as usize,
            cpal::BufferSize::Default => DEFAULT_RESAMPLER_CHUNK,
        };
        // Not rubato's FFT resampler: its filter is only as long as the chunk, and
        // the 14 or so frames macOS uses made one that muffles the voice. This
        // filter has a length of its own, and delays the mic by half of it: 32
        // samples at the lower of the two rates.
        let ratio = output_config.sample_rate as f64 / input_config.sample_rate as f64;
        let mut resampler = rubato::Async::<f32>::new_sinc(
            ratio,
            1.0,
            &rubato::SincInterpolationParameters {
                sinc_len: (64.0 / ratio.min(1.0)) as usize,
                f_cutoff: None,
                interpolation: rubato::SincInterpolationType::Linear,
                oversampling_factor: 256,
                window: rubato::WindowFunction::Blackman,
            },
            resampler_chunk_size,
            1,
            rubato::FixedAsync::Input,
        )?;
        let mut resampler_output = vec![0.0; resampler.output_frames_max()];
        let resampler_output_len = resampler_output.len();
        // The resampler starts out with silence in its filter, so the first
        // `output_delay()` output frames are the algorithmic delay. Drop
        // them once at startup so the output stream stays aligned with the input
        // (this removes latency rather than adding any).
        let mut resampler_delay = resampler.output_delay();
        // Callbacks need not be a whole number of chunks, so the rest waits here.
        let mut resampler_input: Vec<f32> = Vec::new();

        Ok(move |samples: &[Sample]| {
            let mono_samples: Vec<_> = samples
                .chunks(input_channels)
                .map(|channel_samples| {
                    let sample =
                        <f32 as cpal::Sample>::from_sample(channel_samples[channel_selection]);
                    // A NaN would stay in the reverb's feedback for good.
                    if sample.is_finite() {
                        sample
                    } else {
                        0.0
                    }
                })
                .collect();

            pitch_tx.push_slice(&mono_samples);

            // Everything below is the speaker path, what the room hears out
            // of the app's own output device. Muting gates it here, at the
            // reverb's input, so the tail decays out naturally instead of
            // being chopped off mid-tail; the pitch feed above is untouched,
            // so scoring and the piano roll keep working while the mics are
            // mixed through external hardware.
            let dry_samples: Vec<_> = if mic_output_enabled.load(AtomicOrdering::Relaxed) {
                mono_samples.clone()
            } else {
                vec![0.0; mono_samples.len()]
            };

            let mut reverb_samples: Vec<_> = dry_samples.iter().map(|s| s * 0.2).collect();
            for reverb in &mut reverbs {
                reverb_samples = reverb.process(reverb_samples.as_slice());
            }

            let output_samples: Vec<_> = dry_samples
                .iter()
                .zip_longest(reverb_samples.iter())
                .map(|s| match s {
                    EitherOrBoth::Both(a, b) => a + b,
                    EitherOrBoth::Left(s) | EitherOrBoth::Right(s) => *s,
                })
                .collect();

            if input_config.sample_rate != output_config.sample_rate {
                resampler_input.extend_from_slice(&output_samples);
                let chunk_len = resampler.input_frames_next();
                let chunks = resampler_input.chunks_exact(chunk_len);
                let consumed = resampler_input.len() - chunks.remainder().len();
                chunks.for_each(|chunk| {
                    let input = InterleavedSlice::new(chunk, 1, chunk.len()).unwrap();
                    let mut output =
                        InterleavedSlice::new_mut(&mut resampler_output, 1, resampler_output_len)
                            .unwrap();
                    match resampler.process_into_buffer(&input, &mut output, None) {
                        Err(e) => eprintln!("resampling error: {}", e),
                        Ok((_input_samples_consumed, output_samples_produced)) => {
                            let skip = resampler_delay.min(output_samples_produced);
                            resampler_delay -= skip;
                            let samples_written = output_tx.push_iter(
                                &mut resampler_output[skip..output_samples_produced]
                                    .iter()
                                    .flat_map(|sample| {
                                        std::iter::repeat_n(*sample, output_channels)
                                    }),
                            );
                            if samples_written < (output_samples_produced - skip) * output_channels
                            {
                                eprintln!("output fell behind (with sample rate conversion)!");
                            }
                        }
                    }
                });
                resampler_input.drain(..consumed);
            } else {
                let samples_written = output_tx.push_iter(
                    &mut output_samples
                        .iter()
                        .flat_map(|sample| std::iter::repeat_n(*sample, output_channels)),
                );
                if samples_written < output_samples.len() * output_channels {
                    eprintln!("output fell behind (without sample rate conversion)!");
                }
            }
        })
    }

    fn output_data_callback<Sample: cpal::Sample + cpal::FromSample<f32> + Send>(
        output_config: &cpal::StreamConfig,
        mut output_rx: ringbuf::HeapCons<f32>,
    ) -> Result<impl FnMut(&mut [Sample]) + Send + 'static> {
        let output_channels = output_config.channels as usize;
        let sample_count =
            |secs: f32| (output_config.sample_rate as f32 * secs) as usize * output_channels;
        let max_backlog = sample_count(OUTPUT_MAX_BACKLOG_SECS);
        let kept_backlog = sample_count(OUTPUT_KEPT_BACKLOG_SECS);
        let check_interval = sample_count(OUTPUT_BACKLOG_CHECK_SECS);

        let mut least_backlog = usize::MAX;
        // The first callback checks too, for what came in while the output started.
        let mut until_check = 0;

        Ok(move |samples: &mut [Sample]| {
            let ready = output_rx.occupied_len();
            if ready < samples.len() {
                eprintln!("input fell behind");
            }

            // The mic fills the ring as fast as the speakers empty it, so what
            // piles up while the output starts or stalls would stay, and singers
            // would hear themselves late from then on. The part that wasn't
            // needed even at the tightest moment is safe to skip.
            least_backlog = least_backlog.min(ready.saturating_sub(samples.len()));
            if until_check > samples.len() {
                until_check -= samples.len();
            } else {
                if least_backlog > max_backlog {
                    output_rx.skip(least_backlog - kept_backlog);
                }
                least_backlog = usize::MAX;
                until_check = check_interval;
            }

            samples
                .iter_mut()
                .zip(output_rx.pop_iter())
                .for_each(|(sample, float_sample)| *sample = Sample::from_sample(float_sample));
        })
    }
}

/// Opening a device can switch it to a higher sample rate, and CoreAudio's
/// smallest buffer grows with the rate. The size it listed at the old rate is
/// then refused, but it lists the right one from then on. The mic and the
/// speakers can each fail once like that.
const OPEN_TRIES: usize = if cfg!(target_os = "macos") { 3 } else { 1 };

fn retry_open<T>(tries: usize, mut open: impl FnMut() -> Result<T>) -> Result<T> {
    for _ in 1..tries {
        match open() {
            Err(e) if e.is::<cpal::Error>() => eprintln!("Opening the mic again after: {}", e),
            result => return result,
        }
    }
    open()
}

pub(crate) fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
}

/// The device's best config, at the desired sample rate if it has that one.
#[cfg(not(target_os = "linux"))]
fn best_config(
    configs: impl Iterator<Item = cpal::SupportedStreamConfigRange>,
    desired_sample_rate: Option<cpal::SampleRate>,
) -> Option<(cpal::StreamConfig, cpal::SampleFormat)> {
    let best = configs.max_by(|a, b| compare_configs(a, b, desired_sample_rate))?;
    let mut config = supported_config_to_config(&best);
    if let Some(sample_rate) = desired_sample_rate.filter(|rate| best.contains_rate(*rate)) {
        config.sample_rate = sample_rate;
    }
    Some((config, best.sample_format()))
}

/// The device's best config, at the desired sample rate if it has that one.
///
/// ALSA's PulseAudio and PipeWire plugins convert in software, so they claim
/// one-frame buffers, 384kHz and dozens of channels. The machine can't keep up
/// with a mic opened like that, so the extremes that `compare_configs` looks for
/// elsewhere are the wrong pick here.
#[cfg(target_os = "linux")]
fn best_config(
    configs: impl Iterator<Item = cpal::SupportedStreamConfigRange>,
    desired_sample_rate: Option<cpal::SampleRate>,
) -> Option<(cpal::StreamConfig, cpal::SampleFormat)> {
    let mut configs: Vec<_> = configs.collect();
    let (min_channels, max_channels) = configs
        .iter()
        .map(|config| config.channels())
        .minmax()
        .into_option()?;
    // The channel count of a plugin says nothing about the mic behind it, and
    // stereo is enough there. Hardware keeps all of its channels.
    let is_plugin = min_channels == 1 && max_channels >= 32;
    if is_plugin {
        configs.retain(|config| config.channels() <= 2);
    }

    let has_desired_rate = |config: &cpal::SupportedStreamConfigRange| {
        desired_sample_rate.is_some_and(|rate| config.contains_rate(rate))
    };
    let best = configs.into_iter().max_by(|a, b| {
        has_desired_rate(a)
            .cmp(&has_desired_rate(b))
            .then(a.channels().cmp(&b.channels()))
            .then_with(|| a.cmp_default_heuristics(b))
    })?;
    let config = desired_sample_rate
        .and_then(|rate| best.try_with_sample_rate(rate))
        .or_else(|| best.try_with_standard_sample_rate())
        .unwrap_or_else(|| best.with_max_sample_rate());

    // About 5ms, as a power of two because PipeWire rounds down to one. The
    // PulseAudio plugin, the one that stops at 32 channels, needs 10ms: with
    // less, its output underruns and never comes back.
    let is_pulseaudio = is_plugin && max_channels == 32;
    let period = config.sample_rate() / if is_pulseaudio { 100 } else { 200 };
    let buffer_size = match config.buffer_size() {
        cpal::SupportedBufferSize::Range { min, max } => {
            cpal::BufferSize::Fixed(period.next_power_of_two().clamp(*min, *max))
        }
        cpal::SupportedBufferSize::Unknown => cpal::BufferSize::Default,
    };
    Some((
        cpal::StreamConfig {
            buffer_size,
            ..config.config()
        },
        config.sample_format(),
    ))
}

#[cfg(not(target_os = "linux"))]
fn compare_configs(
    a: &cpal::SupportedStreamConfigRange,
    b: &cpal::SupportedStreamConfigRange,
    desired_sample_rate: Option<cpal::SampleRate>,
) -> Ordering {
    // Priority order: buffer size (lower is better), sample rate (higher is
    // better), then channel count (higher is better). When a desired sample
    // rate is given, being in range is good enough.
    if a.buffer_size() == &cpal::SupportedBufferSize::Unknown
        && b.buffer_size() != &cpal::SupportedBufferSize::Unknown
    {
        return Ordering::Less;
    }
    if a.buffer_size() != &cpal::SupportedBufferSize::Unknown
        && b.buffer_size() == &cpal::SupportedBufferSize::Unknown
    {
        return Ordering::Greater;
    }
    if let cpal::SupportedBufferSize::Range { min, max: _ } = a.buffer_size() {
        let a_min = min;
        if let cpal::SupportedBufferSize::Range { min, max: _ } = b.buffer_size() {
            let b_min = min;
            let buffer_size_cmp = a_min.cmp(b_min);
            if buffer_size_cmp != Ordering::Equal {
                return buffer_size_cmp.reverse();
            }
        }
    }
    if let Some(sample_rate) = desired_sample_rate {
        let a_in_range = sample_rate >= a.min_sample_rate() && sample_rate <= a.max_sample_rate();
        let b_in_range = sample_rate >= b.min_sample_rate() && sample_rate <= b.max_sample_rate();
        if !a_in_range && b_in_range {
            return Ordering::Less;
        }
        if a_in_range && !b_in_range {
            return Ordering::Greater;
        }
    }

    let sample_rate_cmp = a.max_sample_rate().cmp(&b.max_sample_rate());
    if sample_rate_cmp != Ordering::Equal {
        return sample_rate_cmp;
    }

    let channels_cmp = a.channels().cmp(&b.channels());
    if channels_cmp != Ordering::Equal {
        return channels_cmp;
    }

    a.cmp_default_heuristics(b)
}

#[cfg(not(target_os = "linux"))]
fn supported_config_to_config(
    config_range: &cpal::SupportedStreamConfigRange,
) -> cpal::StreamConfig {
    cpal::StreamConfig {
        channels: config_range.channels(),
        sample_rate: config_range.max_sample_rate(),
        buffer_size: match config_range.buffer_size() {
            // WASAPI lies about buffer size ranges and doesn't repect fixed size requests
            #[cfg(not(windows))]
            cpal::SupportedBufferSize::Range { min, max: _ } => cpal::BufferSize::Fixed(*min),
            _ => cpal::BufferSize::Default,
        },
    }
}

fn _input_devices() -> Result<impl Iterator<Item = (cpal::Device, DeviceType)>> {
    let default_devices = cpal::default_host()
        .input_devices()?
        .map(|device| (device, DeviceType::Usb));
    #[cfg(feature = "asio")]
    {
        Ok(default_devices.chain(
            CPAL_ASIO_HOST
                .as_ref()
                .map_err(|_| "ASIO cpal host unavailable!")?
                .input_devices()?
                .map(|device| (device, DeviceType::Asio)),
        ))
    }
    #[cfg(not(feature = "asio"))]
    Ok(default_devices)
}

fn _device_name(device: &cpal::Device, device_type: &DeviceType) -> String {
    format!(
        "{} ({})",
        device
            .id()
            .map(|id| id.to_string())
            .unwrap_or_else(|_| "<unknown>".to_string()),
        match device_type {
            #[cfg(feature = "asio")]
            DeviceType::Asio => "ASIO",
            DeviceType::Usb => "USB",
        }
    )
}

fn _device_label(device: &cpal::Device, device_type: &DeviceType) -> Option<String> {
    let description = device.description().ok()?;
    let label = description.name().trim();
    Some(match device_type {
        #[cfg(feature = "asio")]
        DeviceType::Asio => format!("{} (ASIO)", label),
        DeviceType::Usb => label.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use pitch_detector::{freq2midi, PitchDetector};
    use wavegen::{sine, wf};

    #[test]
    fn fft_friendly_window_rounds_up_to_a_fast_size() {
        // 44.1kHz is the case that motivated this: 1103 is prime.
        assert_eq!(fft_friendly_window(1103), 1152); // 2^7 * 3^2
                                                     // 48kHz already lands on a good size, so it must not move.
        assert_eq!(fft_friendly_window(1200), 1200); // 2^4 * 3 * 5^2
        assert_eq!(fft_friendly_window(2400), 2400);
        // 88.2kHz: 2205 is odd and carries a factor of 7.
        assert_eq!(fft_friendly_window(2205), 2250); // 2 * 3^2 * 5^3

        // Never shrinks below the 25ms floor, and never returns something the
        // FFT would be slow at.
        for sample_rate in [
            8000u32, 16000, 22050, 32000, 44100, 48000, 88200, 96000, 192000,
        ] {
            let requested = sample_rate.div_ceil(PITCH_WINDOW_DIVISOR) as usize;
            let mut got = fft_friendly_window(requested);
            assert!(got >= requested, "{} shrank the window", sample_rate);
            assert_eq!(got % 2, 0, "{} gave an odd window", sample_rate);
            for factor in [2, 3, 5] {
                while got.is_multiple_of(factor) {
                    got /= factor;
                }
            }
            assert_eq!(got, 1, "{} left a prime factor above 5", sample_rate);
        }
    }

    // A MacBook with its mic at 44.1kHz and its speakers at 48kHz.
    #[test]
    fn a_mic_opens_although_the_smallest_buffer_grows_with_the_rate() {
        let smallest_buffer = |rate: u32| (rate as f64 * 0.0003).ceil() as u32;
        let mut rates = [44100, 48000];
        let mut open = || -> Result<()> {
            for rate in &mut rates {
                let buffer_size = smallest_buffer(*rate);
                *rate = 96000;
                if buffer_size < smallest_buffer(*rate) {
                    return Err(cpal::Error::new(cpal::ErrorKind::UnsupportedConfig).into());
                }
            }
            Ok(())
        };
        assert!(retry_open(3, &mut open).is_ok());
    }

    #[test]
    fn a_mic_that_never_opens_is_given_up_on() {
        let count_tries = |error: fn() -> Box<dyn std::error::Error + Send + Sync>| {
            let mut tries = 0;
            let result: Result<()> = retry_open(3, || {
                tries += 1;
                Err(error())
            });
            assert!(result.is_err());
            tries
        };
        assert_eq!(
            count_tries(|| cpal::Error::new(cpal::ErrorKind::DeviceNotAvailable).into()),
            3
        );
        // Trying again can't add the channel.
        assert_eq!(count_tries(|| "mic has no channel 2".into()), 1);
    }

    // What cpal lists for the PulseAudio and PipeWire plugins, and for a USB mic.
    #[cfg(target_os = "linux")]
    #[test]
    fn best_config_picks_what_a_linux_machine_can_keep_up_with() {
        let ranges = |channels: std::ops::RangeInclusive<u16>, rates: (u32, u32)| {
            let formats = [cpal::SampleFormat::I16, cpal::SampleFormat::F32];
            channels
                .cartesian_product(formats)
                .map(move |(channels, format)| {
                    let min = 128 / (channels as u32 * format.sample_size() as u32);
                    let buffer_size = cpal::SupportedBufferSize::Range {
                        min: min.max(1),
                        max: 4096,
                    };
                    cpal::SupportedStreamConfigRange::new(
                        channels,
                        rates.0,
                        rates.1,
                        buffer_size,
                        format,
                    )
                })
        };
        let best = |channels, rates, desired| {
            let (config, format) = best_config(ranges(channels, rates), desired).unwrap();
            assert_eq!(format, cpal::SampleFormat::F32);
            let cpal::BufferSize::Fixed(buffer_size) = config.buffer_size else {
                panic!("no buffer size");
            };
            (config.channels, config.sample_rate, buffer_size)
        };

        assert_eq!(best(1..=32, (1, 384000), None), (2, 48000, 512));
        assert_eq!(best(1..=64, (1, 384000), None), (2, 48000, 256));
        assert_eq!(best(1..=64, (1, 384000), Some(44100)), (2, 44100, 256));
        assert_eq!(best(1..=1, (44100, 44100), None), (1, 44100, 256));
        assert_eq!(best(1..=1, (16000, 16000), Some(48000)), (1, 16000, 128));
        assert_eq!(best(18..=18, (44100, 96000), None), (18, 48000, 256));
    }

    #[test]
    #[ignore] // TODO: handle reverb
    fn test_input_callback_outputs() -> Result<()> {
        let input_config = cpal::StreamConfig {
            channels: 1,
            sample_rate: 44100,
            buffer_size: cpal::BufferSize::Fixed(256),
        };
        let output_config = cpal::StreamConfig {
            channels: 1,
            sample_rate: 44100,
            buffer_size: cpal::BufferSize::Fixed(256),
        };

        let (pitch_tx, mut pitch_rx) =
            ringbuf::HeapRb::new((input_config.sample_rate as usize).div_ceil(40)).split();
        let (output_tx, mut output_rx) = ringbuf::HeapRb::new(2048).split();

        let mut input_callback = InputDevice::input_data_callback::<f32>(
            &input_config,
            &output_config,
            0,
            pitch_tx,
            output_tx,
            Arc::new(AtomicBool::new(true)),
        )?;

        let latency_sample_count =
            (input_config.sample_rate as f32 * /*ECHO_DELAY_SECS*/ 0.0) as usize;

        let input_samples = wf!(
            f32,
            input_config.sample_rate as f32,
            sine!(185.0_f32, 1.0_f32, 0.0_f32)
        )
        .iter()
        .take(latency_sample_count)
        .collect_vec();
        input_callback(&input_samples);

        let output_samples = output_rx.pop_iter().collect_vec();
        let pitch_samples: Vec<f32> = pitch_rx.pop_iter().collect_vec();
        assert_eq!(input_samples[..output_samples.len()], output_samples);
        assert_eq!(input_samples[..pitch_samples.len()], pitch_samples);

        let silence = vec![0.0; latency_sample_count];
        input_callback(&silence);

        // The output now carries some echo, but pitch still gets a clean signal.
        let output_samples = output_rx.pop_iter().collect::<Vec<_>>();
        let pitch_samples: Vec<f32> = pitch_rx.pop_iter().collect::<Vec<_>>();
        assert_eq!(
            input_samples[..output_samples.len()]
                .iter()
                .map(|f| f * /*ECHO_AMPLITUDE*/ 0.0)
                .collect_vec(),
            output_samples
        );
        assert_eq!(silence[..pitch_samples.len()], pitch_samples);

        Ok(())
    }

    // A late poll must not cost the singing that happened while it was late.
    // The ring is what buys that: nothing is discarded on the read side any
    // more (PitchFramer analyses the whole backlog), so the ring has to be deep
    // enough to hold a stall without the *producer* dropping the newest audio.
    #[test]
    fn test_pitch_ring_holds_a_stall_without_dropping_audio() -> Result<()> {
        let sample_rate = 44100u32;
        let window = (sample_rate as usize).div_ceil(40);

        let (mut tx, rx) = ringbuf::HeapRb::<f32>::new(window * PITCH_RING_WINDOWS).split();

        // Half a second arriving before anyone reads: twenty windows of backlog.
        let stalled = wf!(f32, sample_rate as f32, sine!(220.0_f32, 1.0_f32, 0.0_f32))
            .iter()
            .take(window * 20)
            .collect::<Vec<f32>>();
        assert_eq!(
            tx.push_slice(&stalled),
            stalled.len(),
            "the ring dropped audio during a stall it should have absorbed"
        );
        assert_eq!(rx.occupied_len(), stalled.len());
        Ok(())
    }

    // Muting the mics is strictly a speaker-path concern: the room hears
    // nothing, but the pitch feed keeps getting the raw mic signal so scoring
    // and the piano roll keep working while the mics are mixed through
    // outboard gear.
    #[test]
    fn test_mic_output_disabled_silences_speakers_but_not_pitch() -> Result<()> {
        let config = cpal::StreamConfig {
            channels: 1,
            sample_rate: 44100,
            buffer_size: cpal::BufferSize::Fixed(256),
        };

        let (pitch_tx, mut pitch_rx) =
            ringbuf::HeapRb::new((config.sample_rate as usize).div_ceil(40)).split();
        let (output_tx, mut output_rx) = ringbuf::HeapRb::new(8192).split();

        let mic_output_enabled = Arc::new(AtomicBool::new(true));
        let mut input_callback = InputDevice::input_data_callback::<f32>(
            &config,
            &config,
            0,
            pitch_tx,
            output_tx,
            Arc::clone(&mic_output_enabled),
        )?;

        let input_samples = wf!(
            f32,
            config.sample_rate as f32,
            sine!(185.0_f32, 1.0_f32, 0.0_f32)
        )
        .iter()
        .take(1024)
        .collect::<Vec<_>>();

        // Baseline: mic output on, so the mic is audible.
        input_callback(&input_samples);
        let output_samples: Vec<f32> = output_rx.pop_iter().collect();
        let pitch_samples: Vec<f32> = pitch_rx.pop_iter().collect();
        let unmuted_peak = output_samples.iter().fold(0.0f32, |a, s| a.max(s.abs()));
        assert!(unmuted_peak > 0.01);
        assert_eq!(input_samples[..pitch_samples.len()], pitch_samples);

        // Muting gates the reverb's input rather than its output, so the dry
        // signal drops out immediately while the tail rings down naturally
        // instead of being chopped off. Both are worth pinning: the first
        // muted buffer is already far below the unmuted level...
        mic_output_enabled.store(false, AtomicOrdering::Relaxed);
        input_callback(&input_samples);
        let first_muted: Vec<f32> = output_rx.pop_iter().collect();
        let first_muted_peak = first_muted.iter().fold(0.0f32, |a, s| a.max(s.abs()));
        pitch_rx.pop_iter().for_each(drop);
        assert!(
            first_muted_peak < unmuted_peak / 10.0,
            "dry signal not gated immediately: {} vs unmuted {}",
            first_muted_peak,
            unmuted_peak
        );

        // ...and the tail decays to true silence rather than settling at some
        // steady-state leak. It measures ~6e-10 by here, so -80dBFS is a
        // generous bound that still fails loudly if the gate ever leaks.
        for _ in 0..160 {
            input_callback(&input_samples);
            output_rx.pop_iter().for_each(drop);
            pitch_rx.pop_iter().for_each(drop);
        }

        input_callback(&input_samples);
        let output_samples: Vec<f32> = output_rx.pop_iter().collect();
        let pitch_samples: Vec<f32> = pitch_rx.pop_iter().collect();
        assert!(!output_samples.is_empty());
        let peak = output_samples.iter().fold(0.0f32, |a, s| a.max(s.abs()));
        assert!(
            peak < 0.0001,
            "speaker path not silent while muted: {}",
            peak
        );
        // The whole point: pitch still sees the mic verbatim while muted.
        assert_eq!(input_samples[..pitch_samples.len()], pitch_samples);
        assert!(pitch_samples.iter().any(|s| s.abs() > 0.01));

        // Unmuting brings the mic straight back.
        mic_output_enabled.store(true, AtomicOrdering::Relaxed);
        input_callback(&input_samples);
        let output_samples: Vec<f32> = output_rx.pop_iter().collect();
        assert!(output_samples.iter().any(|s| s.abs() > 0.01));

        Ok(())
    }

    #[test]
    fn test_resampling_does_not_muffle_the_voice() -> Result<()> {
        let level = |input_rate: u32, output_rate: u32| -> Result<f32> {
            let config = |sample_rate| cpal::StreamConfig {
                channels: 1,
                sample_rate,
                buffer_size: cpal::BufferSize::Fixed(14),
            };
            let (pitch_tx, _pitch_rx) = ringbuf::HeapRb::new(1).split();
            let (output_tx, mut output_rx) = ringbuf::HeapRb::new(output_rate as usize * 2).split();
            let mut input_callback = InputDevice::input_data_callback::<f32>(
                &config(input_rate),
                &config(output_rate),
                0,
                pitch_tx,
                output_tx,
                Arc::new(AtomicBool::new(true)),
            )?;
            wf!(f32, input_rate as f32, sine!(5000.0_f32, 1.0_f32, 0.0_f32))
                .iter()
                .take(input_rate as usize)
                .collect_vec()
                .chunks(14)
                .for_each(&mut input_callback);
            // The reverb takes a moment to settle.
            let output_samples = output_rx.pop_iter().collect_vec();
            Ok(rms(&output_samples[output_samples.len() / 2..]))
        };

        for (input_rate, output_rate) in [
            (16000, 48000),
            (48000, 96000),
            (96000, 48000),
            (192000, 48000),
            (44100, 48000),
        ] {
            let ratio = level(input_rate, output_rate)? / level(input_rate, input_rate)?;
            assert!(
                (ratio - 1.0).abs() < 0.02,
                "{} to {}: {}",
                input_rate,
                output_rate,
                ratio
            );
        }
        Ok(())
    }

    #[test]
    fn test_output_catches_up_with_the_mic() -> Result<()> {
        let config = cpal::StreamConfig {
            channels: 2,
            sample_rate: 48000,
            buffer_size: cpal::BufferSize::Fixed(32),
        };
        const MS: usize = 48 * 2;
        let (mut output_tx, output_rx) = ringbuf::HeapRb::new(4096).split();
        let mut output_callback = InputDevice::output_data_callback::<f32>(&config, output_rx)?;
        let mut samples = [0.0; 64];
        // Plays with the mic or without it, and returns what is still waiting.
        let mut play = |output_tx: &mut ringbuf::HeapProd<f32>, ms: usize, mic: bool| {
            for _ in 0..ms * MS / samples.len() {
                if mic {
                    output_tx.push_slice(&[0.1; 64]);
                }
                output_callback(&mut samples);
            }
            output_tx.occupied_len()
        };

        // The mic has filled the ring before the speakers start.
        output_tx.push_slice(&[0.1; 4000]);
        assert_eq!(play(&mut output_tx, 1000, true), 5 * MS);
        // The speakers stall.
        output_tx.push_slice(&[0.1; 30 * MS]);
        assert_eq!(play(&mut output_tx, 1000, true), 35 * MS);
        assert_eq!(play(&mut output_tx, 10000, true), 5 * MS);

        // Now the mic is late by 30ms every second, so the backlog is needed.
        output_tx.push_slice(&[0.1; 30 * MS]);
        for _ in 0..20 {
            assert_eq!(play(&mut output_tx, 1000, true), 35 * MS);
            assert_eq!(play(&mut output_tx, 30, false), 5 * MS);
            output_tx.push_slice(&[0.1; 30 * MS]);
        }
        Ok(())
    }

    // The reverb feeds back into itself, so one bad sample would stay for good.
    #[test]
    fn test_input_callback_recovers_from_a_bad_sample() -> Result<()> {
        let config = cpal::StreamConfig {
            channels: 1,
            sample_rate: 48000,
            buffer_size: cpal::BufferSize::Fixed(256),
        };
        let (pitch_tx, mut pitch_rx) = ringbuf::HeapRb::new(256).split();
        let (output_tx, mut output_rx) = ringbuf::HeapRb::new(256).split();
        let mut input_callback = InputDevice::input_data_callback::<f32>(
            &config,
            &config,
            0,
            pitch_tx,
            output_tx,
            Arc::new(AtomicBool::new(true)),
        )?;

        for bad in [f32::NAN, f32::INFINITY, 0.0, 0.0] {
            let mut samples = [0.1; 256];
            samples[100] = bad;
            input_callback(&samples);
            assert!(output_rx.pop_iter().all(|sample| sample.is_finite()));
            assert!(pitch_rx.pop_iter().all(|sample| sample.is_finite()));
        }
        Ok(())
    }

    #[test]
    fn test_rms() {
        assert_eq!(rms(&[]), 0.0);
        assert_eq!(rms(&[0.0; 512]), 0.0);
        // A full-scale sine has an RMS of 1/sqrt(2).
        let sine_samples = wf!(f32, 44100.0_f32, sine!(441.0_f32, 1.0_f32, 0.0_f32))
            .iter()
            .take(4410)
            .collect::<Vec<_>>();
        assert!((rms(&sine_samples) - std::f32::consts::FRAC_1_SQRT_2).abs() < 0.001);
    }

    #[test]
    fn test_input_callback_upsampling() -> Result<()> {
        let input_config = cpal::StreamConfig {
            channels: 1,
            sample_rate: 44100,
            buffer_size: cpal::BufferSize::Fixed(256),
        };
        let output_config = cpal::StreamConfig {
            channels: 1,
            sample_rate: 96000,
            buffer_size: cpal::BufferSize::Fixed(256),
        };

        let (pitch_tx, mut pitch_rx) =
            ringbuf::HeapRb::new((input_config.sample_rate as usize).div_ceil(40)).split();
        let (output_tx, mut output_rx) = ringbuf::HeapRb::new(
            (2048.0 * output_config.sample_rate as f32 / input_config.sample_rate as f32) as usize,
        )
        .split();

        let mut input_callback = InputDevice::input_data_callback::<f32>(
            &input_config,
            &output_config,
            0,
            pitch_tx,
            output_tx,
            Arc::new(AtomicBool::new(true)),
        )?;

        let input_samples = wf!(
            f32,
            input_config.sample_rate as f32,
            sine!(185.0_f32, 1.0_f32, 0.0_f32)
        )
        .iter()
        .take(2048)
        .collect_vec();
        input_callback(&input_samples);

        // Resampling doesn't preserve phase very well, so use the pitch detector to validate output
        let pitch_sample_count = output_config.sample_rate.div_ceil(40) as usize;
        let pd = PitchDetector::new(output_config.sample_rate as f32, pitch_sample_count);

        let mut output_samples = vec![0.0; pitch_sample_count];
        output_rx.pop_slice(&mut output_samples);
        let pitch_samples: Vec<f32> = pitch_rx.pop_iter().collect_vec();
        let (midi_number, confidence) = pd.detect(output_samples[..pitch_sample_count].to_vec());
        assert!((midi_number - freq2midi(185.0)).abs() < 0.001);
        assert!(confidence > 0.999);
        // Pitch signal does not get resampled
        assert_eq!(input_samples[..pitch_samples.len()], pitch_samples);

        Ok(())
    }

    // Backends do not promise buffers that match the resampler's chunk.
    #[test]
    fn test_input_callback_resamples_any_buffer_size() -> Result<()> {
        let input_config = cpal::StreamConfig {
            channels: 1,
            sample_rate: 44100,
            buffer_size: cpal::BufferSize::Fixed(256),
        };
        let output_config = cpal::StreamConfig {
            channels: 1,
            sample_rate: 48000,
            buffer_size: cpal::BufferSize::Default,
        };

        let (pitch_tx, _pitch_rx) = ringbuf::HeapRb::new(2048).split();
        let (output_tx, mut output_rx) = ringbuf::HeapRb::new(4096).split();

        let mut input_callback = InputDevice::input_data_callback::<f32>(
            &input_config,
            &output_config,
            0,
            pitch_tx,
            output_tx,
            Arc::new(AtomicBool::new(true)),
        )?;

        let mut produced = 0;
        for size in [100usize, 300, 17, 511].iter().cycle().take(400) {
            input_callback(&vec![0.5; *size]);
            produced += output_rx.pop_iter().count();
        }

        // 100 rounds of 928 frames, scaled by 48/44.1, less what is still buffered.
        let expected = 92800 * 48000 / 44100;
        assert!(
            produced <= expected && expected - produced < 1000,
            "{} frames out, expected about {}",
            produced,
            expected
        );
        Ok(())
    }

    #[test]
    fn test_input_callback_downsampling() -> Result<()> {
        let input_config = cpal::StreamConfig {
            channels: 1,
            sample_rate: 96000,
            buffer_size: cpal::BufferSize::Fixed(256),
        };
        let output_config = cpal::StreamConfig {
            channels: 1,
            sample_rate: 44100,
            buffer_size: cpal::BufferSize::Fixed(256),
        };

        let (pitch_tx, mut pitch_rx) =
            ringbuf::HeapRb::new((input_config.sample_rate as usize).div_ceil(40)).split();
        let (output_tx, mut output_rx) = ringbuf::HeapRb::new(
            (2048.0 * output_config.sample_rate as f32 / input_config.sample_rate as f32) as usize,
        )
        .split();

        let mut input_callback = InputDevice::input_data_callback::<f32>(
            &input_config,
            &output_config,
            0,
            pitch_tx,
            output_tx,
            Arc::new(AtomicBool::new(true)),
        )?;

        let input_samples = wf!(
            f32,
            input_config.sample_rate as f32,
            sine!(185.0_f32, 1.0_f32, 0.0_f32)
        )
        .iter()
        .take(2048)
        .collect_vec();
        input_callback(&input_samples);

        // Resampling doesn't preserve phase very well, so use the pitch detector to validate output
        let pitch_sample_count = output_config.sample_rate.div_ceil(40) as usize;
        let pd = PitchDetector::new(output_config.sample_rate as f32, pitch_sample_count);

        let mut output_samples = vec![0.0; pitch_sample_count];
        output_rx.pop_slice(&mut output_samples);
        let pitch_samples: Vec<f32> = pitch_rx.pop_iter().collect_vec();
        let (midi_number, confidence) = pd.detect(output_samples[..pitch_sample_count].to_vec());
        assert!((midi_number - freq2midi(185.0)).abs() < 0.001);
        assert!(confidence > 0.999);
        // Pitch signal does not get resampled
        assert_eq!(input_samples[..pitch_samples.len()], pitch_samples);

        Ok(())
    }
}

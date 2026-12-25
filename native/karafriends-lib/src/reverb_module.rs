pub struct ReverbModule {
    amplitude: f32,
    delay_line: Vec<f32>,
    position: usize,
}

impl ReverbModule {
    pub fn new(sample_rate: u32, delay_secs: f32, amplitude: f32) -> Self {
        ReverbModule {
            amplitude,
            delay_line: vec![0.0; (sample_rate as f32 * delay_secs) as usize],
            position: 0,
        }
    }

    // One sample at a time, so the delay stays the same when an audio callback
    // is longer than it.
    pub fn process(&mut self, samples: &[f32]) -> Vec<f32> {
        samples
            .iter()
            .map(|sample| {
                let delayed = self.delay_line[self.position];
                let sample_with_delayed = sample + delayed * self.amplitude;
                self.delay_line[self.position] = sample_with_delayed;
                self.position = (self.position + 1) % self.delay_line.len();
                delayed - sample_with_delayed * self.amplitude
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_reverb_is_the_same_for_any_buffer_size() {
        let samples: Vec<_> = (0..20000).map(|i| (i as f32 * 0.05).sin()).collect();
        let process = |buffer_size| -> Vec<f32> {
            let mut reverb = ReverbModule::new(48000, 0.02196, 0.662);
            samples
                .chunks(buffer_size)
                .flat_map(|chunk| reverb.process(chunk))
                .collect()
        };

        let expected = process(1);
        for buffer_size in [256, 1500, 4096] {
            assert!(process(buffer_size) == expected);
        }
    }
}

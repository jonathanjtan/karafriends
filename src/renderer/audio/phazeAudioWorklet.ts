/* tslint:disable:max-classes-per-file */

import FFT from "fft.js";

/** Adapted from https://github.com/olvb/phaze */

const WEBAUDIO_BLOCK_SIZE = 128;
const BUFFERED_BLOCK_SIZE = 2048;
// About 1 kHz
const CLOSE_PEAKS_END = 43;

/** Overlap-Add Node */
class OLAProcessor extends AudioWorkletProcessor {
  nbInputs: number;
  nbOutputs: number;
  blockSize: number;
  hopSize: number;
  nbOverlaps: number;

  inputBuffers: Float32Array[][];
  inputBuffersHead: Float32Array[][];
  inputBuffersToSend: Float32Array[][];

  outputBuffers: Float32Array[][];
  outputBuffersToRetrieve: Float32Array[][];

  constructor(options: any) {
    // @ts-expect-error for some reason the method signature is wrong in @types/audioworklet...
    super(options);

    this.nbInputs = options.numberOfInputs;
    this.nbOutputs = options.numberOfOutputs;

    this.blockSize = options.processorOptions.blockSize;
    // TODO for now, the only support hop size is the size of a web audio block
    this.hopSize = WEBAUDIO_BLOCK_SIZE;

    this.nbOverlaps = this.blockSize / this.hopSize;

    // pre-allocate input buffers (will be reallocated if needed)
    this.inputBuffers = new Array(this.nbInputs);
    this.inputBuffersHead = new Array(this.nbInputs);
    this.inputBuffersToSend = new Array(this.nbInputs);
    // Default to 1 channel per input; corrected once the real count is known.
    for (let i = 0; i < this.nbInputs; i++) {
      this.allocateInputChannels(i, 1);
    }
    // pre-allocate input buffers (will be reallocated if needed)
    this.outputBuffers = new Array(this.nbOutputs);
    this.outputBuffersToRetrieve = new Array(this.nbOutputs);
    // Default to 1 channel per output; corrected once the real count is known.
    for (let i = 0; i < this.nbOutputs; i++) {
      this.allocateOutputChannels(i, 1);
    }
  }

  /**
   * Handles dynamic reallocation of input/output channels buffer. (channel numbers may vary during lifecycle)
   */
  reallocateChannelsIfNeeded(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
  ) {
    for (let i = 0; i < this.nbInputs; i++) {
      const nbChannels = inputs[i].length;
      if (nbChannels !== this.inputBuffers[i].length) {
        this.allocateInputChannels(i, nbChannels);
      }
    }

    for (let i = 0; i < this.nbOutputs; i++) {
      const nbChannels = outputs[i].length;
      if (nbChannels !== this.outputBuffers[i].length) {
        this.allocateOutputChannels(i, nbChannels);
      }
    }
  }

  allocateInputChannels(inputIndex: number, nbChannels: number) {
    // allocate input buffers

    this.inputBuffers[inputIndex] = new Array(nbChannels);
    for (let i = 0; i < nbChannels; i++) {
      this.inputBuffers[inputIndex][i] = new Float32Array(
        this.blockSize + WEBAUDIO_BLOCK_SIZE,
      );
      this.inputBuffers[inputIndex][i].fill(0);
    }

    // allocate input buffers to send and head pointers to copy from
    // (cannot directly send a pointer/subarray because input may be modified)
    this.inputBuffersHead[inputIndex] = new Array(nbChannels);
    this.inputBuffersToSend[inputIndex] = new Array(nbChannels);
    for (let i = 0; i < nbChannels; i++) {
      this.inputBuffersHead[inputIndex][i] = this.inputBuffers[inputIndex][
        i
      ].subarray(0, this.blockSize);
      this.inputBuffersToSend[inputIndex][i] = new Float32Array(this.blockSize);
    }
  }

  allocateOutputChannels(outputIndex: number, nbChannels: number) {
    // allocate output buffers
    this.outputBuffers[outputIndex] = new Array(nbChannels);
    for (let i = 0; i < nbChannels; i++) {
      this.outputBuffers[outputIndex][i] = new Float32Array(this.blockSize);
      this.outputBuffers[outputIndex][i].fill(0);
    }

    // allocate output buffers to retrieve
    // (cannot send a pointer/subarray because new output has to be add to exising output)
    this.outputBuffersToRetrieve[outputIndex] = new Array(nbChannels);
    for (let i = 0; i < nbChannels; i++) {
      this.outputBuffersToRetrieve[outputIndex][i] = new Float32Array(
        this.blockSize,
      );
      this.outputBuffersToRetrieve[outputIndex][i].fill(0);
    }
  }

  /**
   * Read next web audio block to input buffers
   */
  readInputs(inputs: Float32Array[][]) {
    // Paused playback may stop delivering new samples.
    if (inputs[0].length && inputs[0][0].length === 0) {
      for (let i = 0; i < this.nbInputs; i++) {
        for (const buffer of this.inputBuffers[i]) {
          buffer.fill(0, this.blockSize);
        }
      }
      return;
    }

    for (let i = 0; i < this.nbInputs; i++) {
      for (let j = 0; j < this.inputBuffers[i].length; j++) {
        const webAudioBlock = inputs[i][j];
        this.inputBuffers[i][j].set(webAudioBlock, this.blockSize);
      }
    }
  }

  /**
   * Write next web audio block from output buffers
   */
  writeOutputs(outputs: Float32Array[][]) {
    for (let i = 0; i < this.nbInputs; i++) {
      for (let j = 0; j < this.inputBuffers[i].length; j++) {
        const webAudioBlock = this.outputBuffers[i][j].subarray(
          0,
          WEBAUDIO_BLOCK_SIZE,
        );
        outputs[i][j].set(webAudioBlock);
      }
    }
  }

  /**
   * Shift left content of input buffers to receive new web audio block
   */
  shiftInputBuffers() {
    for (let i = 0; i < this.nbInputs; i++) {
      for (const buffer of this.inputBuffers[i]) {
        buffer.copyWithin(0, WEBAUDIO_BLOCK_SIZE);
      }
    }
  }

  /**
   * Shift left content of output buffers to receive new web audio block
   */
  shiftOutputBuffers() {
    for (let i = 0; i < this.nbOutputs; i++) {
      for (const buffer of this.outputBuffers[i]) {
        buffer.copyWithin(0, WEBAUDIO_BLOCK_SIZE);
        buffer.subarray(this.blockSize - WEBAUDIO_BLOCK_SIZE).fill(0);
      }
    }
  }

  /**
   * Copy contents of input buffers to buffer actually sent to process
   */
  prepareInputBuffersToSend() {
    for (let i = 0; i < this.nbInputs; i++) {
      for (let j = 0; j < this.inputBuffers[i].length; j++) {
        this.inputBuffersToSend[i][j].set(this.inputBuffersHead[i][j]);
      }
    }
  }

  /**
   * Add contents of output buffers just processed to output buffers
   */
  handleOutputBuffersToRetrieve() {
    for (let i = 0; i < this.nbOutputs; i++) {
      for (let j = 0; j < this.outputBuffers[i].length; j++) {
        for (let k = 0; k < this.blockSize; k++) {
          this.outputBuffers[i][j][k] +=
            this.outputBuffersToRetrieve[i][j][k] / this.nbOverlaps;
        }
      }
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][], params: any) {
    this.reallocateChannelsIfNeeded(inputs, outputs);

    this.readInputs(inputs);
    this.shiftInputBuffers();
    this.prepareInputBuffersToSend();
    this.processOLA(
      this.inputBuffersToSend,
      this.outputBuffersToRetrieve,
      params,
    );
    this.handleOutputBuffersToRetrieve();
    this.writeOutputs(outputs);
    this.shiftOutputBuffers();

    return true;
  }

  processOLA(inputs: Float32Array[][], outputs: Float32Array[][], params: any) {
    console.assert(false, "Not overriden");
  }
}

function genHannWindow(length: number) {
  const win = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / length));
  }
  return win;
}

class PhaseVocoderProcessor extends OLAProcessor {
  static get parameterDescriptors() {
    return [
      {
        name: "pitchFactor",
        defaultValue: 1.0,
      },
    ];
  }

  fftSize: number;
  hannWindow: Float32Array;

  fft: FFT;
  freqComplexBuffers: any[];
  freqComplexBufferShifted: any;
  timeComplexBuffer: any;
  magnitudes: Float32Array;
  peakIndexes: Int32Array;
  nbPeaks: number;
  peakShifts: Float32Array;
  phases: Float32Array;

  constructor(options: any) {
    options.processorOptions = {
      blockSize: BUFFERED_BLOCK_SIZE,
    };
    super(options);

    this.fftSize = this.blockSize;

    this.hannWindow = genHannWindow(this.blockSize);

    // prepare FFT and pre-allocate buffers
    this.fft = new FFT(this.fftSize);
    this.freqComplexBuffers = [this.fft.createComplexArray()];
    this.freqComplexBufferShifted = this.fft.createComplexArray();
    this.timeComplexBuffer = this.fft.createComplexArray();
    this.magnitudes = new Float32Array(this.fftSize / 2 + 1);
    this.peakIndexes = new Int32Array(this.magnitudes.length);
    this.nbPeaks = 0;
    this.peakShifts = new Float32Array(this.magnitudes.length);
    this.phases = new Float32Array(this.magnitudes.length);

    console.log("audio worklet module loaded haha");
  }

  processOLA(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: any,
  ) {
    // no automation, take last value
    const pitchFactor =
      parameters.pitchFactor[parameters.pitchFactor.length - 1];

    for (let i = 0; i < this.nbInputs; i++) {
      // The channels share their peaks and phases. With their own, the two
      // sides of a sound in the middle would drift apart. (The node has one
      // input. A second one would need its own phases.)
      this.magnitudes.fill(0);
      for (let j = 0; j < inputs[i].length; j++) {
        this.freqComplexBuffers[j] ??= this.fft.createComplexArray();
        this.applyHannWindow(inputs[i][j]);
        this.fft.realTransform(this.freqComplexBuffers[j], inputs[i][j]);
        this.addMagnitudes(this.freqComplexBuffers[j]);
      }

      this.findPeaks();
      this.advancePhases(pitchFactor);

      for (let j = 0; j < inputs[i].length; j++) {
        // big assumption here: output is symetric to input
        const output = outputs[i][j];

        this.shiftPeaks(this.freqComplexBuffers[j]);

        this.fft.completeSpectrum(this.freqComplexBufferShifted);
        this.fft.inverseTransform(
          this.timeComplexBuffer,
          this.freqComplexBufferShifted,
        );
        this.fft.fromComplexArray(this.timeComplexBuffer, output);

        this.applyHannWindow(output);
      }
    }
  }

  /**
   * Apply Hann window in-place
   */
  applyHannWindow(input: Float32Array) {
    for (let i = 0; i < this.blockSize; i++) {
      input[i] = input[i] * this.hannWindow[i];
    }
  }

  /**
   * Add the squared magnitudes of one channel for peak finding
   */
  addMagnitudes(spectrum: any) {
    for (let i = 0, j = 0; i < this.magnitudes.length; i++, j += 2) {
      // no need to sqrt for peak finding
      this.magnitudes[i] += spectrum[j] ** 2 + spectrum[j + 1] ** 2;
    }
  }

  /**
   * Find peaks in spectrum magnitudes
   *
   * A peak is higher than the two bins on each side. Among the notes of a chord,
   * up to about 1 kHz, only the direct neighbours count: two notes a third apart
   * would otherwise often pass for one peak and move by the same distance, which
   * puts the softer one out of tune. Higher up that would only cut noise and
   * drum hits into more regions and blur them.
   */
  findPeaks() {
    this.nbPeaks = 0;
    let i = 2;
    const end = this.magnitudes.length - 2;

    while (i < end) {
      const mag = this.magnitudes[i];
      const reach = i < CLOSE_PEAKS_END ? 1 : 2;

      if (this.magnitudes[i - 1] >= mag || this.magnitudes[i - reach] >= mag) {
        i++;
        continue;
      }
      if (this.magnitudes[i + 1] >= mag || this.magnitudes[i + reach] >= mag) {
        i++;
        continue;
      }

      this.peakIndexes[this.nbPeaks] = i;
      this.nbPeaks++;
      i += 2;
    }
  }

  /**
   * Region of influence around a peak: from halfway to the peak before it to
   * halfway to the peak after it. The transform fills the spectrum only up to
   * the Nyquist bin and leaves intermediate values above it.
   */
  regionStart(peak: number) {
    if (peak === 0) return 0;
    const peakIndex = this.peakIndexes[peak];
    return peakIndex - Math.floor((peakIndex - this.peakIndexes[peak - 1]) / 2);
  }

  regionEnd(peak: number) {
    return peak < this.nbPeaks - 1
      ? this.regionStart(peak + 1)
      : this.magnitudes.length;
  }

  /**
   * How far a peak has to move, in bins and fractions of a bin
   *
   * The true frequency of a peak lies up to half a bin beside its highest bin.
   * For a steady tone under a Hann window the two bins next to that one give
   * the distance exactly.
   */
  exactShift(peakIndex: number, pitchFactor: number) {
    const before = Math.sqrt(this.magnitudes[peakIndex - 1]);
    const at = Math.sqrt(this.magnitudes[peakIndex]);
    const after = Math.sqrt(this.magnitudes[peakIndex + 1]);
    const offset = (2 * (after - before)) / (before + 2 * at + after);
    return (peakIndex + offset) * (pitchFactor - 1);
  }

  /**
   * Turn the phase of every region by what its shift adds in one hop
   *
   * shiftPeaks can only move a peak by whole bins, which alone would leave it up
   * to half a bin (12 Hz) out of tune. The pitch heard depends on how far the
   * phase moves on from one frame to the next, so the phase advances by the
   * exact shift: 2 * PI * shift * hopSize / fftSize per frame (Laroche and
   * Dolson, 1999). A peak continues the phase of the region that its bin was in
   * one frame before.
   */
  advancePhases(pitchFactor: number) {
    // The original key passes through unchanged.
    if (pitchFactor === 1) this.phases.fill(0);

    for (let i = 0; i < this.nbPeaks; i++) {
      const peakIndex = this.peakIndexes[i];
      this.peakShifts[i] = this.exactShift(peakIndex, pitchFactor);
      const advance =
        (2 * Math.PI * this.peakShifts[i] * this.hopSize) / this.fftSize;
      this.phases.fill(
        // A broken sample (NaN) would otherwise stay in the phases and mute
        // every song until the key is back at the original.
        (this.phases[peakIndex] + advance) % (2 * Math.PI) || 0,
        this.regionStart(i),
        this.regionEnd(i),
      );
    }
  }

  /**
   * Shift peaks and regions of influence into new spectrum
   */
  shiftPeaks(spectrum: any) {
    // zero-fill new spectrum
    this.freqComplexBufferShifted.fill(0);

    for (let i = 0; i < this.nbPeaks; i++) {
      const peakIndex = this.peakIndexes[i];
      const binShift = Math.round(this.peakShifts[i]);

      // Moving by n bins turns the middle of the frame, where the window is
      // highest, by n * PI. Taking that out again makes the frames line up there.
      const rotation = this.phases[peakIndex] + Math.PI * binShift;
      // Inside a frame the fraction of a bin is still missing, so overlapping
      // frames cancel slightly away from their middle, by up to 0.9 dB with two
      // Hann windows. The gain makes up for that.
      const gain = 1 + 0.41 * (this.peakShifts[i] - binShift) ** 2;
      const phaseShiftReal = gain * Math.cos(rotation);
      const phaseShiftImag = gain * Math.sin(rotation);

      // shift whole region of influence, dropping what would leave the spectrum
      const start = Math.max(this.regionStart(i), -binShift);
      const end = Math.min(
        this.regionEnd(i),
        this.magnitudes.length - binShift,
      );
      for (let binIndex = start; binIndex < end; binIndex++) {
        const indexReal = binIndex * 2;
        const indexImag = indexReal + 1;
        const valueReal = spectrum[indexReal];
        const valueImag = spectrum[indexImag];

        const indexShiftedReal = indexReal + binShift * 2;
        const indexShiftedImag = indexShiftedReal + 1;
        this.freqComplexBufferShifted[indexShiftedReal] +=
          valueReal * phaseShiftReal - valueImag * phaseShiftImag;
        this.freqComplexBufferShifted[indexShiftedImag] +=
          valueReal * phaseShiftImag + valueImag * phaseShiftReal;
      }
    }
  }
}

registerProcessor("phase-vocoder", PhaseVocoderProcessor);

export {};

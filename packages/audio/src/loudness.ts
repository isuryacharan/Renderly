// Loudness measurement (S8.1): EBU R128 as ITU-R BS.1770-4 defines it, with the loudness range of
// EBU Tech 3342 and the true peak of BS.1770-4 Annex 2. Pure and deterministic: no DOM, no Web
// Audio; samples go in chunk by chunk (any chunking gives the same answer) and the numbers come
// out at any time.
//
// - K-weighting: the two biquads of BS.1770 (a high shelf, then the "RLB" high pass), worked out
//   for any sample rate from their analogue prototypes; at 48 kHz they are the published ones.
// - Mean squares are summed per 100 ms sub-block. Momentary loudness is the last 4 sub-blocks
//   (400 ms), short-term the last 30 (3 s).
// - Integrated loudness gates the 400 ms blocks every 100 ms (75% overlap): absolute gate -70
//   LUFS, then a relative gate 10 LU under the loudness of the blocks over the absolute gate.
// - Loudness range: short-term values every 100 ms, absolute gate -70 LUFS, relative gate 20 LU
//   under their energy mean, then the 95th percentile less the 10th.
// - True peak: each channel oversampled 4× by a polyphase windowed-sinc interpolator (48 taps a
//   phase), the largest magnitude of it or of the samples themselves.
//
// Channels are weighted 1 (left, right, centre; BS.1770 weights surrounds 1.41, which a stereo
// mix never has). A sub-block not yet complete counts for nothing, as in other meters.

/** Loudness of silence, and of anything under the gates. */
export const SILENCE = -Infinity;
/** BS.1770's absolute gate. */
export const ABSOLUTE_GATE = -70;
/** Relative gates: integrated loudness and loudness range. */
export const RELATIVE_GATE = -10;
export const RANGE_GATE = -20;

/** One biquad: b0, b1, b2, a1, a2 (a0 = 1). */
export type Biquad = readonly [number, number, number, number, number];

/**
 * The K-weighting filter at `rate`: the high shelf (stage 1) and the high pass (stage 2), by the
 * bilinear transform of the prototypes BS.1770's 48 kHz coefficients come from.
 */
export function kWeighting(rate: number): [Biquad, Biquad] {
  let f0 = 1681.974450955533;
  const gainDb = 3.999843853973347;
  let q = 0.7071752369554196;
  let k = Math.tan((Math.PI * f0) / rate);
  const vh = Math.pow(10, gainDb / 20);
  const vb = Math.pow(vh, 0.4996667741545416);
  let a0 = 1 + k / q + k * k;
  const shelf: Biquad = [
    (vh + (vb * k) / q + k * k) / a0,
    (2 * (k * k - vh)) / a0,
    (vh - (vb * k) / q + k * k) / a0,
    (2 * (k * k - 1)) / a0,
    (1 - k / q + k * k) / a0,
  ];
  f0 = 38.13547087602444;
  q = 0.5003270373238773;
  k = Math.tan((Math.PI * f0) / rate);
  a0 = 1 + k / q + k * k;
  const highPass: Biquad = [1, -2, 1, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0];
  return [shelf, highPass];
}

/** Loudness in LUFS of a summed mean square (`-Infinity` for 0). */
export const loudnessOf = (energy: number): number =>
  energy > 0 ? -0.691 + 10 * Math.log10(energy) : SILENCE;

/** The mean square whose loudness is `lufs`. */
export const energyOf = (lufs: number): number => Math.pow(10, (lufs + 0.691) / 10);

/** Decibels of a linear magnitude (`-Infinity` for 0). */
export const toDb = (value: number): number => (value > 0 ? 20 * Math.log10(value) : SILENCE);

/** True peak: oversampling factor and taps per phase. */
export const TRUE_PEAK_FACTOR = 4;
export const TRUE_PEAK_TAPS = 12;

/**
 * The interpolator's phases: phase p, tap i multiplies the sample i back. A windowed sinc
 * (Kaiser, beta 7) cutting at the input's Nyquist frequency, each phase scaled to unity gain at
 * 0 Hz so a constant reads exactly as itself.
 */
function truePeakPhases(): Float64Array[] {
  const n = TRUE_PEAK_FACTOR * TRUE_PEAK_TAPS;
  const centre = (n - 1) / 2;
  const beta = 7;
  const bessel = (x: number) => {
    let sum = 1;
    let term = 1;
    for (let k = 1; k < 40; k++) {
      term *= (x / (2 * k)) * (x / (2 * k));
      sum += term;
    }
    return sum;
  };
  const taps = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const x = (k - centre) / TRUE_PEAK_FACTOR;
    const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const r = (2 * k) / (n - 1) - 1;
    taps[k] = (sinc * bessel(beta * Math.sqrt(Math.max(0, 1 - r * r)))) / bessel(beta);
  }
  return Array.from({ length: TRUE_PEAK_FACTOR }, (_, p) => {
    const phase = new Float64Array(TRUE_PEAK_TAPS);
    let sum = 0;
    for (let i = 0; i < TRUE_PEAK_TAPS; i++) sum += phase[i] = taps[TRUE_PEAK_FACTOR * i + p] ?? 0;
    for (let i = 0; i < TRUE_PEAK_TAPS; i++) phase[i] = (phase[i] ?? 0) / sum;
    return phase;
  });
}

/** The true-peak interpolator's phases (also the limiter's, decision 0047). */
export const TRUE_PEAK_PHASES: readonly Float64Array[] = truePeakPhases();
const PHASES = TRUE_PEAK_PHASES;

/** What a measurement found. Loudness in LUFS, range in LU, peaks in dBTP and dBFS. */
export interface LoudnessResult {
  integrated: number;
  /** The largest momentary (400 ms) and short-term (3 s) loudness. */
  momentaryMax: number;
  shortTermMax: number;
  range: number;
  truePeak: number;
  samplePeak: number;
  /** Seconds measured (whole sub-blocks). */
  seconds: number;
}

/**
 * Loudness values binned 0.01 LU wide from the absolute gate up, with each bin's count and summed
 * energy: what a meter that runs for hours keeps instead of every value (the live readout). Gates
 * fall on a bin's edge, so a result is within 0.01 LU of the exact one.
 */
export class LoudnessHistogram {
  static readonly STEP = 0.01;
  static readonly TOP = 10;
  private readonly counts: Uint32Array;
  private readonly energies: Float64Array;
  private n = 0;
  private sum = 0;

  constructor() {
    const bins = Math.ceil((LoudnessHistogram.TOP - ABSOLUTE_GATE) / LoudnessHistogram.STEP);
    this.counts = new Uint32Array(bins);
    this.energies = new Float64Array(bins);
  }

  private binOf(loudness: number): number {
    const i = Math.floor((loudness - ABSOLUTE_GATE) / LoudnessHistogram.STEP);
    return Math.min(this.counts.length - 1, Math.max(0, i));
  }

  /** Adds an energy (mean square) over the absolute gate; quieter ones are not kept. */
  add(energy: number): void {
    if (!(energy > energyOf(ABSOLUTE_GATE))) return;
    const i = this.binOf(loudnessOf(energy));
    this.counts[i] = (this.counts[i] ?? 0) + 1;
    this.energies[i] = (this.energies[i] ?? 0) + energy;
    this.n++;
    this.sum += energy;
  }

  /** Gated loudness of 400 ms blocks (as `integratedOf`). */
  integrated(): number {
    if (this.n === 0) return SILENCE;
    const from = this.binOf(loudnessOf((this.sum / this.n) * Math.pow(10, RELATIVE_GATE / 10)));
    let sum = 0;
    let n = 0;
    for (let i = from; i < this.counts.length; i++) {
      sum += this.energies[i] ?? 0;
      n += this.counts[i] ?? 0;
    }
    return n === 0 ? SILENCE : loudnessOf(sum / n);
  }

  /** Loudness range of short-term windows (as `rangeOf`). */
  range(): number {
    if (this.n === 0) return 0;
    const from = this.binOf(loudnessOf((this.sum / this.n) * Math.pow(10, RANGE_GATE / 10)));
    let kept = 0;
    for (let i = from; i < this.counts.length; i++) kept += this.counts[i] ?? 0;
    if (kept === 0) return 0;
    // Nearest rank, as rangeOf: the value at index round((kept - 1) × p) in sorted order.
    const at = (p: number) => {
      const rank = Math.round((kept - 1) * p);
      let seen = 0;
      for (let i = from; i < this.counts.length; i++) {
        seen += this.counts[i] ?? 0;
        if (seen > rank) return ABSOLUTE_GATE + (i + 0.5) * LoudnessHistogram.STEP;
      }
      return ABSOLUTE_GATE;
    };
    return at(0.95) - at(0.1);
  }
}

export class LoudnessMeter {
  readonly rate: number;
  readonly channels: number;
  private readonly subLength: number;
  private readonly filters: [Biquad, Biquad];
  /** Per channel: z1, z2 of each stage (transposed direct form II, in doubles). */
  private readonly state: Float64Array[];
  /** Per channel: the last TRUE_PEAK_TAPS samples, newest at `tpAt`. */
  private readonly history: Float64Array[];
  private tpAt = 0;
  private peak = 0;
  private samplePeakValue = 0;
  /** Per channel, summed squares of the sub-block being filled; its sample count. */
  private readonly current: Float64Array;
  private filled = 0;
  /** Summed squares of the last 30 complete sub-blocks (a ring) and how many there are. */
  private readonly recent = new Float64Array(30);
  private count = 0;
  /**
   * Mean squares of every 400 ms block and every 3 s short-term window, one per 100 ms; or, for
   * a meter that runs for hours, histograms of them (`histograms` in the constructor).
   */
  private readonly blocks: number[] = [];
  private readonly shortTerms: number[] = [];
  private readonly blockHistogram: LoudnessHistogram | null;
  private readonly shortTermHistogram: LoudnessHistogram | null;
  private momentaryMaxEnergy = 0;
  private shortTermMaxEnergy = 0;

  /**
   * `histograms`: keep integrated and range in fixed-size histograms (within 0.01 LU, constant
   * time and memory, for the live readout in the audio thread) instead of every value (exact).
   */
  constructor(rate: number, channels = 2, { histograms = false } = {}) {
    if (!(rate > 0) || !Number.isInteger(channels) || channels < 1)
      throw new RangeError("A loudness meter needs a rate and at least one channel");
    this.rate = rate;
    this.channels = channels;
    this.subLength = Math.round(rate / 10);
    this.filters = kWeighting(rate);
    this.state = Array.from({ length: channels }, () => new Float64Array(4));
    this.history = Array.from({ length: channels }, () => new Float64Array(TRUE_PEAK_TAPS));
    this.current = new Float64Array(channels);
    this.blockHistogram = histograms ? new LoudnessHistogram() : null;
    this.shortTermHistogram = histograms ? new LoudnessHistogram() : null;
  }

  /** Measures `frames` samples of each channel's plane (a missing plane repeats the first). */
  push(planes: readonly Float32Array[], frames = planes[0]?.length ?? 0): void {
    const [s, h] = this.filters;
    const first = planes[0];
    if (!first) return;
    let done = 0;
    while (done < frames) {
      const n = Math.min(frames - done, this.subLength - this.filled);
      for (let c = 0; c < this.channels; c++) {
        const input = planes[c] ?? first;
        const z = this.state[c] as Float64Array;
        const past = this.history[c] as Float64Array;
        let z0 = z[0] ?? 0;
        let z1 = z[1] ?? 0;
        let z2 = z[2] ?? 0;
        let z3 = z[3] ?? 0;
        let at = this.tpAt;
        let peak = this.peak;
        let samplePeak = this.samplePeakValue;
        // Summed sample by sample in order, so chunking cannot change the sum.
        let squares = this.current[c] ?? 0;
        for (let i = done; i < done + n; i++) {
          const x = input[i] ?? 0;
          // K-weighting, two stages.
          const y1 = s[0] * x + z0;
          z0 = s[1] * x - s[3] * y1 + z1;
          z1 = s[2] * x - s[4] * y1;
          const y2 = h[0] * y1 + z2;
          z2 = h[1] * y1 - h[3] * y2 + z3;
          z3 = h[2] * y1 - h[4] * y2;
          squares += y2 * y2;
          // True peak: the newest sample, then each phase of the interpolator over the history.
          at = at === 0 ? TRUE_PEAK_TAPS - 1 : at - 1;
          past[at] = x;
          const magnitude = Math.abs(x);
          if (magnitude > samplePeak) samplePeak = magnitude;
          for (let p = 0; p < TRUE_PEAK_FACTOR; p++) {
            const phase = PHASES[p] as Float64Array;
            let sum = 0;
            let j = at;
            for (let t = 0; t < TRUE_PEAK_TAPS; t++) {
              sum += (phase[t] ?? 0) * (past[j] ?? 0);
              j = j === TRUE_PEAK_TAPS - 1 ? 0 : j + 1;
            }
            const a = Math.abs(sum);
            if (a > peak) peak = a;
          }
        }
        z[0] = z0;
        z[1] = z1;
        z[2] = z2;
        z[3] = z3;
        this.current[c] = squares;
        this.peak = peak;
        this.samplePeakValue = samplePeak;
        if (c === this.channels - 1) this.tpAt = at;
      }
      this.filled += n;
      done += n;
      if (this.filled === this.subLength) this.closeSubBlock();
    }
  }

  private closeSubBlock(): void {
    let squares = 0;
    for (const sum of this.current) squares += sum;
    this.recent[this.count % 30] = squares;
    this.count++;
    this.current.fill(0);
    this.filled = 0;
    if (this.count >= 4) {
      const block = this.sumLast(4) / (4 * this.subLength);
      if (this.blockHistogram) this.blockHistogram.add(block);
      else this.blocks.push(block);
      if (block > this.momentaryMaxEnergy) this.momentaryMaxEnergy = block;
    }
    if (this.count >= 30) {
      const window = this.sumLast(30) / (30 * this.subLength);
      if (this.shortTermHistogram) this.shortTermHistogram.add(window);
      else this.shortTerms.push(window);
      if (window > this.shortTermMaxEnergy) this.shortTermMaxEnergy = window;
    }
  }

  private sumLast(n: number): number {
    let sum = 0;
    for (let i = 1; i <= n; i++) sum += this.recent[(this.count - i) % 30] ?? 0;
    return sum;
  }

  /** Complete 100 ms sub-blocks measured so far. */
  get subBlocks(): number {
    return this.count;
  }

  /** Loudness of the last 400 ms (silence until there is that much). */
  momentary(): number {
    return this.count >= 4 ? loudnessOf(this.sumLast(4) / (4 * this.subLength)) : SILENCE;
  }

  /** Loudness of the last 3 s (silence until there is that much). */
  shortTerm(): number {
    return this.count >= 30 ? loudnessOf(this.sumLast(30) / (30 * this.subLength)) : SILENCE;
  }

  /** Gated loudness of everything so far. */
  integrated(): number {
    return this.blockHistogram ? this.blockHistogram.integrated() : integratedOf(this.blocks);
  }

  /** Loudness range so far, in LU (0 until there are short-term values over the gates). */
  range(): number {
    return this.shortTermHistogram ? this.shortTermHistogram.range() : rangeOf(this.shortTerms);
  }

  /** The largest true peak so far, in dBTP. */
  truePeak(): number {
    return toDb(Math.max(this.peak, this.samplePeakValue));
  }

  result(): LoudnessResult {
    return {
      integrated: this.integrated(),
      momentaryMax: loudnessOf(this.momentaryMaxEnergy),
      shortTermMax: loudnessOf(this.shortTermMaxEnergy),
      range: this.range(),
      truePeak: this.truePeak(),
      samplePeak: toDb(this.samplePeakValue),
      seconds: (this.count * this.subLength) / this.rate,
    };
  }
}

/** Integrated loudness of 400 ms block energies, gated (BS.1770-4 §2.8). */
export function integratedOf(blocks: readonly number[]): number {
  const absolute = energyOf(ABSOLUTE_GATE);
  let sum = 0;
  let n = 0;
  for (const e of blocks)
    if (e > absolute) {
      sum += e;
      n++;
    }
  if (n === 0) return SILENCE;
  const relative = (sum / n) * Math.pow(10, RELATIVE_GATE / 10);
  sum = 0;
  n = 0;
  for (const e of blocks)
    if (e > absolute && e > relative) {
      sum += e;
      n++;
    }
  return n === 0 ? SILENCE : loudnessOf(sum / n);
}

/** Loudness range of short-term energies (EBU Tech 3342). */
export function rangeOf(shortTerms: readonly number[]): number {
  const absolute = energyOf(ABSOLUTE_GATE);
  const over = shortTerms.filter((e) => e > absolute);
  if (over.length === 0) return 0;
  const mean = over.reduce((a, e) => a + e, 0) / over.length;
  const relative = mean * Math.pow(10, RANGE_GATE / 10);
  const kept = over
    .filter((e) => e > relative)
    .map(loudnessOf)
    .sort((a, b) => a - b);
  if (kept.length === 0) return 0;
  const at = (p: number) => kept[Math.round((kept.length - 1) * p)] ?? 0;
  return at(0.95) - at(0.1);
}

/** Measures whole planes at once. */
export function measureLoudness(planes: readonly Float32Array[], rate: number): LoudnessResult {
  const meter = new LoudnessMeter(rate, Math.max(1, planes.length));
  meter.push(planes);
  return meter.result();
}

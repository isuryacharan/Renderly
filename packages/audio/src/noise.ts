// Noise reduction (S8.3, decision 0053): steady noise (hiss, hum, a fan) taken out of a sound by
// turning each frequency down while it holds nothing but noise. Pure: no Web Audio, no DOM.
//
// - What the noise is like is not guessed while playing. `NoiseProfiler` listens to the whole sound
//   once and keeps, per band, the level it falls to in its quiet moments (a low quantile over time:
//   Stahl, Fischer and Bippus, "Quantile based noise estimation for spectral subtraction and Wiener
//   filtering", ICASSP 2000). That profile is stored in the project.
// - `NoiseReducer` then works on short overlapping spectra. A frequency's gain is a Wiener gain where
//   there is sound over the noise and the chosen floor where there is none, mixed by how likely
//   sound is there (after Cohen and Berdugo, "Speech enhancement for non-stationary noise
//   environments", Signal Processing 81, 2001). Both come from the power averaged over
//   neighbouring frames and frequencies, before and after: an average over a fixed stretch, not a
//   running one. So a sample depends on the sound within REACH of it and on nothing earlier, and a
//   start anywhere gives the same samples as having played there.
//
// Spectra start on multiples of HOP on the timeline's sample grid, whatever the chunks are.

import { fftOf } from "./fft";

/** Samples of a spectrum: 21 ms at 48 kHz. */
export const NOISE_FRAME = 1024;
const N = NOISE_FRAME;
/** Samples from one spectrum to the next. */
export const NOISE_HOP = N / 4;
const HOP = NOISE_HOP;
const BINS = N / 2 + 1;
/** Frames averaged on either side when looking for sound. */
const SIDE = 4;
/** How far ahead of its output the reducer reads, in samples (43 ms at 48 kHz). */
export const NOISE_LOOKAHEAD = N + SIDE * HOP;
/** How far back a sample of output depends on the input. */
export const NOISE_REACH = N + SIDE * HOP;

const FFT = fftOf(N);
/** √Hann, used before and after the transform: their product overlaps to exactly 2. */
const WINDOW = Float64Array.from({ length: N }, (_, i) => Math.sin((Math.PI * i) / N));
const WINDOW_POWER = N / 2;
const OVERLAP_SUM = 2;

// --- bands ---

/** First bin of each band of a profile, and one past the last: single bins at first, then 6%. */
const EDGES: readonly number[] = (() => {
  const edges = [0];
  for (let at = 0; at < BINS;) {
    at = Math.min(BINS, at + Math.max(1, Math.round(at * 0.06)));
    edges.push(at);
  }
  return edges;
})();

/** How many levels a noise profile holds. */
export const NOISE_BANDS = EDGES.length - 1;
/** Levels are dB of the white noise (full scale 0) that has this density. */
export const NOISE_FLOOR_DB = -140;

/** The stored levels as a power per bin. */
function profilePower(levels: readonly number[]): Float64Array {
  const out = new Float64Array(BINS);
  for (let b = 0; b < NOISE_BANDS; b++) {
    const power = Math.pow(10, (levels[b] ?? NOISE_FLOOR_DB) / 10) * WINDOW_POWER;
    for (let k = EDGES[b] as number; k < (EDGES[b + 1] as number); k++) out[k] = power;
  }
  return out;
}

/**
 * The spectrum of both channels at once: `re` takes the left, `im` the right, so the power of the
 * two together comes out without taking them apart, and a gain applied to both keeps the picture.
 */
function analyse(re: Float64Array, im: Float64Array, power: Float64Array): void {
  for (let i = 0; i < N; i++) {
    re[i] = (re[i] as number) * (WINDOW[i] as number);
    im[i] = (im[i] as number) * (WINDOW[i] as number);
  }
  FFT(re, im, false);
  for (let k = 0; k < BINS; k++) {
    const m = k === 0 ? 0 : N - k;
    const a = re[k] as number;
    const b = im[k] as number;
    const c = re[m] as number;
    const d = im[m] as number;
    // (|L|² + |R|²) / 2, the mean of the channels.
    power[k] = (a * a + b * b + c * c + d * d) / 4;
  }
}

// --- the profile ---

/** Spectra averaged (about 85 ms) before the quiet moments are looked for. */
const QUIET_FRAMES = 16;
/** The share of the time the level is at or under what is taken for noise. */
const QUANTILE = 0.1;
/** Frames quieter than this are digital silence (gaps, gates) and say nothing about the noise. */
const SILENT = Math.pow(10, -10) * WINDOW_POWER;
const STEP_DB = 0.25;
const LEVELS = Math.round(-NOISE_FLOOR_DB / STEP_DB) + 80;

/**
 * How far under the true level the quantile of an averaged noise power lies, in dB: the average of
 * `QUIET_FRAMES` overlapping spectra over `width` bins is close to a gamma variable, whose quantile
 * the Wilson-Hilferty approximation gives.
 */
function quantileBias(width: number): number {
  // Neighbouring √Hann spectra, a quarter apart, are alike: 16 of them count for about 6.
  const k = (QUIET_FRAMES / 2.6) * (1 + (width - 1) / 1.5);
  const z = -1.2816; // the normal quantile of 0.1
  const s = 1 / (9 * k);
  return 10 * Math.log10(Math.pow(1 - s + z * Math.sqrt(s), 3));
}

/** Listens to a sound from start to end and gives its noise profile. */
export class NoiseProfiler {
  private readonly held = [new Float64Array(N), new Float64Array(N)] as const;
  private fill = 0;
  private readonly re = new Float64Array(N);
  private readonly im = new Float64Array(N);
  private readonly power = new Float64Array(BINS);
  /** The band powers of the last QUIET_FRAMES spectra, and their sums. */
  private readonly recent = Array.from(
    { length: QUIET_FRAMES },
    () => new Float64Array(NOISE_BANDS),
  );
  private at = 0;
  private run = 0;
  private readonly counts = Array.from({ length: NOISE_BANDS }, () => new Uint32Array(LEVELS));
  private total = 0;

  push(planes: readonly (Float32Array | Float64Array)[], frames: number): void {
    const left = planes[0] as Float32Array;
    const right = (planes[1] ?? planes[0]) as Float32Array;
    const [l, r] = this.held;
    for (let i = 0; i < frames; i++) {
      l[this.fill] = left[i] as number;
      r[this.fill] = right[i] as number;
      if (++this.fill < N) continue;
      this.spectrum();
      l.copyWithin(0, HOP);
      r.copyWithin(0, HOP);
      this.fill = N - HOP;
    }
  }

  private spectrum(): void {
    this.re.set(this.held[0]);
    this.im.set(this.held[1]);
    analyse(this.re, this.im, this.power);
    const bands = this.recent[this.at] as Float64Array;
    let sum = 0;
    for (let b = 0; b < NOISE_BANDS; b++) {
      const from = EDGES[b] as number;
      const to = EDGES[b + 1] as number;
      let p = 0;
      for (let k = from; k < to; k++) p += this.power[k] as number;
      sum += p;
      bands[b] = p / (to - from);
    }
    if (sum / BINS < SILENT) {
      this.run = 0;
      return;
    }
    this.at = (this.at + 1) % QUIET_FRAMES;
    if (++this.run < QUIET_FRAMES) return;
    this.total++;
    for (let b = 0; b < NOISE_BANDS; b++) {
      let p = 0;
      for (const frame of this.recent) p += frame[b] as number;
      const db = 10 * Math.log10(p / QUIET_FRAMES / WINDOW_POWER + 1e-30);
      const level = Math.round((db - NOISE_FLOOR_DB) / STEP_DB);
      const counts = this.counts[b] as Uint32Array;
      const slot = Math.min(LEVELS - 1, Math.max(0, level));
      counts[slot] = (counts[slot] as number) + 1;
    }
  }

  /** Null when there was too little sound to tell (under about half a second, or only silence). */
  finish(): number[] | null {
    if (this.total < 60) return null;
    const wanted = Math.max(1, Math.ceil(this.total * QUANTILE));
    return this.counts.map((counts, b) => {
      let seen = 0;
      let level = 0;
      while (level < LEVELS - 1 && (seen += counts[level] as number) < wanted) level++;
      const width = (EDGES[b + 1] as number) - (EDGES[b] as number);
      const db = NOISE_FLOOR_DB + level * STEP_DB - quantileBias(width);
      return Math.round(Math.min(0, Math.max(NOISE_FLOOR_DB, db)) * 10) / 10;
    });
  }
}

// --- the reducer ---

export interface NoiseValues {
  /** dB: how far a frequency that holds only noise is turned down; 0 changes nothing. */
  reduction: number;
  /** dB added to the profile: more takes out more, and more of the quiet sound with it. */
  sensitivity: number;
}

/** Sound is taken for absent under LOW dB over the noise (averaged power) and present over HIGH. */
const LOW_DB = 1.5;
const HIGH_DB = 6;

/** Samples of input kept: every spectrum an output sample needs, and room for a whole hop. */
const RING = (() => {
  let size = 1;
  while (size < 2 * N + (2 * SIDE + 2) * HOP) size *= 2;
  return size;
})();
/** Spectra kept: those averaged around the ones that overlap an output hop. */
const FRAMES = 16;

interface Spectrum {
  index: number;
  re: Float64Array;
  im: Float64Array;
  power: Float64Array;
}

/** Weights of the average over neighbouring frames (a triangle) and bins. */
const FRAME_WEIGHTS = Array.from({ length: 2 * SIDE + 1 }, (_, i) => SIDE + 1 - Math.abs(i - SIDE));
const FRAME_SUM = FRAME_WEIGHTS.reduce((a, b) => a + b, 0);

/**
 * Takes a stream in sample by sample and hands it back NOISE_LOOKAHEAD samples later with the
 * noise turned down. `position` is the timeline sample of the first input of each run; runs follow
 * one another.
 */
export class NoiseReducer {
  private readonly left = new Float64Array(RING);
  private readonly right = new Float64Array(RING);
  private readonly spectra: Spectrum[] = Array.from({ length: FRAMES }, () => ({
    index: NaN,
    re: new Float64Array(N),
    im: new Float64Array(N),
    power: new Float64Array(BINS),
  }));
  /** Cleaned spectra back in time, by frame index, for the overlap. */
  private readonly cleaned = Array.from({ length: 4 }, () => ({
    index: NaN,
    left: new Float64Array(N),
    right: new Float64Array(N),
  }));
  private readonly outL = new Float64Array(HOP);
  private readonly outR = new Float64Array(HOP);
  private readonly near = new Float64Array(BINS);
  private readonly wide = new Float64Array(BINS);
  private readonly gains = new Float64Array(BINS);
  private noise: Float64Array | null = null;
  private profile: readonly number[] | null = null;
  private values: NoiseValues = { reduction: 0, sensitivity: 0 };
  /** The first sample ever given: before it there was silence. */
  private first = NaN;
  private hop = NaN;

  /** New values (and profile) for the samples that follow; no profile passes the sound through. */
  prepare(profile: readonly number[] | null, values: NoiseValues): void {
    if (profile !== this.profile) {
      this.profile = profile;
      this.noise = profile ? profilePower(profile) : null;
    }
    this.values = values;
  }

  run(
    left: Float32Array | Float64Array,
    right: Float32Array | Float64Array,
    from: number,
    to: number,
    position: number,
  ): void {
    if (Number.isNaN(this.first)) this.first = position;
    for (let i = from; i < to; i++) {
      const n = position + i - from;
      const slot = modulo(n, RING);
      this.left[slot] = left[i] as number;
      this.right[slot] = right[i] as number;
      const out = n - NOISE_LOOKAHEAD;
      const hop = Math.floor(out / HOP);
      const offset = out - hop * HOP;
      if (!this.noise || this.values.reduction === 0) {
        const back = modulo(out, RING);
        left[i] = out >= this.first ? (this.left[back] as number) : 0;
        right[i] = out >= this.first ? (this.right[back] as number) : 0;
        this.hop = NaN;
        continue;
      }
      if (hop !== this.hop) {
        this.synthesise(hop);
        this.hop = hop;
      }
      left[i] = this.outL[offset] as number;
      right[i] = this.outR[offset] as number;
    }
  }

  /** The spectrum that starts at hop `index`, from the kept input. */
  private spectrum(index: number): Spectrum {
    const s = this.spectra[modulo(index, FRAMES)] as Spectrum;
    if (s.index === index) return s;
    s.index = index;
    const start = index * HOP;
    for (let i = 0; i < N; i++) {
      const n = start + i;
      const slot = modulo(n, RING);
      const known = n >= this.first;
      s.re[i] = known ? (this.left[slot] as number) : 0;
      s.im[i] = known ? (this.right[slot] as number) : 0;
    }
    analyse(s.re, s.im, s.power);
    return s;
  }

  /** The finished samples of hop `hop`: the overlap of the four cleaned frames that cover it. */
  private synthesise(hop: number): void {
    this.outL.fill(0);
    this.outR.fill(0);
    for (let f = hop - 3; f <= hop; f++) {
      const cleaned = this.clean(f);
      const at = (hop - f) * HOP;
      for (let i = 0; i < HOP; i++) {
        this.outL[i] = (this.outL[i] as number) + (cleaned.left[at + i] as number);
        this.outR[i] = (this.outR[i] as number) + (cleaned.right[at + i] as number);
      }
    }
  }

  private clean(index: number) {
    const kept = this.cleaned[modulo(index, 4)] as (typeof this.cleaned)[number];
    if (kept.index === index) return kept;
    kept.index = index;
    const spectrum = this.spectrum(index);
    this.workOutGains(index);
    const re = kept.left;
    const im = kept.right;
    for (let k = 0; k < BINS; k++) {
      const g = this.gains[k] as number;
      re[k] = (spectrum.re[k] as number) * g;
      im[k] = (spectrum.im[k] as number) * g;
      if (k === 0 || k === N / 2) continue;
      re[N - k] = (spectrum.re[N - k] as number) * g;
      im[N - k] = (spectrum.im[N - k] as number) * g;
    }
    FFT(re, im, true);
    for (let i = 0; i < N; i++) {
      const w = (WINDOW[i] as number) / (N * OVERLAP_SUM);
      re[i] = (re[i] as number) * w;
      im[i] = (im[i] as number) * w;
    }
    return kept;
  }

  /** The gain of each bin of frame `index`. */
  private workOutGains(index: number): void {
    const { near, wide, gains } = this;
    const noise = this.noise as Float64Array;
    const over = Math.pow(10, -this.values.sensitivity / 10);
    const floorDb = -this.values.reduction;
    near.fill(0);
    wide.fill(0);
    for (let d = -SIDE; d <= SIDE; d++) {
      const { power } = this.spectrum(index + d);
      const w = (FRAME_WEIGHTS[d + SIDE] as number) / FRAME_SUM;
      const close = Math.abs(d) <= 1 ? (d === 0 ? 0.5 : 0.25) : 0;
      for (let k = 0; k < BINS; k++) {
        const ratio = ((power[k] as number) / (noise[k] as number)) * over;
        wide[k] = (wide[k] as number) + w * ratio;
        if (close > 0) near[k] = (near[k] as number) + close * ratio;
      }
    }
    for (let k = 0; k < BINS; k++) {
      const a = wide[Math.max(0, k - 1)] as number;
      const b = wide[k] as number;
      const c = wide[Math.min(BINS - 1, k + 1)] as number;
      const level = 10 * Math.log10(Math.max(1e-12, (a + 2 * b + c) / 4));
      const present = Math.min(1, Math.max(0, (level - LOW_DB) / (HIGH_DB - LOW_DB)));
      const snr = Math.max(1e-3, (near[k] as number) - 1);
      const wiener = Math.max(floorDb, 20 * Math.log10(snr / (1 + snr)));
      gains[k] = Math.pow(10, (present * wiener + (1 - present) * floorDb) / 20);
    }
  }
}

const modulo = (a: number, b: number) => ((a % b) + b) % b;

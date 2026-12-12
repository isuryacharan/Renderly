// Beat detection (S8.4, decision 0050): where the beats of a piece of sound fall. Pure: samples in,
// beats out; the worker (beat-worker.ts) streams a file through it.
//
// Our own implementation of published methods:
// - Onset strength: the half-wave rectified rise of log band energies between short spectra
//   ("spectral flux"; S. Dixon, "Onset detection revisited", DAFx 2006; J. P. Bello et al., "A
//   tutorial on onset detection in music signals", IEEE TSAP 2005).
// - Tempo: windowed autocorrelation of the onset strength, weighted by a log-normal preference
//   for moderate tempi (D. Ellis, "Beat tracking by dynamic programming", JNMR 2007), followed
//   over time by a Viterbi path, so the tempo may drift or change (after A. Klapuri et al.,
//   "Analysis of the meter of acoustic musical signals", IEEE TASLP 2006).
// - Beats: Ellis's dynamic programme: the chain of times that collects the most onset strength
//   while keeping the spacing near the local tempo.
// - Each beat is then moved to the steepest rise of the sound's own level within 30 ms, since a
//   spectrum's window blurs an attack over its length.
//
// Memory: about 5 KB a second of sound is kept (the onset strength and the 1 ms level), never
// the sound. Times are seconds from the first sample pushed.

import { fft, FRAME } from "./stretch";

/** Names the algorithm in the analysis cache: raise it when the same sound may give other beats. */
export const BEATS_REVISION = "1";

/** Onset strength values a second. */
const FRAME_RATE = 200;
/** Length of a spectrum's window, s. */
const WINDOW_SECONDS = 0.03;
/** A spectrum is compared with the one this many frames before (15 ms: half a window). */
const FLUX_LAG = 3;
/** Level values a second, for placing beats on attacks. */
const LEVEL_RATE = 1000;
const BANDS = 32;
const LOWEST_HZ = 30;
const HIGHEST_HZ = 16_000;

/** Beat periods looked for, s: 220 to 40 beats a minute. */
const MIN_PERIOD = 60 / 220;
const MAX_PERIOD = 60 / 40;
/** The preferred tempo and how widely others are accepted (octaves). */
const CENTRE_PERIOD = 60 / 115;
const TEMPO_SPREAD = 1.1;
/** The tempo is worked out over this much sound, every TEMPO_HOP seconds. */
const TEMPO_WINDOW = 8;
const TEMPO_HOP = 1;
/** How strongly the beats keep to the tempo (Ellis's alpha). */
const TIGHTNESS = 100;
/** How far a beat may be moved to the attack next to it, s. */
const PLACE_WITHIN = 0.03;
/** Onset strength (nats a band) that counts as nothing: the ripple of a held note. */
const QUIET_FLUX = 0.02;
/** Below this pulse clarity there is no beat worth marking. */
export const MIN_CLARITY = 0.22;

export interface Beat {
  /** Seconds from the start of the sound. */
  time: number;
  /** How strong the attack at the beat is, 0 to 1 (1: as strong as the strongest tenth). */
  strength: number;
}

export interface BeatResult {
  /** In order; empty when no steady pulse was found. */
  beats: Beat[];
  /** Beats a minute over the whole sound (the median spacing), 0 without beats. */
  tempo: number;
  /** How clear the pulse is, 0 (none) to 1. */
  clarity: number;
}

/** Growing storage of numbers: chunks, so a long file never copies what it has. */
class Series {
  private readonly chunks: Float32Array[] = [];
  length = 0;

  push(value: number): void {
    const at = this.length % 8192;
    if (at === 0) this.chunks.push(new Float32Array(8192));
    (this.chunks[this.chunks.length - 1] as Float32Array)[at] = value;
    this.length++;
  }

  all(): Float32Array {
    const out = new Float32Array(this.length);
    this.chunks.forEach((c, i) =>
      out.set(c.subarray(0, Math.min(8192, this.length - i * 8192)), i * 8192),
    );
    return out;
  }
}

export class BeatDetector {
  /** Rates over 64 kHz are averaged down by this factor first. */
  private readonly divide: number;
  private readonly rate: number;
  private readonly window: Float32Array;
  /** The last samples, a ring as long as the window. */
  private readonly recent: Float32Array;
  private samples = 0;
  private partial = 0;
  private partialCount = 0;
  private nextFrame = 0;
  private readonly bandOf: Int16Array;
  private readonly history: Float32Array[] = [];
  private readonly onsets = new Series();
  private readonly levels = new Series();
  private levelSum = 0;
  private levelCount = 0;
  private nextLevelAt: number;
  private last = 0;
  private ending = false;
  private readonly re = new Float64Array(FRAME);
  private readonly im = new Float64Array(FRAME);

  constructor(sampleRate: number) {
    if (!(sampleRate > 0)) throw new Error(`Cannot find beats at ${sampleRate} Hz`);
    this.divide = Math.max(1, Math.ceil(sampleRate / 64_000));
    this.rate = sampleRate / this.divide;
    const size = Math.max(16, Math.round(this.rate * WINDOW_SECONDS));
    this.window = Float32Array.from(
      { length: size },
      (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / size),
    );
    this.recent = new Float32Array(size);
    this.nextLevelAt = this.rate / LEVEL_RATE;
    // Bands spaced evenly in pitch; the lowest ones share a bin when bins are wider.
    this.bandOf = new Int16Array(FRAME / 2 + 1).fill(-1);
    const top = Math.min(HIGHEST_HZ, this.rate / 2);
    const span = Math.log(top / LOWEST_HZ);
    for (let k = 1; k <= FRAME / 2; k++) {
      const hz = (k * this.rate) / FRAME;
      if (hz < LOWEST_HZ || hz > top) continue;
      this.bandOf[k] = Math.min(BANDS - 1, Math.floor((BANDS * Math.log(hz / LOWEST_HZ)) / span));
    }
  }

  /** Seconds of sound pushed so far. */
  get seconds(): number {
    return this.samples / this.rate;
  }

  /** Takes the next mono samples. */
  push(samples: Float32Array, count = samples.length): void {
    for (let i = 0; i < count; i++) {
      this.partial += samples[i] ?? 0;
      if (++this.partialCount < this.divide) continue;
      this.sample(this.partial / this.divide);
      this.partial = 0;
      this.partialCount = 0;
    }
  }

  private sample(x: number): void {
    this.recent[this.samples % this.recent.length] = x;
    this.samples++;
    // The level of the sound's steps (its difference), which shows attacks over held low notes.
    const step = x - this.last;
    this.last = x;
    this.levelSum += step * step + 0.02 * x * x;
    this.levelCount++;
    if (this.samples >= this.nextLevelAt) {
      this.levels.push(this.levelSum / this.levelCount);
      this.levelSum = 0;
      this.levelCount = 0;
      this.nextLevelAt = ((this.levels.length + 1) * this.rate) / LEVEL_RATE;
    }
    // Frame n's window is centred on n / FRAME_RATE.
    while (this.samples >= this.frameEnd(this.nextFrame)) this.frame();
  }

  private frameEnd(n: number): number {
    return Math.round((n * this.rate) / FRAME_RATE + this.window.length / 2);
  }

  private frame(): void {
    const { re, im, window, recent } = this;
    const size = window.length;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < size; i++)
      re[i] = (window[i] as number) * (recent[(this.samples + i) % size] as number);
    fft(re, im, false);
    const energy = new Float32Array(BANDS);
    for (let k = 1; k <= FRAME / 2; k++) {
      const band = this.bandOf[k] as number;
      if (band >= 0)
        energy[band] = (energy[band] as number) + (re[k] as number) ** 2 + (im[k] as number) ** 2;
    }
    const before = this.history[this.history.length - FLUX_LAG];
    let flux = 0;
    // A window that reaches past the end of the sound would hear the cut as an attack.
    if (before && !this.ending) {
      // Log magnitudes over a floor: about 80 dB under full scale, so silence's noise is not an
      // onset, and 60 dB under the sound itself, so a held note's ripple far from it is not one.
      let now = 0;
      let then = 0;
      for (let b = 0; b < BANDS; b++) {
        now += energy[b] as number;
        then += before[b] as number;
      }
      const floor = (size / 4) ** 2 * 1e-8 + 1e-6 * Math.max(now, then);
      for (let b = 0; b < BANDS; b++) {
        const rise = ((energy[b] as number) + floor) / ((before[b] as number) + floor);
        if (rise > 1) flux += 0.5 * Math.log(rise);
      }
    }
    this.onsets.push(Math.max(0, flux / BANDS - QUIET_FLUX));
    this.history.push(energy);
    if (this.history.length > FLUX_LAG) this.history.shift();
    this.nextFrame++;
  }

  /** The beats of everything pushed. Push nothing after it. */
  finish(): BeatResult {
    const seconds = this.seconds;
    // Zeros push the last windows through.
    this.ending = true;
    for (let i = 0; i < this.window.length; i++) this.sample(0);
    const none = { beats: [], tempo: 0, clarity: 0 };
    if (seconds < 2) return none;
    const onset = normalise(this.onsets.all());
    const path = tempoPath(onset);
    if (!path) return none;
    const times = track(onset, path.period);
    if (times.length < 4) return none;
    const levels = this.levels.all();
    const clarity = Math.min(1, path.clarity);
    if (clarity < MIN_CLARITY) return { beats: [], tempo: 0, clarity };
    const strengths = times.map((n) => peakNear(onset, n, 4));
    const loud = [...strengths].sort((a, b) => a - b)[Math.floor(strengths.length * 0.9)] || 1;
    const beats: Beat[] = [];
    times.forEach((n, i) => {
      const time = place(levels, (n - FLUX_LAG / 2) / FRAME_RATE);
      if (time < 0 || time >= seconds || time <= (beats[beats.length - 1]?.time ?? -1)) return;
      beats.push({ time, strength: Math.min(1, (strengths[i] as number) / loud) });
    });
    const gaps = beats.slice(1).map((b, i) => b.time - (beats[i] as Beat).time);
    gaps.sort((a, b) => a - b);
    const gap = gaps[gaps.length >> 1] ?? 0;
    return { beats, tempo: gap > 0 ? 60 / gap : 0, clarity };
  }
}

/** Running mean of `x` over ±`half` values. */
function smooth(x: Float32Array, half: number): Float32Array {
  const out = new Float32Array(x.length);
  let sum = 0;
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < x.length; i++) {
    while (hi < Math.min(x.length, i + half + 1)) sum += x[hi++] as number;
    while (lo < i - half) sum -= x[lo++] as number;
    out[i] = Math.max(0, sum) / (hi - lo);
  }
  return out;
}

/**
 * The onset strength over its surroundings: the local mean (0.5 s) taken off, then divided by
 * the local spread (4 s), so a quiet verse counts as much as a loud chorus.
 */
function normalise(flux: Float32Array): Float32Array {
  const n = flux.length;
  const mean = smooth(flux, Math.round(0.25 * FRAME_RATE));
  const out = new Float32Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const v = Math.max(0, (flux[i] as number) - (mean[i] as number));
    out[i] = v;
    total += v * v;
  }
  const squares = smooth(
    out.map((v) => v * v),
    2 * FRAME_RATE,
  );
  const whole = total / Math.max(1, n);
  for (let i = 0; i < n; i++)
    out[i] = (out[i] as number) / Math.sqrt((squares[i] as number) + 0.02 * whole + 1e-9);
  return out;
}

function peakNear(x: Float32Array, at: number, within: number): number {
  let best = 0;
  for (let i = Math.max(0, at - within); i <= Math.min(x.length - 1, at + within); i++)
    best = Math.max(best, x[i] as number);
  return best;
}

/**
 * The beat period (in onset frames) at every onset frame: per window, the autocorrelation of the
 * onset strength at each candidate period and its multiples; then the best path through the
 * windows, where changing tempo costs.
 */
function tempoPath(onset: Float32Array): { period: Float32Array; clarity: number } | null {
  // A little blur lets a played pulse, never exact to 5 ms, agree with itself.
  const x = blur(onset);
  const lo = Math.floor(MIN_PERIOD * FRAME_RATE);
  const hi = Math.ceil(MAX_PERIOD * FRAME_RATE);
  // Candidates about 1% apart.
  const periods: number[] = [];
  for (let p = lo; p <= hi; p = Math.max(p + 1, p * 1.01)) periods.push(p);
  const window = TEMPO_WINDOW * FRAME_RATE;
  const hop = TEMPO_HOP * FRAME_RATE;
  const count = Math.max(1, Math.ceil(x.length / hop));
  const prior = periods.map((p) =>
    Math.exp(-0.5 * (Math.log2(p / (CENTRE_PERIOD * FRAME_RATE)) / TEMPO_SPREAD) ** 2),
  );
  const scores: Float32Array[] = [];
  const clear: Float32Array[] = [];
  for (let w = 0; w < count; w++) {
    const middle = w * hop;
    const from = Math.max(0, Math.min(middle - window / 2, x.length - window));
    const to = Math.min(x.length, from + window);
    const ac = autocorrelation(x, from, to, hi * 2 + 2);
    const row = new Float32Array(periods.length);
    const own = new Float32Array(periods.length);
    periods.forEach((p, i) => {
      const one = valueAt(ac, p);
      // Two beats apart must agree as well; a period that skips real beats gains nothing.
      const two = valueAt(ac, 2 * p);
      const half = valueAt(ac, p / 2);
      own[i] = Math.max(0, (one + two) / 2);
      row[i] =
        Math.max(0, (one + 0.5 * two) / 1.5 - 0.15 * Math.max(0, half)) * (prior[i] as number);
    });
    scores.push(row);
    clear.push(own);
  }
  // Viterbi: a change of tempo by r octaves between windows costs CHANGE × |r|.
  const CHANGE = 2.5;
  const logs = periods.map((p) => Math.log2(p));
  let best = scores[0] as Float32Array;
  const from: Uint16Array[] = [];
  for (let w = 1; w < count; w++) {
    const row = scores[w] as Float32Array;
    const next = new Float32Array(periods.length);
    const back = new Uint16Array(periods.length);
    for (let i = 0; i < periods.length; i++) {
      let top = -Infinity;
      for (let j = 0; j < periods.length; j++) {
        const s =
          (best[j] as number) - CHANGE * Math.abs((logs[i] as number) - (logs[j] as number));
        if (s > top) {
          top = s;
          back[i] = j;
        }
      }
      next[i] = top + (row[i] as number);
    }
    from.push(back);
    best = next;
  }
  let at = 0;
  best.forEach((s, i) => {
    if (s > (best[at] as number)) at = i;
  });
  if (!((best[at] as number) > 0)) return null;
  const chosen = new Array<number>(count);
  for (let w = count - 1; w >= 0; w--) {
    chosen[w] = at;
    at = from[w - 1]?.[at] ?? at;
  }
  // Clarity: how well the sound repeats at the chosen tempo, over the windows that have sound.
  let sum = 0;
  let windows = 0;
  chosen.forEach((i, w) => {
    const row = clear[w] as Float32Array;
    if (row.every((v) => v === 0)) return;
    sum += row[i] as number;
    windows++;
  });
  const period = new Float32Array(onset.length);
  for (let n = 0; n < period.length; n++) {
    const w = Math.min(count - 1, Math.floor(n / hop));
    const a = periods[chosen[w] as number] as number;
    const b = periods[chosen[Math.min(count - 1, w + 1)] as number] as number;
    period[n] = a + (b - a) * Math.min(1, n / hop - w);
  }
  return { period, clarity: windows > 0 ? sum / windows : 0 };
}

function blur(x: Float32Array): Float32Array {
  const kernel = [0.06, 0.24, 0.4, 0.24, 0.06];
  const spread = 2;
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let sum = 0;
    for (let k = -2; k <= 2; k++) sum += (kernel[k + 2] as number) * (x[i + k * spread] ?? 0);
    out[i] = sum;
  }
  return out;
}

/** Autocorrelation of x[from, to) about its mean, at lags 0 to `lags`, as shares of lag 0. */
function autocorrelation(x: Float32Array, from: number, to: number, lags: number): Float32Array {
  const n = to - from;
  let mean = 0;
  for (let i = from; i < to; i++) mean += x[i] as number;
  mean /= Math.max(1, n);
  const y = new Float32Array(n);
  let power = 0;
  for (let i = 0; i < n; i++) {
    const v = (x[from + i] as number) - mean;
    y[i] = v;
    power += v * v;
  }
  const out = new Float32Array(lags + 1);
  if (power <= 1e-9) return out;
  power /= n;
  for (let lag = 1; lag <= lags; lag++) {
    const overlap = n - lag;
    if (overlap < n / 4) break;
    let sum = 0;
    for (let i = 0; i < overlap; i++) sum += (y[i] as number) * (y[i + lag] as number);
    out[lag] = sum / overlap / power;
  }
  return out;
}

function valueAt(x: Float32Array, at: number): number {
  const i = Math.floor(at);
  const a = x[i] ?? 0;
  return a + ((x[i + 1] ?? a) - a) * (at - i);
}

/** Ellis's dynamic programme: the onset frames of the beats, in order. */
function track(onset: Float32Array, period: Float32Array): number[] {
  const x = blur(onset);
  const n = x.length;
  const score = new Float32Array(n);
  const back = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const p = period[i] as number;
    let top = 0;
    let from = -1;
    const last = i - Math.max(1, Math.round(p / 2));
    for (let j = Math.max(0, i - Math.round(2 * p)); j <= last; j++) {
      const off = Math.log((i - j) / p);
      const s = (score[j] as number) - TIGHTNESS * off * off;
      if (s > top) {
        top = s;
        from = j;
      }
    }
    score[i] = (x[i] as number) + top;
    back[i] = from;
  }
  // The chain that ends best in the last stretch.
  let end = n - 1;
  for (let i = Math.max(0, n - Math.round(period[n - 1] as number)); i < n; i++)
    if ((score[i] as number) > (score[end] as number)) end = i;
  const beats: number[] = [];
  for (let i = end; i >= 0; i = back[i] as number) beats.push(i);
  beats.reverse();
  // Beats before the first and after the last attack are the tempo running on in silence.
  const hits = beats.map((b) => peakNear(x, b, 6));
  const typical = Math.sqrt(hits.reduce((a, v) => a + v * v, 0) / Math.max(1, hits.length));
  let first = 0;
  let final = beats.length;
  while (first < final && (hits[first] as number) < 0.3 * typical) first++;
  while (final > first && (hits[final - 1] as number) < 0.3 * typical) final--;
  return beats.slice(first, final);
}

/**
 * A beat's time moved to the steepest rise of the sound's level near it, when there is a clear
 * one (the level after it over 6 dB above before); otherwise as it was.
 */
function place(levels: Float32Array, time: number): number {
  const centre = Math.round(time * LEVEL_RATE);
  const reach = Math.round(PLACE_WITHIN * LEVEL_RATE);
  const AFTER = 5;
  const BEFORE = 8;
  let around = 0;
  for (let k = centre - 4 * reach; k < centre + 4 * reach; k++)
    around = Math.max(around, levels[k] ?? 0);
  const floor = around * 1e-3 + 1e-12;
  let best = Math.log(4);
  let at = -1;
  for (let k = Math.max(0, centre - reach); k <= centre + reach; k++) {
    let after = 0;
    let before = 0;
    for (let j = 0; j < AFTER; j++) after += levels[k + j] ?? 0;
    for (let j = 1; j <= BEFORE; j++) before += levels[k - j] ?? 0;
    const rise =
      Math.log(after / AFTER + floor) -
      Math.log(before / BEFORE + floor) -
      // A small preference for staying where the beat was found.
      0.5 * ((k - centre) / reach) ** 2;
    if (rise > best) {
      best = rise;
      at = k;
    }
  }
  return at < 0 ? time : at / LEVEL_RATE;
}

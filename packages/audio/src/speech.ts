// Speech detection (S8.3, decision 0053): when somebody speaks in a piece of sound. Pure: samples
// in, spans out; the worker (beat-worker.ts) streams a file through it.
//
// Our own implementation of published ideas, with the whole sound at hand rather than live:
// - The level over the noise in speech bands, the noise being what each band falls to in its
//   quiet moments nearby (as Martin's minimum statistics, IEEE TSAP 2001, and the long-term
//   divergence of Ramirez et al., Speech Communication 42, 2004).
// - Two thresholds: a span starts where the sound is clearly over the noise and reaches out on
//   both sides to where it meets it, so quiet first and last sounds belong to it.
// - Voicing: somewhere in a span the sound must repeat at a voice's pitch (the peak of the
//   normalised autocorrelation), which clicks, hiss and knocks do not.
//
// It tells sound with a pitch from noise; it does not tell speech from singing or a solo
// instrument. Its use is a track that holds a voice. About 7 KB a second of sound is kept.

import { fftOf, type Fft } from "./fft";

/** Names the algorithm in the analysis cache: raise it when the same sound may give other spans. */
export const SPEECH_REVISION = "1";

/** Frames a second. */
const FRAME_RATE = 100;
/** Edges of the bands looked at, Hz. */
const BANDS = [120, 220, 330, 460, 620, 810, 1040, 1320, 1660, 2070, 2570, 3180, 3920, 4800, 5900];
const COUNT = BANDS.length - 1;
/** Pitches of voices, Hz. */
const LOWEST_PITCH = 70;
const HIGHEST_PITCH = 400;
/** Voicing works on a copy of the sound at about this rate. */
const LOW_RATE = 8000;
/** Seconds on either side in which a band's quiet moments are looked for, and their share. */
const FLOOR_WITHIN = 4;
const FLOOR_SHARE = 0.1;
/** Seconds between looks. */
const FLOOR_STEP = 0.5;
/** How far under the loud parts nothing counts as speech any more, dB. */
const RANGE = 42;
/** dB over the noise (the mean of the upper half of the bands) where speech starts and ends. */
const START_DB = 6;
const END_DB = 3;
/** Normalised autocorrelation that counts as voiced, and how many frames of it a span needs. */
const VOICED = 0.6;
const VOICED_FRAMES = 5;
/** Pauses shorter than this stay inside a span, s; spans shorter than MIN are dropped. */
const JOIN = 0.2;
const MIN = 0.08;

export interface SpeechSpan {
  /** Seconds from the start of the sound. */
  from: number;
  to: number;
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

/** Takes a mono sound in order and says where somebody speaks in it. */
export class SpeechDetector {
  private readonly size: number;
  private readonly fft: Fft;
  private readonly window: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly edges: number[];
  private readonly levels = new Series();
  private readonly voicing = new Series();
  /** The last sounds in: enough for a spectrum and for the voicing of one frame. */
  private readonly ring: Float32Array;
  private readonly reach: number;
  private given = 0;
  private frame = 0;
  private readonly every: number;
  private readonly lags: readonly [number, number];
  private readonly low: Float64Array;

  constructor(private readonly rate: number) {
    let size = 256;
    while (size < rate * 0.02) size *= 2;
    this.size = size;
    this.fft = fftOf(size);
    this.window = Float64Array.from(
      { length: size },
      (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / size),
    );
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    const bin = (hz: number) => Math.min(size / 2, Math.max(1, Math.round((hz * size) / rate)));
    this.edges = BANDS.map(bin);
    for (let b = 1; b < this.edges.length; b++)
      this.edges[b] = Math.min(
        size / 2 + 1,
        Math.max(this.edges[b] as number, (this.edges[b - 1] as number) + 1),
      );
    this.every = Math.max(1, Math.round(rate / LOW_RATE));
    const low = rate / this.every;
    this.lags = [Math.floor(low / HIGHEST_PITCH), Math.ceil(low / LOWEST_PITCH)];
    // Two and a half periods of the lowest voice and a bit.
    this.low = new Float64Array(Math.round(low * 0.036));
    this.reach = Math.ceil(Math.max(size, this.low.length * this.every) / 2);
    let ring = 1;
    while (ring < 2 * this.reach + rate / FRAME_RATE + 1) ring *= 2;
    this.ring = new Float32Array(ring);
  }

  push(samples: Float32Array, count = samples.length): void {
    const mask = this.ring.length - 1;
    for (let i = 0; i < count; i++) {
      this.ring[this.given & mask] = samples[i] as number;
      this.given++;
      if (this.given > this.centre() + this.reach) this.take();
    }
  }

  private centre(): number {
    return Math.round((this.frame * this.rate) / FRAME_RATE);
  }

  private at(n: number): number {
    return n < 0 || n >= this.given ? 0 : (this.ring[n & (this.ring.length - 1)] as number);
  }

  /** The levels and voicing of the next frame, around its time. */
  private take(): void {
    const centre = this.centre();
    const { size, re, im } = this;
    for (let i = 0; i < size; i++) {
      re[i] = this.at(centre - size / 2 + i) * (this.window[i] as number);
      im[i] = 0;
    }
    this.fft(re, im, false);
    for (let b = 0; b < COUNT; b++) {
      const from = this.edges[b] as number;
      const to = Math.min(size / 2 + 1, this.edges[b + 1] as number);
      let p = 0;
      for (let k = from; k < to; k++) p += (re[k] as number) ** 2 + (im[k] as number) ** 2;
      this.levels.push(10 * Math.log10(p / Math.max(1, to - from) / size + 1e-14));
    }
    this.voicing.push(this.voiced(centre));
    this.frame++;
  }

  /** The highest normalised autocorrelation at a voice's pitch, 0 to 1. */
  private voiced(centre: number): number {
    const { low, every } = this;
    const from = centre - Math.floor((low.length * every) / 2);
    let mean = 0;
    for (let i = 0; i < low.length; i++) {
      let s = 0;
      for (let j = 0; j < every; j++) s += this.at(from + i * every + j);
      low[i] = s;
      mean += s;
    }
    mean /= low.length;
    for (let i = 0; i < low.length; i++) low[i] = (low[i] as number) - mean;
    let best = 0;
    for (let lag = this.lags[0]; lag <= this.lags[1]; lag++) {
      let xy = 0;
      let xx = 1e-9;
      let yy = 1e-9;
      for (let i = lag; i < low.length; i++) {
        const x = low[i] as number;
        const y = low[i - lag] as number;
        xy += x * y;
        xx += x * x;
        yy += y * y;
      }
      best = Math.max(best, xy / Math.sqrt(xx * yy));
    }
    return best;
  }

  finish(): SpeechSpan[] {
    while (this.centre() < this.given) this.take();
    const frames = this.frame;
    if (frames === 0) return [];
    const over = this.overNoise(this.levels.all(), frames);
    const voicing = this.voicing.all();
    const spans: [number, number][] = [];
    for (let i = 0; i < frames; i++) {
      if ((over[i] as number) < START_DB) continue;
      let from = i;
      let to = i + 1;
      const before = spans.at(-1)?.[1] ?? 0;
      while (from > before && (over[from - 1] as number) >= END_DB) from--;
      while (to < frames && (over[to] as number) >= END_DB) to++;
      let voiced = 0;
      for (let k = from; k < to; k++) if ((voicing[k] as number) >= VOICED) voiced++;
      const last = spans.at(-1);
      // What has no pitch belongs to the speech it touches (an s, a t), and to nothing otherwise.
      if (last && from - last[1] < JOIN * FRAME_RATE && (voiced > 0 || from - last[1] < 6))
        last[1] = to;
      else if (voiced >= VOICED_FRAMES && to - from >= MIN * FRAME_RATE) spans.push([from, to]);
      else this.loose.push([from, to]);
      i = to;
    }
    // A pitchless start (an f, an s) just before a span belongs to it.
    for (const span of spans)
      for (const [from, to] of this.loose.toReversed())
        if (to <= span[0] && span[0] - to < 8 && to - from < 25) span[0] = from;
    const end = this.given / this.rate;
    return spans.map(([from, to]) => ({
      from: Math.min(end, from / FRAME_RATE),
      to: Math.min(end, to / FRAME_RATE),
    }));
  }

  private readonly loose: [number, number][] = [];

  /** Per frame, how far the louder half of the bands stands over the noise around it, dB. */
  private overNoise(levels: Float32Array, frames: number): Float32Array {
    // Over three frames: a single one wavers by several dB in plain noise.
    const smooth = new Float32Array(levels.length);
    for (let i = 0; i < frames; i++)
      for (let b = 0; b < COUNT; b++) {
        const a = levels[Math.max(0, i - 1) * COUNT + b] as number;
        const c = levels[Math.min(frames - 1, i + 1) * COUNT + b] as number;
        smooth[i * COUNT + b] = (a + 2 * (levels[i * COUNT + b] as number) + c) / 4;
      }
    // The loud parts of the whole sound, per band: under RANGE below them nothing is speech.
    const step = Math.max(1, Math.floor(frames / 20_000));
    const loud = Array.from({ length: COUNT }, (_, b) => {
      const values: number[] = [];
      for (let i = 0; i < frames; i += step) values.push(smooth[i * COUNT + b] as number);
      values.sort((x, y) => x - y);
      return values[Math.floor(values.length * 0.95)] as number;
    });
    const loudest = Math.max(...loud);
    const hop = FLOOR_STEP * FRAME_RATE;
    const looks = Math.ceil(frames / hop) + 1;
    const floors = new Float32Array(looks * COUNT);
    const values = new Float32Array(2 * FLOOR_WITHIN * FRAME_RATE);
    for (let l = 0; l < looks; l++) {
      const from = Math.max(0, Math.min(l * hop, frames) - FLOOR_WITHIN * FRAME_RATE);
      const to = Math.min(frames, from + values.length);
      for (let b = 0; b < COUNT; b++) {
        for (let i = from; i < to; i++) values[i - from] = smooth[i * COUNT + b] as number;
        const sorted = values.subarray(0, to - from).sort();
        const quiet = sorted[Math.floor((to - from) * FLOOR_SHARE)] as number;
        floors[l * COUNT + b] = Math.max(quiet + 2, loudest - RANGE - 12, -75);
      }
    }
    const out = new Float32Array(frames);
    const bands = new Float64Array(COUNT);
    for (let i = 0; i < frames; i++) {
      const l = i / hop;
      const i0 = Math.floor(l);
      const f = l - i0;
      for (let b = 0; b < COUNT; b++) {
        const floor =
          (floors[i0 * COUNT + b] as number) * (1 - f) +
          (floors[Math.min(looks - 1, i0 + 1) * COUNT + b] as number) * f;
        bands[b] = Math.max(-10, (smooth[i * COUNT + b] as number) - floor);
      }
      bands.sort();
      let sum = 0;
      for (let b = COUNT / 2; b < COUNT; b++) sum += bands[b] as number;
      out[i] = sum / (COUNT / 2);
    }
    return out;
  }
}

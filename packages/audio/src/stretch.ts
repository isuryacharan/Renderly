// Sound at other speeds (S2.5). Pure: no workers, no Web Audio. Both read a source through a
// position function, timeline sample → source sample (fractional), worked out from the clip's
// time map (core timemap.ts), so constant speeds and curves are the same code.
//
// - `Varispeed` plays the source like a tape: faster is higher. Each output sample is the source
//   interpolated at its position (4-point cubic Hermite), so it is a pure function of the
//   timeline sample and does not depend on where playback started.
// - `TimeStretch` keeps the pitch: a phase vocoder with identity phase locking (Laroche and
//   Dolson, "Improved phase vocoder time-scale modification of audio", 1999). Analysis frames are
//   read at the source position of each synthesis frame, so the analysis hop follows the speed,
//   curve or not; synthesis frames sit on a fixed grid from the clip's start. Phases are worked out
//   on the sum of the channels and the same rotation is applied to each, so the stereo image
//   holds. It has history (the phases): output from a start point mid-clip differs slightly from
//   output that ran from the clip's start. Its first frames after a start are warm-up and are
//   thrown away.

/** Fills `out[c][0, length)` with source samples [start, start + length); zeros where none. */
export interface SampleSource {
  read(start: number, out: Float32Array[], length: number): void;
}

/** Timeline sample → source sample (fractional). Increasing. */
export type PositionFn = (k: number) => number;

/** Source samples [lo, hi) a render of output [k, k + n) reads. */
export interface SourceSpan {
  lo: number;
  hi: number;
}

export class Varispeed {
  constructor(
    private readonly position: PositionFn,
    readonly channels: number,
  ) {}

  span(k: number, n: number): SourceSpan {
    return {
      lo: Math.floor(this.position(k)) - 1,
      hi: Math.floor(this.position(k + n - 1)) + 3,
    };
  }

  render(source: SampleSource, k: number, n: number, out: Float32Array[]): void {
    const { lo, hi } = this.span(k, n);
    const length = hi - lo;
    const block = Array.from({ length: this.channels }, () => new Float32Array(length));
    source.read(lo, block, length);
    for (let i = 0; i < n; i++) {
      const p = this.position(k + i) - lo;
      const i0 = Math.floor(p);
      const f = p - i0;
      for (let c = 0; c < this.channels; c++) {
        const x = block[c] as Float32Array;
        const xm1 = x[i0 - 1] ?? 0;
        const x0 = x[i0] ?? 0;
        const x1 = x[i0 + 1] ?? 0;
        const x2 = x[i0 + 2] ?? 0;
        // Catmull-Rom (cubic Hermite) through the four nearest samples.
        const a = (-xm1 + 3 * x0 - 3 * x1 + x2) / 2;
        const b = xm1 - (5 * x0) / 2 + 2 * x1 - x2 / 2;
        const cc = (x1 - xm1) / 2;
        (out[c] as Float32Array)[i] = ((a * f + b) * f + cc) * f + x0;
      }
    }
  }
}

/** Frame size and hop of the phase vocoder: 2048 samples (43 ms at 48 kHz), overlapped 4 times. */
export const FRAME = 2048;
export const HOP = FRAME / 4;
const OVERLAP = FRAME / HOP;
/** Σ hann² over the overlapping frames: what the overlap-add is divided by. */
const OLA_GAIN = 1.5;
const TWO_PI = 2 * Math.PI;

const HANN = (() => {
  const w = new Float32Array(FRAME);
  for (let i = 0; i < FRAME; i++) w[i] = 0.5 - 0.5 * Math.cos((TWO_PI * i) / FRAME);
  return w;
})();

/** In-place radix-2 complex FFT of length FRAME; `inverse` without the 1/N scaling. */
const BITS = Math.log2(FRAME);
const REVERSE = (() => {
  const r = new Uint32Array(FRAME);
  for (let i = 0; i < FRAME; i++) {
    let x = i;
    let y = 0;
    for (let b = 0; b < BITS; b++) {
      y = (y << 1) | (x & 1);
      x >>= 1;
    }
    r[i] = y;
  }
  return r;
})();
const COS = new Float64Array(FRAME / 2);
const SIN = new Float64Array(FRAME / 2);
for (let i = 0; i < FRAME / 2; i++) {
  COS[i] = Math.cos((TWO_PI * i) / FRAME);
  SIN[i] = Math.sin((TWO_PI * i) / FRAME);
}

export function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = FRAME;
  for (let i = 0; i < n; i++) {
    const j = REVERSE[i] as number;
    if (j > i) {
      const tr = re[i] as number;
      re[i] = re[j] as number;
      re[j] = tr;
      const ti = im[i] as number;
      im[i] = im[j] as number;
      im[j] = ti;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = COS[k * step] as number;
        const wi = sign * (SIN[k * step] as number);
        const a = start + k;
        const b = a + half;
        const xr = (re[b] as number) * wr - (im[b] as number) * wi;
        const xi = (re[b] as number) * wi + (im[b] as number) * wr;
        re[b] = (re[a] as number) - xr;
        im[b] = (im[a] as number) - xi;
        re[a] = (re[a] as number) + xr;
        im[a] = (im[a] as number) + xi;
      }
    }
  }
}

const BINS = FRAME / 2 + 1;
const wrap = (x: number) => x - TWO_PI * Math.round(x / TWO_PI);

export class TimeStretch {
  private readonly re: Float64Array[];
  private readonly im: Float64Array[];
  private readonly input: Float32Array[];
  private readonly sumRe = new Float64Array(FRAME);
  private readonly sumIm = new Float64Array(FRAME);
  private readonly magnitude = new Float64Array(BINS);
  private readonly analysisPhase = new Float64Array(BINS);
  private readonly lastAnalysis = new Float64Array(BINS);
  private readonly synthesis = new Float64Array(BINS);
  private readonly peaks = new Int32Array(BINS);
  /** Overlap-add of the frames so far: [first sample of the next hop, + FRAME). */
  private readonly sum: Float32Array[];
  /** Completed samples not yet handed out, from `readyAt`. */
  private readonly ready: Float32Array[];
  private readyAt = 0;
  private readyCount = 0;
  /** The next synthesis frame, and the source position (rounded) of the last one. */
  private next = 0;
  private lastPosition = 0;
  private started = false;
  /** The output sample the next `render` must start at to continue without a restart. */
  private expected = Number.NaN;

  constructor(
    private readonly position: PositionFn,
    readonly channels: number,
    /** Timeline sample of the clip's start: synthesis frames sit at origin + j × HOP. */
    private readonly origin: number,
  ) {
    const planes = (length: number) =>
      Array.from({ length: channels }, () => new Float32Array(length));
    this.re = Array.from({ length: channels }, () => new Float64Array(FRAME));
    this.im = Array.from({ length: channels }, () => new Float64Array(FRAME));
    this.input = planes(FRAME);
    this.sum = planes(FRAME);
    this.ready = planes(HOP);
  }

  /** Centre (output sample) of synthesis frame j. */
  private centre(j: number): number {
    return this.origin + j * HOP;
  }

  /** The frame whose finished hop holds output sample k. */
  private frameFor(k: number): number {
    return Math.floor((k - this.origin + FRAME / 2) / HOP);
  }

  /** Source samples a render of [k, k + n) reads (with the warm-up when it restarts). */
  span(k: number, n: number): SourceSpan {
    const first = k === this.expected ? this.next : this.frameFor(k) - (OVERLAP - 1);
    const last = this.frameFor(k + n - 1);
    return {
      lo: Math.round(this.position(this.centre(first))) - FRAME / 2,
      hi: Math.round(this.position(this.centre(Math.max(first, last)))) + FRAME / 2,
    };
  }

  /** Output [k, k + n). Continues from the last render when k follows it; restarts otherwise. */
  render(source: SampleSource, k: number, n: number, out: Float32Array[]): void {
    if (k !== this.expected) this.restart(k);
    let done = 0;
    while (done < n) {
      if (this.readyCount === 0) this.step(source);
      // Hand out what is ready from `k + done` on.
      const offset = k + done - this.readyAt;
      if (offset >= this.readyCount) {
        this.readyCount = 0;
        continue;
      }
      const take = Math.min(this.readyCount - offset, n - done);
      for (let c = 0; c < this.channels; c++)
        (out[c] as Float32Array).set(
          (this.ready[c] as Float32Array).subarray(offset, offset + take),
          done,
        );
      done += take;
      if (offset + take >= this.readyCount) this.readyCount = 0;
    }
    this.expected = k + n;
  }

  private restart(k: number): void {
    this.next = this.frameFor(k) - (OVERLAP - 1);
    this.started = false;
    this.readyCount = 0;
    for (const plane of this.sum) plane.fill(0);
  }

  /** Adds synthesis frame `next` and makes its first hop ready. */
  private step(source: SampleSource): void {
    const j = this.next++;
    const position = Math.round(this.position(this.centre(j)));
    source.read(position - FRAME / 2, this.input, FRAME);
    const hop = position - this.lastPosition;
    this.lastPosition = position;

    // Spectra of each channel and of their sum.
    this.sumRe.fill(0);
    this.sumIm.fill(0);
    for (let c = 0; c < this.channels; c++) {
      const re = this.re[c] as Float64Array;
      const im = this.im[c] as Float64Array;
      const x = this.input[c] as Float32Array;
      for (let i = 0; i < FRAME; i++) {
        re[i] = (x[i] as number) * (HANN[i] as number);
        im[i] = 0;
      }
      fft(re, im, false);
      for (let b = 0; b < BINS; b++) {
        this.sumRe[b] = (this.sumRe[b] as number) + (re[b] as number);
        this.sumIm[b] = (this.sumIm[b] as number) + (im[b] as number);
      }
    }
    for (let b = 0; b < BINS; b++) {
      const r = this.sumRe[b] as number;
      const i = this.sumIm[b] as number;
      this.magnitude[b] = Math.hypot(r, i);
      this.analysisPhase[b] = Math.atan2(i, r);
    }

    // Synthesis phases: the first frame keeps its own; later ones advance each peak by its true
    // frequency over the synthesis hop, and lock the bins around a peak to it.
    if (!this.started || hop <= 0) {
      this.synthesis.set(this.analysisPhase);
      this.started = true;
    } else {
      let count = 0;
      for (let b = 0; b < BINS; b++) {
        const m = this.magnitude[b] as number;
        if (
          m > 0 &&
          m >= (this.magnitude[b - 1] ?? 0) &&
          m > (this.magnitude[b + 1] ?? 0) &&
          m >= (this.magnitude[b - 2] ?? 0) &&
          m > (this.magnitude[b + 2] ?? 0)
        )
          this.peaks[count++] = b;
      }
      const advance = new Float64Array(count);
      for (let p = 0; p < count; p++) {
        const b = this.peaks[p] as number;
        const omega = (TWO_PI * b) / FRAME;
        const deviation = wrap(
          (this.analysisPhase[b] as number) - (this.lastAnalysis[b] as number) - omega * hop,
        );
        advance[p] = (this.synthesis[b] as number) + (omega + deviation / hop) * HOP;
      }
      // Each bin follows its nearest peak (the region of influence ends half way between peaks).
      let p = 0;
      for (let b = 0; b < BINS; b++) {
        if (count === 0) {
          this.synthesis[b] = (this.synthesis[b] as number) + ((TWO_PI * b) / FRAME) * HOP;
          continue;
        }
        while (p + 1 < count && b - (this.peaks[p] as number) > (this.peaks[p + 1] as number) - b)
          p++;
        const peak = this.peaks[p] as number;
        this.synthesis[b] =
          (advance[p] as number) +
          (this.analysisPhase[b] as number) -
          (this.analysisPhase[peak] as number);
      }
    }
    this.lastAnalysis.set(this.analysisPhase);

    // Rotate each channel by the same angle, back to time, window, overlap-add.
    for (let c = 0; c < this.channels; c++) {
      const re = this.re[c] as Float64Array;
      const im = this.im[c] as Float64Array;
      for (let b = 0; b < BINS; b++) {
        const angle = wrap((this.synthesis[b] as number) - (this.analysisPhase[b] as number));
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const r = re[b] as number;
        const i = im[b] as number;
        re[b] = r * cos - i * sin;
        im[b] = r * sin + i * cos;
      }
      for (let b = 1; b < FRAME / 2; b++) {
        re[FRAME - b] = re[b] as number;
        im[FRAME - b] = -(im[b] as number);
      }
      im[0] = 0;
      im[FRAME / 2] = 0;
      fft(re, im, true);
      const sum = this.sum[c] as Float32Array;
      const scale = 1 / (FRAME * OLA_GAIN);
      for (let i = 0; i < FRAME; i++)
        sum[i] = (sum[i] as number) + (re[i] as number) * (HANN[i] as number) * scale;
      // The first hop is finished: no later frame reaches it.
      (this.ready[c] as Float32Array).set(sum.subarray(0, HOP));
      sum.copyWithin(0, HOP);
      sum.fill(0, FRAME - HOP);
    }
    this.readyAt = this.centre(j) - FRAME / 2;
    this.readyCount = HOP;
  }
}

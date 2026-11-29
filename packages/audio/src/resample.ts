// Sample-rate conversion to the output rate (48 kHz). Pure: no workers, no Web Audio.
//
// A band-limited interpolator (J. O. Smith, "Digital Audio Resampling", CCRMA): each output
// sample m sits at source position p = m × source / output, and is the sum of the source samples
// around p weighted by a windowed sinc centred on p. The window is Kaiser's (J. F. Kaiser, "Nonrecursive
// digital filter design using the I0-sinh window function", 1974), sized by his formulas for a
// stopband of STOPBAND_DB. The low-pass cuts at the lower of the two Nyquist rates, so it removes
// images when converting up and aliases when converting down. Its passband runs to 90% of that
// Nyquist rate (19.8 kHz for 44.1 kHz sources) and the stopband starts at it.
//
// Positions are worked out in integers, so every output sample is a pure function of its index
// and the source: any chunking, and any start point, gives the same samples bit for bit. The
// kernel is symmetric about p, so it adds no delay: output sample m is the source at time
// m / output exactly.
//
// The kernel is tabulated per phase: when the two rates share a large divisor there are only a
// few distinct phases (44.1 kHz → 48 kHz: 160) and each has its own exact row; otherwise
// (rates such as 44,056 Hz) a table of INTERPOLATED_PHASES rows is read with linear interpolation
// between neighbouring rows, still as a pure function of the index.

import type { SampleSource, SourceSpan } from "./stretch";

/** Attenuation of images and aliases, in dB. */
export const STOPBAND_DB = 100;
/** Passband edge and stopband start, as fractions of the lower Nyquist rate. */
const PASS = 0.9;
const STOP = 1;
/** Largest table kept with one exact row per phase (rows × taps). */
const EXACT_TABLE_LIMIT = 1 << 20;
const INTERPOLATED_PHASES = 1024;

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** Zeroth-order modified Bessel function of the first kind, by its power series. */
function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 200; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < sum * 1e-17) break;
  }
  return sum;
}

export class Resampler {
  /** Source samples weighted on each side of the position. */
  readonly half: number;
  readonly taps: number;
  /** Rows of `taps` weights; row r is the kernel for fractional position r / rows. */
  private readonly table: Float32Array;
  private readonly rows: number;
  private readonly exact: boolean;
  /** source / output = a / b in lowest terms; with an exact table, phases are (m·a mod b). */
  private readonly a: number;
  private readonly b: number;
  private block: Float32Array[] = [];

  constructor(
    readonly sourceRate: number,
    readonly outputRate: number,
    readonly channels: number,
  ) {
    if (
      !(sourceRate > 0 && outputRate > 0) ||
      !Number.isInteger(sourceRate) ||
      !Number.isInteger(outputRate)
    )
      throw new Error(`Cannot resample ${sourceRate} Hz to ${outputRate} Hz`);
    const g = gcd(sourceRate, outputRate);
    this.a = sourceRate / g;
    this.b = outputRate / g;
    // The low-pass, in cycles per source sample.
    const nyquist = Math.min(sourceRate, outputRate) / 2;
    const pass = (PASS * nyquist) / sourceRate;
    const stop = (STOP * nyquist) / sourceRate;
    const cutoff = (pass + stop) / 2;
    const beta = 0.1102 * (STOPBAND_DB - 8.7);
    const length = (STOPBAND_DB - 8) / (2.285 * 2 * Math.PI * (stop - pass));
    this.half = Math.ceil(length / 2) + 1;
    this.taps = 2 * this.half;
    this.exact = this.b * this.taps <= EXACT_TABLE_LIMIT;
    this.rows = this.exact ? this.b : INTERPOLATED_PHASES;
    const rows = this.exact ? this.rows : this.rows + 1;
    this.table = new Float32Array(rows * this.taps);
    const i0beta = besselI0(beta);
    const row = new Float64Array(this.taps);
    for (let r = 0; r < rows; r++) {
      const frac = r / this.rows;
      let sum = 0;
      for (let i = 0; i < this.taps; i++) {
        // Tap i weights source sample floor(p) - half + 1 + i, at distance t from p.
        const t = frac + this.half - 1 - i;
        const x = t / this.half;
        const window = Math.abs(x) >= 1 ? 0 : besselI0(beta * Math.sqrt(1 - x * x)) / i0beta;
        const arg = 2 * cutoff * t;
        const sinc = arg === 0 ? 1 : Math.sin(Math.PI * arg) / (Math.PI * arg);
        row[i] = 2 * cutoff * sinc * window;
        sum += row[i] as number;
      }
      // Each row passes DC at exactly 1, so there is no ripple at the phase rate.
      for (let i = 0; i < this.taps; i++) this.table[r * this.taps + i] = (row[i] as number) / sum;
    }
  }

  /** floor(m · a / b) and the remainder, exactly. */
  private locate(m: number): [number, number] {
    const num = m * this.a;
    let whole = Math.floor(num / this.b);
    let rest = num - whole * this.b;
    if (rest < 0) {
      whole--;
      rest += this.b;
    } else if (rest >= this.b) {
      whole++;
      rest -= this.b;
    }
    return [whole, rest];
  }

  /** Source samples [lo, hi) a render of output [m, m + n) reads. */
  span(m: number, n: number): SourceSpan {
    return {
      lo: this.locate(m)[0] - this.half + 1,
      hi: this.locate(m + Math.max(1, n) - 1)[0] + this.half + 1,
    };
  }

  /** Output samples [m, m + n) into `out[c][0, n)`. */
  render(source: SampleSource, m: number, n: number, out: Float32Array[]): void {
    if (n <= 0) return;
    const { lo, hi } = this.span(m, n);
    const length = hi - lo;
    if ((this.block[0]?.length ?? 0) < length)
      this.block = Array.from({ length: this.channels }, () => new Float32Array(length));
    source.read(lo, this.block, length);
    const taps = this.taps;
    const table = this.table;
    for (let k = 0; k < n; k++) {
      const [whole, rest] = this.locate(m + k);
      const base = whole - this.half + 1 - lo;
      let row0: number;
      let row1 = 0;
      let w = 0;
      if (this.exact) row0 = rest * taps;
      else {
        const at = (rest / this.b) * this.rows;
        const r = Math.floor(at);
        w = at - r;
        row0 = r * taps;
        row1 = row0 + taps;
      }
      for (let c = 0; c < this.channels; c++) {
        const x = this.block[c] as Float32Array;
        let acc = 0;
        if (this.exact)
          for (let i = 0; i < taps; i++)
            acc += (x[base + i] as number) * (table[row0 + i] as number);
        else
          for (let i = 0; i < taps; i++) {
            const h0 = table[row0 + i] as number;
            const h1 = table[row1 + i] as number;
            acc += (x[base + i] as number) * (h0 + (h1 - h0) * w);
          }
        (out[c] as Float32Array)[k] = acc;
      }
    }
  }
}

/** A source at the output rate read through a resampler from one at its own rate. */
export class ResampledSource implements SampleSource {
  private part: Float32Array[] = [];

  constructor(
    private readonly native: SampleSource,
    private readonly resampler: Resampler,
    /** Output samples outside [lo, hi) are silence (the clip's source span). */
    private readonly lo = -Infinity,
    private readonly hi = Infinity,
  ) {}

  /** Native samples needed for output [from, to), or null when none are in the span. */
  nativeSpan(from: number, to: number): SourceSpan | null {
    const start = Math.max(this.lo, from);
    const end = Math.min(this.hi, to);
    return end > start ? this.resampler.span(start, end - start) : null;
  }

  read(start: number, out: Float32Array[], length: number): void {
    for (const plane of out) plane.fill(0, 0, length);
    const from = Math.max(this.lo, start);
    const to = Math.min(this.hi, start + length);
    if (to <= from) return;
    const n = to - from;
    if ((this.part[0]?.length ?? 0) < n)
      this.part = Array.from({ length: out.length }, () => new Float32Array(n));
    this.resampler.render(this.native, from, n, this.part);
    for (let c = 0; c < out.length; c++)
      (out[c] as Float32Array).set((this.part[c] as Float32Array).subarray(0, n), from - start);
  }
}

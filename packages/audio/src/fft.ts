// An in-place radix-2 complex FFT of any power-of-two size (the stretcher has its own, of its one
// size). Tables are made once per size.

export type Fft = (re: Float64Array, im: Float64Array, inverse: boolean) => void;

const made = new Map<number, Fft>();

/** The FFT of length `n` (a power of two); the inverse leaves out the 1/n. */
export function fftOf(n: number): Fft {
  const found = made.get(n);
  if (found) return found;
  const bits = Math.log2(n);
  if (!Number.isInteger(bits)) throw new RangeError("An FFT's size is a power of two");
  const reverse = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let y = 0;
    for (let b = 0; b < bits; b++) if (i & (1 << b)) y |= 1 << (bits - 1 - b);
    reverse[i] = y;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  const fft: Fft = (re, im, inverse) => {
    for (let i = 0; i < n; i++) {
      const j = reverse[i] as number;
      if (j <= i) continue;
      const r = re[i] as number;
      re[i] = re[j] as number;
      re[j] = r;
      const m = im[i] as number;
      im[i] = im[j] as number;
      im[j] = m;
    }
    const sign = inverse ? 1 : -1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size)
        for (let k = 0; k < half; k++) {
          const wr = cos[k * step] as number;
          const wi = sign * (sin[k * step] as number);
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
  };
  made.set(n, fft);
  return fft;
}

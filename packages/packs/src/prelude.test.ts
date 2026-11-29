import { describe, expect, it } from "vitest";
import {
  BLUR5_TAPS,
  BLUR9_TAPS,
  fbm2,
  hash32,
  hashWords,
  hslToRgb,
  linearToSrgb,
  noise2,
  noise3,
  PRELUDE,
  PRELUDE_NAMES,
  random01,
  randomAt,
  rgbToHsl,
  rgbToYcbcr,
  srgbToLinear,
  unit,
  ycbcrToRgb,
  type Rgb,
} from "./index";

/** lowbias32 written out step by step with BigInt, as an independent reference. */
function referenceHash(x: number): number {
  const m = (a: bigint) => a & 0xffffffffn;
  let v = BigInt(x >>> 0);
  v = m(v ^ (v >> 16n));
  v = m(v * 0x7feb352dn);
  v = m(v ^ (v >> 15n));
  v = m(v * 0x846ca68bn);
  v = m(v ^ (v >> 16n));
  return Number(v);
}

describe("seeded random", () => {
  it("rl_hash matches a BigInt reference of lowbias32", () => {
    for (const x of [0, 1, 2, 3, 255, 65535, 0x7fffffff, 0x80000000, 0xffffffff, 123456789])
      expect(hash32(x)).toBe(referenceHash(x));
    for (let i = 0; i < 2000; i++) {
      const x = (i * 2654435761) >>> 0;
      expect(hash32(x)).toBe(referenceHash(x));
    }
  });

  it("folds vectors right to left, and wraps negative words as GLSL's uint() does", () => {
    expect(hashWords(5)).toBe(hash32(5));
    expect(hashWords(1, 2)).toBe(hash32(1 ^ hash32(2)));
    expect(hashWords(1, 2, 3)).toBe(hash32((1 ^ hash32((2 ^ hash32(3)) >>> 0)) >>> 0));
    expect(hashWords(-1, 0)).toBe(hashWords(0xffffffff, 0));
  });

  it("gives exact values in [0, 1) that repeat on every call", () => {
    expect(unit(0)).toBe(0);
    expect(unit(0xffffffff)).toBe(16777215 / 16777216);
    // Pinned values: changing the hash changes every pack's look, which is a new format version.
    expect(random01(0, 0)).toBe(unit(hashWords(0, 0)));
    expect(hash32(0)).toBe(0);
    expect(hash32(1)).toBe(referenceHash(1));
    const a = Array.from({ length: 100 }, (_, n) => random01(42, n));
    const b = Array.from({ length: 100 }, (_, n) => random01(42, n));
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(100);
    for (const v of a) expect(v >= 0 && v < 1).toBe(true);
  });

  it("is roughly uniform and differs by seed, frame, pixel and stream", () => {
    const counts = new Array<number>(10).fill(0);
    for (let y = 0; y < 100; y++)
      for (let x = 0; x < 100; x++) counts[Math.floor(randomAt(x, y, 7, 99) * 10)]!++;
    for (const n of counts) expect(Math.abs(n - 1000)).toBeLessThan(150);
    const base = randomAt(10, 20, 3, 5);
    expect(randomAt(10, 20, 3, 5)).toBe(base);
    expect(randomAt(11, 20, 3, 5)).not.toBe(base);
    expect(randomAt(10, 20, 4, 5)).not.toBe(base);
    expect(randomAt(10, 20, 3, 6)).not.toBe(base);
    expect(randomAt(10, 20, 3, 5, 0)).not.toBe(base);
    expect(randomAt(10, 20, 3, 5, 1)).not.toBe(randomAt(10, 20, 3, 5, 0));
  });
});

describe("value noise", () => {
  it("stays in [0, 1), equals the lattice at whole coordinates and is continuous", () => {
    for (let i = 0; i < 500; i++) {
      const x = i * 0.137 - 20;
      const y = i * 0.071 + 3;
      const v = noise2(x, y, 9);
      expect(v >= 0 && v < 1).toBe(true);
      expect(Math.abs(noise2(x + 1e-6, y, 9) - v)).toBeLessThan(1e-4);
      const w = noise3(x, y, i * 0.01, 9);
      expect(w >= 0 && w < 1).toBe(true);
    }
    expect(noise2(3, -4, 1)).toBe(unit(hashWords(3, -4, 1)));
    expect(noise3(3, -4, 2, 1)).toBe(unit(hashWords(3, -4, 2, 1)));
    expect(noise2(3.5, 1.25, 1)).not.toBe(noise2(3.5, 1.25, 2));
  });

  it("fbm sums octaves and stays in [0, 1)", () => {
    expect(fbm2(0.3, 0.7, 1, 4)).toBe(noise2(0.3, 0.7, 4));
    for (let i = 0; i < 200; i++) {
      const v = fbm2(i * 0.31, i * 0.17, 5, 4);
      expect(v >= 0 && v < 1).toBe(true);
    }
    expect(fbm2(1.1, 2.2, 20, 4)).toBe(fbm2(1.1, 2.2, 8, 4));
  });
});

describe("blur taps", () => {
  /** Applies linear-filtered taps to a 1D signal, as texture() with linear filtering would. */
  function linearTaps(
    signal: number[],
    at: number,
    taps: readonly { offset: number; weight: number }[],
  ): number {
    const sample = (x: number) => {
      const i = Math.floor(x);
      const f = x - i;
      return signal[i]! * (1 - f) + signal[i + 1]! * f;
    };
    let sum = 0;
    for (const { offset, weight } of taps) {
      sum += sample(at + offset) * weight;
      if (offset !== 0) sum += sample(at - offset) * weight;
    }
    return sum;
  }
  function binomial(signal: number[], at: number, row: number[]): number {
    const total = row.reduce((a, b) => a + b, 0);
    const half = (row.length - 1) / 2;
    return row.reduce((s, w, k) => s + signal[at + k - half]! * w, 0) / total;
  }

  it("rl_blur5 and rl_blur9 equal the binomial kernels they stand for", () => {
    const signal = Array.from({ length: 40 }, (_, i) => Math.sin(i * 1.7) + (i % 3));
    for (let at = 6; at < 34; at++) {
      expect(linearTaps(signal, at, BLUR5_TAPS)).toBeCloseTo(
        binomial(signal, at, [1, 4, 6, 4, 1]),
        6,
      );
      expect(linearTaps(signal, at, BLUR9_TAPS)).toBeCloseTo(
        binomial(signal, at, [1, 8, 28, 56, 70, 56, 28, 8, 1]),
        6,
      );
    }
  });

  it("the prelude uses the same taps", () => {
    for (const { offset, weight } of [...BLUR5_TAPS, ...BLUR9_TAPS]) {
      expect(PRELUDE).toContain(String(weight));
      if (offset !== 0) expect(PRELUDE).toContain(`dir * ${offset}`);
    }
  });
});

describe("colour conversion", () => {
  const colours: Rgb[] = [];
  for (let i = 0; i < 300; i++)
    colours.push([((i * 37) % 101) / 100, ((i * 53) % 97) / 96, ((i * 11) % 89) / 88]);
  colours.push([0, 0, 0], [1, 1, 1], [1, 0, 0], [0.5, 0.5, 0.5]);

  it("sRGB and linear round-trip and match the standard's points", () => {
    for (let i = 0; i <= 100; i++)
      expect(linearToSrgb(srgbToLinear(i / 100))).toBeCloseTo(i / 100, 12);
    expect(srgbToLinear(0.5)).toBeCloseTo(0.214041, 6);
    expect(srgbToLinear(0.04045)).toBeCloseTo(0.04045 / 12.92, 12);
  });

  it("HSL round-trips and gives known hues", () => {
    for (const c of colours) {
      const back = hslToRgb(rgbToHsl(c));
      for (let k = 0; k < 3; k++) expect(back[k]).toBeCloseTo(c[k]!, 10);
    }
    expect(rgbToHsl([1, 0, 0])).toEqual([0, 1, 0.5]);
    expect(rgbToHsl([0, 1, 0])[0]).toBeCloseTo(1 / 3, 12);
    expect(rgbToHsl([0, 0, 1])[0]).toBeCloseTo(2 / 3, 12);
    expect(rgbToHsl([0.3, 0.3, 0.3])).toEqual([0, 0, 0.3]);
  });

  it("Y'CbCr (Rec. 709, full range) round-trips; greys have no chroma", () => {
    for (const c of colours) {
      const back = ycbcrToRgb(rgbToYcbcr(c));
      for (let k = 0; k < 3; k++) expect(back[k]).toBeCloseTo(c[k]!, 10);
    }
    const [y, cb, cr] = rgbToYcbcr([0.4, 0.4, 0.4]);
    expect(y).toBeCloseTo(0.4, 12);
    expect(cb).toBeCloseTo(0, 12);
    expect(cr).toBeCloseTo(0, 12);
    expect(rgbToYcbcr([0, 0, 1])[1]).toBeCloseTo(0.5, 4);
    expect(rgbToYcbcr([1, 0, 0])[2]).toBeCloseTo(0.5, 4);
  });
});

describe("prelude source", () => {
  it("names everything rl_ and lists its names", () => {
    expect(PRELUDE_NAMES).toEqual(
      expect.arrayContaining([
        "rl_hash",
        "rl_random",
        "rl_noise",
        "rl_fbm",
        "rl_blur9",
        "rl_srgbToLinear",
        "rl_rgbToHsl",
        "rl_rgbToYcbcr",
        "rl_PI",
      ]),
    );
    const defined = [...PRELUDE.matchAll(/^(?:const\s+)?(?:float|uint|vec[34])\s+(\w+)/gm)].map(
      (m) => m[1],
    );
    for (const name of defined) expect(name!.startsWith("rl_")).toBe(true);
    expect(PRELUDE).not.toMatch(/\buniform\b|#version|gl_FragColor|texture2D/);
  });
});

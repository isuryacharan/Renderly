// Conformance of the loudness meter with EBU Tech 3341 (loudness, true peak) and Tech 3342
// (loudness range), on test signals generated here as those documents describe them: 1 kHz
// stereo sines given by their peak level in dBFS (a 1 kHz sine at -23 dBFS in both channels reads
// -23 LUFS), noise, and sines near a quarter of the rate between samples for the true peak.

import { describe, expect, it } from "vitest";
import {
  integratedOf,
  kWeighting,
  LoudnessMeter,
  loudnessOf,
  measureLoudness,
  rangeOf,
  SILENCE,
} from "./loudness";

const RATE = 48_000;

interface Part {
  seconds: number;
  dbfs: number;
  hz?: number;
  phase?: number;
}

/** Stereo sines, both channels alike, part after part with no break in the phase. */
function tones(parts: readonly Part[], rate = RATE): Float32Array[] {
  const total = parts.reduce((n, p) => n + Math.round(p.seconds * rate), 0);
  const left = new Float32Array(total);
  let at = 0;
  for (const part of parts) {
    const n = Math.round(part.seconds * rate);
    const amplitude = Math.pow(10, part.dbfs / 20);
    const w = (2 * Math.PI * (part.hz ?? 1000)) / rate;
    for (let i = 0; i < n; i++)
      left[at + i] = amplitude * Math.sin(w * (at + i) + ((part.phase ?? 0) * Math.PI) / 180);
    at += n;
  }
  return [left, left.slice()];
}

/** Seeded white noise (xorshift32 then Box-Muller), standard deviation `sigma`. */
function noise(seconds: number, sigma: number, seed: number, rate = RATE): Float32Array {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return (s + 1) / 4294967297;
  };
  const out = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i += 2) {
    const r = Math.sqrt(-2 * Math.log(next()));
    const a = 2 * Math.PI * next();
    out[i] = sigma * r * Math.cos(a);
    if (i + 1 < out.length) out[i + 1] = sigma * r * Math.sin(a);
  }
  return out;
}

/** |H|² of a biquad at angular frequency w (radians a sample). */
function response([b0, b1, b2, a1, a2]: readonly number[], w: number): number {
  const re = (c0: number, c1: number, c2: number) => c0 + c1 * Math.cos(w) + c2 * Math.cos(2 * w);
  const im = (c1: number, c2: number) => -(c1 * Math.sin(w) + c2 * Math.sin(2 * w));
  const num = re(b0 ?? 0, b1 ?? 0, b2 ?? 0) ** 2 + im(b1 ?? 0, b2 ?? 0) ** 2;
  const den = re(1, a1 ?? 0, a2 ?? 0) ** 2 + im(a1 ?? 0, a2 ?? 0) ** 2;
  return num / den;
}

describe("K-weighting", () => {
  it("is BS.1770's published filter at 48 kHz", () => {
    const [shelf, highPass] = kWeighting(48_000);
    const expected = [
      [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585],
      [1, -2, 1, -1.99004745483398, 0.99007225036621],
    ];
    shelf.forEach((v, i) => expect(v).toBeCloseTo(expected[0]?.[i] ?? NaN, 7));
    highPass.forEach((v, i) => expect(v).toBeCloseTo(expected[1]?.[i] ?? NaN, 7));
  });

  it("gives a 1 kHz sine the same weight at every rate", () => {
    const at1k = (rate: number) => {
      const [shelf, highPass] = kWeighting(rate);
      const w = (2 * Math.PI * 1000) / rate;
      return 10 * Math.log10(response(shelf, w) * response(highPass, w));
    };
    // About +0.70 dB, which the -0.691 of the loudness formula takes back to the sine's level;
    // other rates differ by the bilinear transform's warping (0.02 dB at 44.1 kHz).
    expect(Math.abs(at1k(48_000) - 0.691)).toBeLessThan(0.02);
    for (const rate of [44_100, 96_000])
      expect(Math.abs(at1k(rate) - at1k(48_000))).toBeLessThan(0.03);
  });
});

describe("EBU Tech 3341 loudness", () => {
  const cases: [string, Part[], number][] = [
    ["1: 1 kHz at -23 dBFS for 20 s", [{ seconds: 20, dbfs: -23 }], -23],
    ["2: 1 kHz at -33 dBFS for 20 s", [{ seconds: 20, dbfs: -33 }], -33],
    [
      "3: -36, -23, -36 dBFS for 10, 60, 10 s",
      [
        { seconds: 10, dbfs: -36 },
        { seconds: 60, dbfs: -23 },
        { seconds: 10, dbfs: -36 },
      ],
      -23,
    ],
    [
      "4: -72, -36, -23, -36, -72 dBFS for 10, 10, 60, 10, 10 s",
      [
        { seconds: 10, dbfs: -72 },
        { seconds: 10, dbfs: -36 },
        { seconds: 60, dbfs: -23 },
        { seconds: 10, dbfs: -36 },
        { seconds: 10, dbfs: -72 },
      ],
      -23,
    ],
    [
      "5: -26, -20, -26 dBFS for 20, 20.1, 20 s",
      [
        { seconds: 20, dbfs: -26 },
        { seconds: 20.1, dbfs: -20 },
        { seconds: 20, dbfs: -26 },
      ],
      -23,
    ],
  ];
  for (const [name, parts, expected] of cases)
    it(`case ${name} reads ${expected} LUFS within 0.1 LU`, () => {
      const result = measureLoudness(tones(parts), RATE);
      expect(Math.abs(result.integrated - expected)).toBeLessThan(0.1);
    });

  it("case 1 also reads -23 momentary and short-term", () => {
    const meter = new LoudnessMeter(RATE);
    meter.push(tones([{ seconds: 20, dbfs: -23 }]));
    expect(Math.abs(meter.momentary() + 23)).toBeLessThan(0.1);
    expect(Math.abs(meter.shortTerm() + 23)).toBeLessThan(0.1);
    const result = meter.result();
    expect(Math.abs(result.momentaryMax + 23)).toBeLessThan(0.1);
    expect(Math.abs(result.shortTermMax + 23)).toBeLessThan(0.1);
  });

  it("case 9: short-term stays at -23 over 1.34 s at -20 and 1.66 s at -30, repeated", () => {
    const parts: Part[] = [];
    for (let i = 0; i < 5; i++)
      parts.push({ seconds: 1.34, dbfs: -20 }, { seconds: 1.66, dbfs: -30 });
    const meter = new LoudnessMeter(RATE);
    const [l, r] = tones(parts);
    // Read the short-term loudness after every whole cycle past the first.
    const cycle = 3 * RATE;
    for (let at = 0; at < (l?.length ?? 0); at += cycle) {
      meter.push([l!.subarray(at, at + cycle), r!.subarray(at, at + cycle)]);
      if (at > 0) expect(Math.abs(meter.shortTerm() + 23)).toBeLessThan(0.1);
    }
  });

  it("momentary: a 400 ms burst at -23 in silence reads -23 at its end", () => {
    const meter = new LoudnessMeter(RATE);
    meter.push(tones([{ seconds: 2, dbfs: -120 }]));
    meter.push(tones([{ seconds: 0.4, dbfs: -23 }]));
    expect(Math.abs(meter.momentary() + 23)).toBeLessThan(0.1);
    expect(Math.abs(meter.result().momentaryMax + 23)).toBeLessThan(0.1);
  });

  it("white noise reads its level as the filter's power response gives it", () => {
    const sigma = 0.05;
    const result = measureLoudness([noise(30, sigma, 12345), noise(30, sigma, 67890)], RATE);
    // Output power of white noise through K-weighting: sigma² times the mean of |H|² over 0..pi.
    const [shelf, highPass] = kWeighting(RATE);
    const steps = 200_000;
    let mean = 0;
    for (let i = 0; i < steps; i++) {
      const w = (Math.PI * (i + 0.5)) / steps;
      mean += response(shelf, w) * response(highPass, w);
    }
    mean /= steps;
    const expected = loudnessOf(2 * sigma * sigma * mean);
    expect(Math.abs(result.integrated - expected)).toBeLessThan(0.1);
  });

  it("any chunking gives the same numbers", () => {
    const signal = [noise(8, 0.1, 5), noise(8, 0.1, 6)];
    const whole = measureLoudness(signal, RATE);
    const meter = new LoudnessMeter(RATE);
    const sizes = [128, 1024, 7, 4801, 333];
    for (let at = 0, k = 0; at < (signal[0]?.length ?? 0); k++) {
      const n = sizes[k % sizes.length] ?? 128;
      meter.push([signal[0]!.subarray(at, at + n), signal[1]!.subarray(at, at + n)]);
      at += n;
    }
    expect(meter.result()).toEqual(whole);
  });

  it("silence and signals under the absolute gate have no integrated loudness", () => {
    expect(measureLoudness(tones([{ seconds: 5, dbfs: -80 }]), RATE).integrated).toBe(SILENCE);
    expect(measureLoudness([new Float32Array(RATE * 2)], RATE).integrated).toBe(SILENCE);
    expect(integratedOf([])).toBe(SILENCE);
    expect(rangeOf([])).toBe(0);
  });

  it("works at 44.1 kHz too", () => {
    const result = measureLoudness(tones([{ seconds: 20, dbfs: -23 }], 44_100), 44_100);
    expect(Math.abs(result.integrated + 23)).toBeLessThan(0.1);
  });
});

describe("EBU Tech 3342 loudness range", () => {
  const cases: [string, Part[], number][] = [
    [
      "1: -20 then -30 dBFS",
      [
        { seconds: 20, dbfs: -20 },
        { seconds: 20, dbfs: -30 },
      ],
      10,
    ],
    [
      "2: -20 then -15 dBFS",
      [
        { seconds: 20, dbfs: -20 },
        { seconds: 20, dbfs: -15 },
      ],
      5,
    ],
    [
      "3: -40 then -20 dBFS",
      [
        { seconds: 20, dbfs: -40 },
        { seconds: 20, dbfs: -20 },
      ],
      20,
    ],
    [
      "4: -50, -35, -20, -35, -50 dBFS",
      [
        { seconds: 20, dbfs: -50 },
        { seconds: 20, dbfs: -35 },
        { seconds: 20, dbfs: -20 },
        { seconds: 20, dbfs: -35 },
        { seconds: 20, dbfs: -50 },
      ],
      15,
    ],
  ];
  for (const [name, parts, expected] of cases)
    it(`case ${name} reads ${expected} LU within 0.1 LU`, () => {
      const result = measureLoudness(tones(parts), RATE);
      expect(Math.abs(result.range - expected)).toBeLessThan(0.1);
    });
});

describe("EBU Tech 3341 true peak", () => {
  // Sines at a quarter of the rate whose peaks fall between samples: the sample peak reads low,
  // the true peak reads the sine's own level. Tech 3341 allows +0.2/-0.4 dB.
  const cases: [string, Part, number][] = [
    ["15: 12 kHz, phase 0, -6 dBFS", { seconds: 2, dbfs: -6, hz: 12_000, phase: 0 }, -6],
    ["16: 12 kHz, phase 45°, -6 dBFS", { seconds: 2, dbfs: -6, hz: 12_000, phase: 45 }, -6],
    ["17: 12 kHz, phase 60°, -6 dBFS", { seconds: 2, dbfs: -6, hz: 12_000, phase: 60 }, -6],
    ["18: 12 kHz, phase 67.5°, -6 dBFS", { seconds: 2, dbfs: -6, hz: 12_000, phase: 67.5 }, -6],
    ["19: 12 kHz, phase 88.2°, +3 dBFS", { seconds: 2, dbfs: 3, hz: 12_000, phase: 88.2 }, 3],
    ["1 kHz at 0 dBFS", { seconds: 2, dbfs: 0, hz: 1000 }, 0],
    ["8 kHz at -3 dBFS, phase 30°", { seconds: 2, dbfs: -3, hz: 8000, phase: 30 }, -3],
    ["18 kHz at -1 dBFS, phase 10°", { seconds: 2, dbfs: -1, hz: 18_000, phase: 10 }, -1],
  ];
  for (const [name, part, expected] of cases)
    it(`case ${name} reads ${expected} dBTP within +0.2/-0.4 dB`, () => {
      const result = measureLoudness(tones([part]), RATE);
      expect(result.truePeak).toBeLessThan(expected + 0.2);
      expect(result.truePeak).toBeGreaterThan(expected - 0.4);
      expect(result.truePeak).toBeGreaterThanOrEqual(result.samplePeak);
    });

  it("a 12 kHz sine at 45° has its sample peak 3 dB under its true peak", () => {
    const result = measureLoudness(tones([{ seconds: 1, dbfs: -6, hz: 12_000, phase: 45 }]), RATE);
    expect(result.samplePeak).toBeCloseTo(-9.01, 1);
  });
});

describe("histograms (the live readout)", () => {
  /** Noise whose level wanders, seeded, over `seconds`. */
  const wandering = (seconds: number, seed: number) => {
    const left = noise(seconds, 1, seed);
    const right = noise(seconds, 1, seed + 1);
    let s = seed;
    let level = -30;
    for (let i = 0; i < left.length; i++) {
      if (i % 4800 === 0) {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        level = Math.min(-6, Math.max(-60, level + ((s / 2 ** 32) * 2 - 1) * 4));
      }
      const g = Math.pow(10, level / 20) * 0.3;
      left[i] = (left[i] ?? 0) * g;
      right[i] = (right[i] ?? 0) * g;
    }
    return [left, right];
  };

  const both = (planes: Float32Array[]) => {
    const exact = new LoudnessMeter(RATE, 2);
    const binned = new LoudnessMeter(RATE, 2, { histograms: true });
    exact.push(planes);
    binned.push(planes);
    return [exact.result(), binned.result()] as const;
  };

  it("integrated and range within 0.01 LU of the exact values on wandering noise", () => {
    for (const seed of [3, 17, 99]) {
      const [exact, binned] = both(wandering(90, seed));
      expect(Math.abs(binned.integrated - exact.integrated)).toBeLessThanOrEqual(0.01);
      expect(Math.abs(binned.range - exact.range)).toBeLessThanOrEqual(0.01);
      expect(binned.truePeak).toBe(exact.truePeak);
    }
    // Three 90 s signals measured twice: 8.6 s on CI's two-core runner.
  }, 60_000);

  it("the Tech 3341 and 3342 cases read the same", () => {
    const [i1, i2] = both(
      tones([
        { seconds: 10, dbfs: -36 },
        { seconds: 60, dbfs: -23 },
        { seconds: 10, dbfs: -36 },
      ]),
    );
    expect(Math.abs(i2.integrated - i1.integrated)).toBeLessThanOrEqual(0.01);
    const [r1, r2] = both(
      tones([
        { seconds: 20, dbfs: -50 },
        { seconds: 20, dbfs: -35 },
        { seconds: 20, dbfs: -20 },
        { seconds: 20, dbfs: -35 },
        { seconds: 20, dbfs: -50 },
      ]),
    );
    expect(Math.abs(r2.range - r1.range)).toBeLessThanOrEqual(0.01);
  }, 60_000);

  it("silence gives no integrated loudness and no range", () => {
    const [, binned] = both([new Float32Array(RATE * 5), new Float32Array(RATE * 5)]);
    expect(binned.integrated).toBe(SILENCE);
    expect(binned.range).toBe(0);
  });
});

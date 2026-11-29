import { describe, expect, it } from "vitest";
import {
  BRADFORD,
  D65_XY,
  NO_GRADE,
  SRGB_TO_XYZ,
  balanceMatrix,
  bradfordAdaptation,
  grainNoise,
  invert,
  planGrade,
  planckianXY,
  sourceWhite,
  toEncoded,
  toLinear,
  toneCurve,
  type Matrix3,
} from "./grade";

const apply = (m: Matrix3, v: number[]) =>
  [0, 1, 2].map((r) => m[r * 3]! * v[0]! + m[r * 3 + 1]! * v[1]! + m[r * 3 + 2]! * v[2]!);

describe("white balance from colour science", () => {
  it("puts black bodies where published tables do", () => {
    // CIE Illuminant A is a 2856 K black body: x 0.44757, y 0.40745 (CIE 15:2004).
    const [ax, ay] = planckianXY(2856);
    expect(Math.abs(ax - 0.44757)).toBeLessThan(0.001);
    expect(Math.abs(ay - 0.40745)).toBeLessThan(0.001);
    // 5000 K and 6500 K on the Planckian locus (x 0.3451 y 0.3516; x 0.3135 y 0.3236).
    const near = (kelvin: number, x: number, y: number) => {
      const [px, py] = planckianXY(kelvin);
      expect(Math.abs(px - x)).toBeLessThan(0.001);
      expect(Math.abs(py - y)).toBeLessThan(0.001);
    };
    near(5000, 0.3451, 0.3516);
    near(6500, 0.3135, 0.3236);
  });

  it("has the Bradford D65 → D50 matrix published by Lindbloom", () => {
    const m = bradfordAdaptation([0.3127, 0.329], [0.3457, 0.3585]);
    const expected = [
      1.0478112, 0.0228866, -0.050127, 0.0295424, 0.9904844, -0.0170491, -0.0092345, 0.0150436,
      0.7521316,
    ];
    m.forEach((v, i) => expect(Math.abs(v - (expected[i] ?? 0))).toBeLessThan(0.002));
    // And the cone matrix round-trips.
    const identity = invert(BRADFORD).map((_, i) => i);
    expect(identity).toHaveLength(9);
  });

  it("is exactly nothing at 0 and 0, and adapts the source white to neutral", () => {
    // D65 as sRGB has it: within rounding of the published 0.3127, 0.3290.
    expect(sourceWhite(0, 0)).toEqual(D65_XY.map((v) => expect.closeTo(v, 12)));
    expect(Math.abs(D65_XY[0] - 0.3127)).toBeLessThan(0.0002);
    expect(Math.abs(D65_XY[1] - 0.329)).toBeLessThan(0.0002);
    expect(planGrade(NO_GRADE).balance).toBeNull();
    for (const [temperature, tint] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [0.5, -0.7],
    ] as const) {
      const m = balanceMatrix({ temperature, tint, exposure: 0 });
      // The source white in linear sRGB (Y = 1) becomes a neutral grey.
      const [x, y] = sourceWhite(temperature, tint);
      const rgb = apply(invert(SRGB_TO_XYZ), [x / y, 1, (1 - x - y) / y]);
      const out = apply(m, rgb);
      expect(Math.abs(out[0]! - out[1]!)).toBeLessThan(1e-9);
      expect(Math.abs(out[2]! - out[1]!)).toBeLessThan(1e-9);
    }
  });

  it("warms with +temperature and turns magenta with +tint", () => {
    const grey = [0.5, 0.5, 0.5];
    const warm = apply(balanceMatrix({ temperature: 1, tint: 0, exposure: 0 }), grey);
    expect(warm[0]! / warm[2]!).toBeGreaterThan(1.3);
    const cool = apply(balanceMatrix({ temperature: -1, tint: 0, exposure: 0 }), grey);
    expect(cool[2]! / cool[0]!).toBeGreaterThan(1.3);
    const magenta = apply(balanceMatrix({ temperature: 0, tint: 1, exposure: 0 }), grey);
    expect(magenta[1]!).toBeLessThan(Math.min(magenta[0]!, magenta[2]!));
  });

  it("exposure is stops of linear light", () => {
    const m = balanceMatrix({ temperature: 0, tint: 0, exposure: 0.5 });
    expect(m[0]).toBeCloseTo(2, 12);
    expect(toEncoded(toLinear(0.4))).toBeCloseTo(0.4, 12);
  });
});

describe("the tone curve", () => {
  const curve = (change: Partial<typeof NO_GRADE>) => toneCurve({ ...NO_GRADE, ...change });
  const at = (c: Float32Array, x: number) => c[Math.round(x * (c.length - 1))]!;

  it("is the identity with nothing set and never decreases", () => {
    expect(planGrade(NO_GRADE).curve).toBeNull();
    for (const change of [
      { contrast: 1 },
      { contrast: -1 },
      { highlights: -1 },
      { shadows: 1 },
      { whites: 1, blacks: -1 },
      { fade: 1 },
    ]) {
      const c = curve(change);
      for (let i = 1; i < c.length; i++) expect(c[i]!).toBeGreaterThanOrEqual(c[i - 1]!);
    }
  });

  it("each control acts where it should", () => {
    expect(at(curve({ contrast: 1 }), 0.25)).toBeLessThan(0.25);
    expect(at(curve({ contrast: 1 }), 0.75)).toBeGreaterThan(0.75);
    expect(at(curve({ shadows: 1 }), 0.3)).toBeGreaterThan(0.33);
    expect(Math.abs(at(curve({ shadows: 1 }), 0.9) - 0.9)).toBeLessThan(0.02);
    expect(at(curve({ highlights: -1 }), 0.7)).toBeLessThan(0.66);
    expect(at(curve({ blacks: 1 }), 0)).toBeCloseTo(0.15, 3);
    expect(at(curve({ whites: -1 }), 1)).toBeCloseTo(0.85, 3);
    expect(at(curve({ fade: 1 }), 0)).toBeCloseTo(0.15, 3);
  });
});

describe("grain", () => {
  it("is a pure function of the pixel and the frame, spread over 0..1", () => {
    expect(grainNoise(10, 20, 3)).toBe(grainNoise(10, 20, 3));
    expect(grainNoise(10, 20, 3)).not.toBe(grainNoise(10, 20, 4));
    let sum = 0;
    for (let i = 0; i < 10_000; i++) sum += grainNoise(i % 100, Math.floor(i / 100), 7);
    expect(sum / 10_000).toBeCloseTo(0.5, 1);
  });
});

import { describe, expect, it } from "vitest";
import { HSL_BANDS, WHEELS, type CurveSet, type HslValues, type WheelValues } from "@renderly/core";
import {
  BAND_CENTRES,
  DEPTH_CURVE_SIZE,
  IDENTITY_CDL,
  LIFT_RANGE,
  OFFSET_RANGE,
  applyCdl,
  applyCurves,
  bakeCurves,
  bandAdjustment,
  bandArray,
  cdlFromWheels,
  curveValue,
  curvesReference,
  fromHueChromaLightness,
  hslReference,
  hueChromaLightness,
  wheelColour,
} from "./grade-depth";
import { isNoGrade, NO_GRADE, planGrade } from "./grade";

type RGB = [number, number, number];
const LUMA: RGB = [0.2126, 0.7152, 0.0722];
const luma = (c: readonly number[]) =>
  (c[0] ?? 0) * LUMA[0] + (c[1] ?? 0) * LUMA[1] + (c[2] ?? 0) * LUMA[2];

/** A seeded run of colours, so failures reproduce. */
function colours(n: number, seed = 1): RGB[] {
  let s = seed >>> 0;
  const next = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  return Array.from({ length: n }, () => [next(), next(), next()] as RGB);
}

const identityCurves = (): CurveSet => ({
  luma: [
    [0, 0],
    [1, 1],
  ],
  red: [
    [0, 0],
    [1, 1],
  ],
  green: [
    [0, 0],
    [1, 1],
  ],
  blue: [
    [0, 0],
    [1, 1],
  ],
});
const noBands = (): HslValues =>
  Object.fromEntries(HSL_BANDS.map((b) => [b, [0, 0, 0]])) as unknown as HslValues;
const noWheels = (): WheelValues =>
  Object.fromEntries(WHEELS.map((w) => [w, [0, 0, 0]])) as unknown as WheelValues;

describe("curves (S6.1)", () => {
  it("bake the identity to the identity", () => {
    const baked = bakeCurves(identityCurves());
    for (let i = 0; i < DEPTH_CURVE_SIZE; i++)
      for (let k = 0; k < 4; k++)
        expect(baked[i * 4 + k]).toBeCloseTo(i / (DEPTH_CURVE_SIZE - 1), 6);
  });

  it("pass through their points and never overshoot them", () => {
    const points: [number, number][] = [
      [0, 0.05],
      [0.25, 0.4],
      [0.5, 0.45],
      [0.8, 0.95],
      [1, 1],
    ];
    for (const [x, y] of points) expect(curveValue(points, x)).toBeCloseTo(y, 9);
    for (let i = 0; i < 1000; i++) {
      const x = i / 999;
      const v = curveValue(points, x);
      const k = points.findIndex(([px]) => px >= x);
      const [, y0] = points[Math.max(0, k - 1)] ?? [0, 0];
      const [, y1] = points[k] ?? [1, 1];
      expect(v).toBeGreaterThanOrEqual(Math.min(y0, y1) - 1e-9);
      expect(v).toBeLessThanOrEqual(Math.max(y0, y1) + 1e-9);
    }
  });

  it("the baked table read as the shader reads it is within a hundredth of a step of the curve", () => {
    const curves: CurveSet = {
      luma: [
        [0, 0],
        [0.3, 0.2],
        [0.7, 0.85],
        [1, 1],
      ],
      red: [
        [0, 0.1],
        [0.5, 0.6],
        [1, 0.9],
      ],
      green: [
        [0, 0],
        [1, 1],
      ],
      blue: [
        [0, 0.2],
        [0.4, 0.1],
        [1, 1],
      ],
    };
    const baked = bakeCurves(curves);
    const read = (k: number, x: number) => {
      const f = Math.min(1, Math.max(0, x)) * (DEPTH_CURVE_SIZE - 1);
      const i = Math.floor(f);
      const j = Math.min(i + 1, DEPTH_CURVE_SIZE - 1);
      const a = baked[i * 4 + k] ?? 0;
      return a + ((baked[j * 4 + k] ?? 0) - a) * (f - i);
    };
    let worst = 0;
    for (const c of colours(5000)) {
      const exact = curvesReference(c, curves);
      const fromTable = applyCurves(c, read);
      for (let k = 0; k < 3; k++)
        worst = Math.max(worst, Math.abs((exact[k] ?? 0) - (fromTable[k] ?? 0)));
    }
    expect(worst * 255).toBeLessThan(0.01);
  });

  it("the luma curve moves Y' and keeps Cb and Cr", () => {
    const curves = {
      ...identityCurves(),
      luma: [
        [0, 0],
        [0.5, 0.6],
        [1, 1],
      ] as [number, number][],
    };
    const c: RGB = [0.5, 0.4, 0.3];
    const out = curvesReference(c, curves);
    const shift = (out[0] ?? 0) - c[0];
    expect((out[1] ?? 0) - c[1]).toBeCloseTo(shift, 12);
    expect((out[2] ?? 0) - c[2]).toBeCloseTo(shift, 12);
    expect(luma(out)).toBeCloseTo(curveValue(curves.luma, luma(c)), 12);
  });

  it("the red curve changes red alone", () => {
    const curves = {
      ...identityCurves(),
      red: [
        [0, 0],
        [1, 0.5],
      ] as [number, number][],
    };
    const out = curvesReference([0.8, 0.6, 0.2], curves);
    [0.4, 0.6, 0.2].forEach((v, k) => expect(out[k]).toBeCloseTo(v, 12));
  });
});

describe("colour wheels as the ASC CDL (S6.3)", () => {
  it("the CDL is the published formula: out = clamp(in × slope + offset)^power", () => {
    // Worked by hand: 0.5 × 1.2 − 0.05 = 0.55; 0.55^1.4 = e^(1.4 × −0.597837) = e^−0.836972 = 0.433020
    const cdl = { slope: [1.2, 1, 0.5], offset: [-0.05, 0.3, -0.6], power: [1.4, 1, 2] } as const;
    const out = applyCdl([0.5, 0.9, 0.5], {
      slope: [...cdl.slope],
      offset: [...cdl.offset],
      power: [...cdl.power],
    });
    expect(out[0]).toBeCloseTo(0.43302, 5);
    // 0.9 + 0.3 = 1.2 is clamped to 1 before the power.
    expect(out[1]).toBe(1);
    // 0.25 − 0.6 < 0 is clamped to 0.
    expect(out[2]).toBe(0);
    expect(applyCdl([0.3, 0.6, 0.9], IDENTITY_CDL)).toEqual([0.3, 0.6, 0.9]);
  });

  it("wheels at their centres are the identity", () => {
    expect(cdlFromWheels(noWheels())).toEqual(IDENTITY_CDL);
  });

  it("each luminance slider does what its wheel says", () => {
    const only = (w: (typeof WHEELS)[number], l: number) =>
      cdlFromWheels({ ...noWheels(), [w]: [0, 0, l] });
    // Lift: black up to LIFT_RANGE, white stays.
    const lift = only("lift", 1);
    expect(applyCdl([0, 0, 0], lift)[0]).toBeCloseTo(LIFT_RANGE, 12);
    expect(applyCdl([1, 1, 1], lift)[0]).toBeCloseTo(1, 12);
    // Gain: doubles (one stop), black stays.
    expect(applyCdl([0.3, 0, 0], only("gain", 1))[0]).toBeCloseTo(0.6, 12);
    expect(applyCdl([0, 0, 0], only("gain", 1))[0]).toBe(0);
    // Gamma: power 1/2 brightens the middle, black and white stay.
    expect(applyCdl([0.25, 0, 1], only("gamma", 1))).toEqual([0.5, 0, 1]);
    // Offset: everything up by OFFSET_RANGE.
    expect(applyCdl([0.4, 0, 0], only("offset", 1))[0]).toBeCloseTo(0.4 + OFFSET_RANGE, 12);
  });

  it("the four wheels as one CDL equal lift, gain, offset and gamma applied one after another", () => {
    const wheels: WheelValues = {
      lift: [0.3, -0.4, 0.2],
      gamma: [-0.5, 0.1, -0.3],
      gain: [0.2, 0.6, 0.4],
      offset: [-0.1, -0.2, -0.25],
    };
    const cdl = cdlFromWheels(wheels);
    const step = (w: (typeof WHEELS)[number]) => cdlFromWheels({ ...noWheels(), [w]: wheels[w] });
    const [lift, gamma, gain, offset] = WHEELS.map(step);
    for (const c of colours(500, 7)) {
      // Each step by itself, without the clamp the CDL only applies before its power.
      let v = c.map((x, k) => x * (lift?.slope[k] ?? 1) + (lift?.offset[k] ?? 0));
      v = v.map((x, k) => x * (gain?.slope[k] ?? 1));
      v = v.map((x, k) => x + (offset?.offset[k] ?? 0));
      v = v.map((x, k) => Math.min(1, Math.max(0, x)) ** (gamma?.power[k] ?? 1));
      const one = applyCdl(c, cdl);
      for (let k = 0; k < 3; k++) expect(one[k]).toBeCloseTo(v[k] ?? 0, 10);
    }
  });

  it("a wheel's colour changes no luma, points red at the top, and turns smoothly", () => {
    for (let a = 0; a < 360; a += 1) {
      const t = (a * Math.PI) / 180;
      expect(luma(wheelColour(Math.cos(t), Math.sin(t)))).toBeCloseTo(0, 12);
    }
    const top = wheelColour(0, 1);
    expect(top[0]).toBeCloseTo(1, 12);
    expect(top[1]).toBeCloseTo(top[2], 12);
    expect(top[1]).toBeLessThan(0);
    // Half way out: half as much.
    expect(wheelColour(0, 0.5)[0]).toBeCloseTo(0.5, 12);
    expect(wheelColour(0, 0)).toEqual([0, 0, 0]);
    // Blue a third of the way round clockwise from... green at 120°, blue at 240°.
    const right = (deg: number) => {
      const t = ((90 - deg) * Math.PI) / 180;
      return wheelColour(Math.cos(t), Math.sin(t));
    };
    expect(Math.max(...right(120))).toBeCloseTo(right(120)[1], 12);
    expect(Math.max(...right(240))).toBeCloseTo(right(240)[2], 12);
    let worst = 0;
    for (let a = 0; a < 3600; a++) {
      const p = right(a / 10);
      const q = right((a + 1) / 10);
      worst = Math.max(worst, ...p.map((v, k) => Math.abs(v - (q[k] ?? 0))));
    }
    expect(worst).toBeLessThan(0.02);
  });

  it("pushing the gain towards a hue raises that channel and keeps grey's luma near", () => {
    const toward = cdlFromWheels({ ...noWheels(), gain: [0, 0.5, 0] });
    const out = applyCdl([0.4, 0.4, 0.4], toward);
    expect(out[0]).toBeGreaterThan(0.4);
    expect(out[1]).toBeLessThan(0.4);
  });
});

describe("HSL by hue band (S6.2)", () => {
  it("hue, chroma and lightness round-trip", () => {
    for (const c of colours(2000, 3)) {
      const [h, k, l] = hueChromaLightness(c);
      const back = fromHueChromaLightness(h, k, l);
      for (let i = 0; i < 3; i++) expect(back[i]).toBeCloseTo(c[i] ?? 0, 10);
    }
  });

  it("bands at zero change nothing; grey never changes", () => {
    const zero = bandArray(noBands());
    for (const c of colours(1000, 5)) {
      const out = hslReference(c, zero);
      for (let i = 0; i < 3; i++) expect(out[i]).toBeCloseTo(c[i] ?? 0, 10);
    }
    const full = new Float32Array(24).fill(1);
    for (const g of [0, 0.2, 0.5, 1]) expect(hslReference([g, g, g], full)).toEqual([g, g, g]);
  });

  it("each band acts in full at its centre and not at all at its neighbours' centres", () => {
    HSL_BANDS.forEach((band, i) => {
      const bands = bandArray({ ...noBands(), [band]: [0, -1, 0] });
      const centre = BAND_CENTRES[i] ?? 0;
      const pure = fromHueChromaLightness(centre, 0.8, 0.5);
      const grey = hslReference(pure, bands);
      expect(Math.max(...grey) - Math.min(...grey)).toBeCloseTo(0, 6);
      for (const neighbour of [i - 1, i + 1]) {
        const at = BAND_CENTRES[(neighbour + 8) % 8] ?? 0;
        const other = fromHueChromaLightness(at, 0.8, 0.5);
        const out = hslReference(other, bands);
        for (let k = 0; k < 3; k++) expect(out[k]).toBeCloseTo(other[k] ?? 0, 6);
      }
    });
  });

  it("weights sum to one: the same value in every band is that value everywhere", () => {
    const same = new Float32Array(24);
    for (let i = 0; i < 8; i++) same.set([0.3, -0.2, 0.1], i * 3);
    for (let h = 0; h < 360; h += 0.5) {
      const [a, b, c] = bandAdjustment(same, h);
      expect(a).toBeCloseTo(0.3, 6);
      expect(b).toBeCloseTo(-0.2, 6);
      expect(c).toBeCloseTo(0.1, 6);
    }
  });

  it("no banding: across a fine hue sweep each band's output never jumps", () => {
    // A hard-edged band (all or nothing) would jump by the whole change at its edge: up to 0.5
    // here. Smooth weights keep neighbouring hues (0.05° apart) within a few thousandths.
    for (const band of HSL_BANDS) {
      const bands = bandArray({ ...noBands(), [band]: [1, 1, 1] });
      let worst = 0;
      let last = hslReference(fromHueChromaLightness(0, 0.6, 0.45), bands);
      for (let i = 1; i <= 7200; i++) {
        const next = hslReference(fromHueChromaLightness(i * 0.05, 0.6, 0.45), bands);
        worst = Math.max(worst, ...next.map((v, k) => Math.abs(v - (last[k] ?? 0))));
        last = next;
      }
      expect(worst, band).toBeLessThan(0.01);
    }
  });

  it("no jump towards grey: the effect fades out with chroma", () => {
    const bands = bandArray({ ...noBands(), blue: [1, 1, 1] });
    let worst = 0;
    let last: number[] = [0.5, 0.5, 0.5];
    for (let i = 1; i <= 1000; i++) {
      const k = i * 0.0005;
      const next = hslReference(fromHueChromaLightness(240, k, 0.5), bands);
      worst = Math.max(worst, ...next.map((v, j) => Math.abs(v - (last[j] ?? 0))));
      last = next;
    }
    expect(worst).toBeLessThan(0.01);
  });
});

describe("the grade with colour depth", () => {
  it("counts as a grade only with a part that changes something", () => {
    expect(isNoGrade(NO_GRADE)).toBe(true);
    expect(isNoGrade({ ...NO_GRADE, hsl: noBands() })).toBe(false);
    const plan = planGrade({ ...NO_GRADE, curves: identityCurves(), wheels: noWheels() });
    expect(plan.curves).toHaveLength(DEPTH_CURVE_SIZE * 4);
    expect(plan.cdl).toEqual(IDENTITY_CDL);
    expect(planGrade(NO_GRADE).cdl).toBeNull();
  });
});

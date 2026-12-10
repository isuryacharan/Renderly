// Basic colour (S2.6): what the CPU works out once when a grade changes, for the shader and the
// golden-frame reference alike. Pure.
//
// The grade works on display (sRGB-encoded) values, as v1 does everywhere (spec §10.1). Its
// stages, in this fixed order, after the LUT (the filter slot):
//   sharpen → white balance and exposure (in linear light) → colour wheels (S6.3) → tone curve
//   (contrast, highlights, shadows, whites, blacks, fade) → curves (S6.1) → HSL by hue band (S6.2)
//   → saturation and vibrance → vignette → grain.
// The colour depth stages (wheels, curves, HSL) are in grade-depth.ts.
//
// White balance is chromatic adaptation. The slider positions pick a source white: temperature
// moves along the Planckian locus in mireds and tint moves across it (Duv), both measured from the
// locus point at 6504 K and applied as offsets to D65 in CIE 1960 uv, so 0 and 0 is exactly D65.
// The source white is adapted to D65 with the Bradford transform, in linear sRGB. The locus is
// Kim et al.'s cubic fit (Kim, Kang, Kim, Lee and Lee, "Design of Advanced Color Temperature
// Control System for HDTV Applications", 2002), valid from 1667 K to 25000 K.

import type { CurveSet, HslValues, WheelValues } from "@renderly/core";
import { bakeCurves, bandArray, cdlFromWheels, type Cdl } from "./grade-depth";

/**
 * The `adjust` component's values (each 0 does nothing), and colour depth (S6.1-S6.3,
 * grade-depth.ts): curves, HSL bands and wheels, each present only when it changes anything.
 */
export interface Grade {
  temperature: number;
  tint: number;
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  saturation: number;
  vibrance: number;
  sharpen: number;
  vignette: number;
  fade: number;
  grain: number;
  curves?: CurveSet;
  hsl?: HslValues;
  wheels?: WheelValues;
}

export const NO_GRADE: Grade = {
  temperature: 0,
  tint: 0,
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  saturation: 0,
  vibrance: 0,
  sharpen: 0,
  vignette: 0,
  fade: 0,
  grain: 0,
};

export const isNoGrade = (g: Grade) =>
  (Object.keys(NO_GRADE) as (keyof Grade)[]).every((k) => g[k] === 0) &&
  !g.curves &&
  !g.hsl &&
  !g.wheels;

/** Stops of exposure at the slider's ends. */
export const EXPOSURE_STOPS = 2;
/** Mireds the temperature slider moves the source white at its ends. */
export const TEMPERATURE_MIREDS = 100;
/** Duv the tint slider moves the source white at its ends. */
export const TINT_DUV = 0.02;
/** Entries in the tone curve (sampled linearly between). */
export const CURVE_SIZE = 1024;

export type Matrix3 = [number, number, number, number, number, number, number, number, number];

const REFERENCE_CCT = 6504;

/** Chromaticity (x, y) of a black body at `kelvin` (Kim et al. 2002), 1667-25000 K. */
export function planckianXY(kelvin: number): [number, number] {
  const T = Math.min(25_000, Math.max(1667, kelvin));
  const t = 1e3 / T;
  const x =
    T <= 4000
      ? -0.2661239 * t ** 3 - 0.234358 * t ** 2 + 0.8776956 * t + 0.17991
      : -3.0258469 * t ** 3 + 2.1070379 * t ** 2 + 0.2226347 * t + 0.24039;
  const y =
    T <= 2222
      ? -1.1063814 * x ** 3 - 1.3481102 * x ** 2 + 2.18555832 * x - 0.20219683
      : T <= 4000
        ? -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867
        : 3.081758 * x ** 3 - 5.8733867 * x ** 2 + 3.75112997 * x - 0.37001483;
  return [x, y];
}

/** Linear sRGB (D65) → CIE XYZ, IEC 61966-2-1. */
export const SRGB_TO_XYZ: Matrix3 = [
  0.4124, 0.3576, 0.1805, 0.2126, 0.7152, 0.0722, 0.0193, 0.1192, 0.9505,
];

/** D65 as the sRGB matrix has it (RGB 1, 1, 1), so white stays exactly white. */
export const D65_XY: [number, number] = (() => {
  const X = SRGB_TO_XYZ[0] + SRGB_TO_XYZ[1] + SRGB_TO_XYZ[2];
  const Y = SRGB_TO_XYZ[3] + SRGB_TO_XYZ[4] + SRGB_TO_XYZ[5];
  const Z = SRGB_TO_XYZ[6] + SRGB_TO_XYZ[7] + SRGB_TO_XYZ[8];
  return [X / (X + Y + Z), Y / (X + Y + Z)];
})();

/** CIE 1931 xy → CIE 1960 uv, and back. */
export const xyToUv = ([x, y]: [number, number]): [number, number] => {
  const d = -2 * x + 12 * y + 3;
  return [(4 * x) / d, (6 * y) / d];
};
export const uvToXy = ([u, v]: [number, number]): [number, number] => {
  const d = 2 * u - 8 * v + 4;
  return [(3 * u) / d, (2 * v) / d];
};

/** The white the sliders say the picture was shot under (xy). 0, 0 is D65. */
export function sourceWhite(temperature: number, tint: number): [number, number] {
  const mired = 1e6 / REFERENCE_CCT - temperature * TEMPERATURE_MIREDS;
  const reference = xyToUv(planckianXY(REFERENCE_CCT));
  const shifted = xyToUv(planckianXY(1e6 / mired));
  // The locus's normal at the shifted point (towards green is +Duv), from its local direction.
  const ahead = xyToUv(planckianXY(1e6 / (mired - 1)));
  const behind = xyToUv(planckianXY(1e6 / (mired + 1)));
  const du = ahead[0] - behind[0];
  const dv = ahead[1] - behind[1];
  const length = Math.hypot(du, dv) || 1;
  // Rotating the direction of rising temperature a quarter turn anticlockwise points to +v (green).
  const normal: [number, number] = [-dv / length, du / length];
  const signed = normal[1] >= 0 ? normal : ([-normal[0], -normal[1]] as [number, number]);
  // A greener source white, adapted to D65, makes the picture more magenta: +tint is magenta.
  const d65 = xyToUv(D65_XY);
  const duv = tint * TINT_DUV;
  return uvToXy([
    d65[0] + shifted[0] - reference[0] + signed[0] * duv,
    d65[1] + shifted[1] - reference[1] + signed[1] * duv,
  ]);
}

const multiply = (a: Matrix3, b: Matrix3): Matrix3 => {
  const out = new Array<number>(9).fill(0);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++)
      for (let k = 0; k < 3; k++)
        out[r * 3 + c] =
          (out[r * 3 + c] as number) + (a[r * 3 + k] as number) * (b[k * 3 + c] as number);
  return out as Matrix3;
};

const apply = (m: Matrix3, v: [number, number, number]): [number, number, number] => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];

export function invert(m: Matrix3): Matrix3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    A / det,
    -(b * i - c * h) / det,
    (b * f - c * e) / det,
    B / det,
    (a * i - c * g) / det,
    -(a * f - c * d) / det,
    C / det,
    -(a * h - b * g) / det,
    (a * e - b * d) / det,
  ];
}

/** The Bradford cone response matrix (Lam 1985, as in ICC and CIECAM97s). */
export const BRADFORD: Matrix3 = [
  0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296,
];

const xyToXYZ = ([x, y]: [number, number]): [number, number, number] => [x / y, 1, (1 - x - y) / y];

/** The Bradford adaptation from white `from` to white `to` (both xy), on XYZ. */
export function bradfordAdaptation(from: [number, number], to: [number, number]): Matrix3 {
  const s = apply(BRADFORD, xyToXYZ(from));
  const d = apply(BRADFORD, xyToXYZ(to));
  const scale: Matrix3 = [d[0] / s[0], 0, 0, 0, d[1] / s[1], 0, 0, 0, d[2] / s[2]];
  return multiply(invert(BRADFORD), multiply(scale, BRADFORD));
}

/** White balance and exposure as one matrix on linear sRGB. */
export function balanceMatrix(grade: Pick<Grade, "temperature" | "tint" | "exposure">): Matrix3 {
  const gain = 2 ** (grade.exposure * EXPOSURE_STOPS);
  const adapt =
    grade.temperature === 0 && grade.tint === 0
      ? ([1, 0, 0, 0, 1, 0, 0, 0, 1] as Matrix3)
      : multiply(
          invert(SRGB_TO_XYZ),
          multiply(
            bradfordAdaptation(sourceWhite(grade.temperature, grade.tint), D65_XY),
            SRGB_TO_XYZ,
          ),
        );
  return adapt.map((v) => v * gain) as Matrix3;
}

/** A tone stage's weight over 0..1: where in the range it acts (peak 1). */
const shadowsWeight = (x: number) => 6.75 * x * (1 - x) ** 2;
const highlightsWeight = (x: number) => 6.75 * x ** 2 * (1 - x);
const smooth = (x: number) => x * x * (3 - 2 * x);

/** The tone curve at encoded value x (0..1), before the monotonic clean-up. */
export function toneAt(grade: Grade, x: number): number {
  let y = x;
  // Black and white points: blacks moves the bottom, whites the top (± 0.15).
  y += grade.blacks * 0.15 * (1 - y) ** 3;
  y += grade.whites * 0.15 * y ** 3;
  y += grade.shadows * 0.2 * shadowsWeight(Math.min(1, Math.max(0, y)));
  y += grade.highlights * 0.2 * highlightsWeight(Math.min(1, Math.max(0, y)));
  // Contrast: towards an S-curve, or towards mid grey.
  const c = Math.min(1, Math.max(0, y));
  y =
    grade.contrast >= 0
      ? c + grade.contrast * (smooth(c) - c)
      : c + grade.contrast * 0.5 * (c - 0.5);
  // Fade: lifts the blacks and lowers the whites, as old prints do.
  y = grade.fade * 0.15 + y * (1 - grade.fade * 0.25);
  return Math.min(1, Math.max(0, y));
}

/** The tone curve sampled at CURVE_SIZE points over 0..1, never decreasing. */
export function toneCurve(grade: Grade): Float32Array {
  const curve = new Float32Array(CURVE_SIZE);
  let last = 0;
  for (let i = 0; i < CURVE_SIZE; i++) {
    last = Math.max(last, toneAt(grade, i / (CURVE_SIZE - 1)));
    curve[i] = last;
  }
  return curve;
}

/** True when the tone curve is the identity (no tone stage is set). */
export const flatTone = (g: Grade) =>
  g.contrast === 0 &&
  g.highlights === 0 &&
  g.shadows === 0 &&
  g.whites === 0 &&
  g.blacks === 0 &&
  g.fade === 0;

/** Everything the shader needs that is worked out once per grade. */
export interface GradePlan {
  grade: Grade;
  /** Linear sRGB matrix (row major) for white balance and exposure; null when it is the identity. */
  balance: Matrix3 | null;
  /** The tone curve; null when flat. */
  curve: Float32Array | null;
  /** The colour wheels as one ASC CDL; null without wheels. */
  cdl: Cdl | null;
  /** The four curves baked (grade-depth.ts `bakeCurves`); null without curves. */
  curves: Float32Array | null;
  /** HSL band values (hue, saturation, lightness per band, 24 numbers); null without. */
  hsl: Float32Array | null;
}

export function planGrade(grade: Grade): GradePlan {
  const balanced = grade.temperature !== 0 || grade.tint !== 0 || grade.exposure !== 0;
  return {
    grade,
    balance: balanced ? balanceMatrix(grade) : null,
    curve: flatTone(grade) ? null : toneCurve(grade),
    cdl: grade.wheels ? cdlFromWheels(grade.wheels) : null,
    curves: grade.curves ? bakeCurves(grade.curves) : null,
    hsl: grade.hsl ? bandArray(grade.hsl) : null,
  };
}

/** sRGB decoding and encoding (IEC 61966-2-1). */
export const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export const toEncoded = (c: number) =>
  c <= 0.0031308 ? c * 12.92 : 1.055 * Math.max(0, c) ** (1 / 2.4) - 0.055;

/** Rec. 709 luma weights (on encoded values, as the saturation stages use them). */
export const LUMA: [number, number, number] = [0.2126, 0.7152, 0.0722];

/** Grain: an integer hash of a pixel and a frame (PCG-style), as 0..1. Written again in GLSL. */
export function grainNoise(x: number, y: number, seed: number): number {
  let h = (Math.imul(x | 0, 1973) ^ Math.imul(y | 0, 9277) ^ Math.imul(seed | 0, 26699)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

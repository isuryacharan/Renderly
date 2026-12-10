// Colour depth (S6.1 curves, S6.2 HSL, S6.3 colour wheels), schema version 21: three components
// on a picture clip or an adjustment layer, each at its default doing nothing. The engine's
// grade-depth.ts says exactly what each does and where it sits in the grade.
//
// - `curves`: luma, red, green and blue curves, each a list of points [x, y] (0..1) from x 0 to
//   x 1, drawn as a monotone cubic through them (the same curve pack parameters use). Not
//   keyframed: a curve changes as a whole (`curves.set`).
// - `hsl`: eight hue bands, each [hue, saturation, lightness] from -1 to 1, keyframable.
// - `wheels`: lift, gamma, gain and offset, each [x, y, luminance]: x and y place the wheel's
//   point in the unit disc (the direction is the hue pushed towards, the distance how far), the
//   third is the wheel's luminance slider. Keyframable.

import { z } from "./zod";

export const CURVE_CHANNELS = ["luma", "red", "green", "blue"] as const;
export type CurveChannel = (typeof CURVE_CHANNELS)[number];
export type ColourCurvePoint = [number, number];

/** Most points a curve may have. */
export const MAX_CURVE_POINTS = 32;

export const IDENTITY_CURVE: readonly ColourCurvePoint[] = [
  [0, 0],
  [1, 1],
];

/** Why a curve's points are not a curve, or null. */
export function curvePointsProblem(points: readonly (readonly number[])[]): string | null {
  if (points.length < 2) return "needs at least two points";
  if (points.length > MAX_CURVE_POINTS) return `has more than ${MAX_CURVE_POINTS} points`;
  if (points[0]?.[0] !== 0) return "must start at x 0";
  if (points[points.length - 1]?.[0] !== 1) return "must end at x 1";
  for (let i = 1; i < points.length; i++)
    if ((points[i]?.[0] ?? 0) <= (points[i - 1]?.[0] ?? 0))
      return "needs each point's x after the one before";
  return null;
}

export const CurvePointsSchema = z
  .array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]))
  .superRefine((points, ctx) => {
    const problem = curvePointsProblem(points);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

const identity = () => IDENTITY_CURVE.map((p) => [...p] as ColourCurvePoint);

export const curvesFields = Object.fromEntries(
  CURVE_CHANNELS.map((c) => [c, CurvePointsSchema.default(identity)]),
) as unknown as Record<CurveChannel, z.ZodType>;

/** True when a curve's points all sit on y = x (the monotone cubic is then exactly the line). */
export const isIdentityCurve = (points: readonly (readonly number[])[]) =>
  points.every(([x, y]) => x === y);

/** The eight hue bands, and the hue (degrees) each is centred on. */
export const HSL_BANDS = [
  "red",
  "orange",
  "yellow",
  "green",
  "aqua",
  "blue",
  "purple",
  "magenta",
] as const;
export type HslBand = (typeof HSL_BANDS)[number];
export const HSL_BAND_HUES: Record<HslBand, number> = {
  red: 0,
  orange: 30,
  yellow: 60,
  green: 120,
  aqua: 180,
  blue: 240,
  purple: 270,
  magenta: 300,
};

const signed = z.number().min(-1).max(1);
const triple = z.tuple([signed, signed, signed]);

export const hslFields = Object.fromEntries(
  HSL_BANDS.map((b) => [b, triple.default(() => [0, 0, 0] as [number, number, number])]),
) as unknown as Record<HslBand, z.ZodType>;

export const WHEELS = ["lift", "gamma", "gain", "offset"] as const;
export type Wheel = (typeof WHEELS)[number];

/** A wheel's point must lie in the unit disc (a little slack for rounding). */
const wheel = triple.refine(([x, y]) => x * x + y * y <= 1 + 1e-6, {
  message: "the wheel's point must lie inside the wheel",
});

export const wheelsFields = Object.fromEntries(
  WHEELS.map((w) => [w, wheel.default(() => [0, 0, 0] as [number, number, number])]),
) as unknown as Record<Wheel, z.ZodType>;

export type Triple = [number, number, number];
export type CurveSet = Record<CurveChannel, ColourCurvePoint[]>;
export type HslValues = Record<HslBand, Triple>;
export type WheelValues = Record<Wheel, Triple>;

/** Colour depth as the evaluator hands it on: each part only when it changes anything. */
export interface DepthValues {
  curves?: CurveSet;
  hsl?: HslValues;
  wheels?: WheelValues;
}

const isZero = (t: readonly number[]) => t.every((v) => v === 0);

/** The parts of colour depth a clip's components set, leaving out those that change nothing. */
export function depthValues(components: {
  curves?: Partial<Record<CurveChannel, ColourCurvePoint[]>> | undefined;
  hsl?: Partial<Record<HslBand, Triple>> | undefined;
  wheels?: Partial<Record<Wheel, Triple>> | undefined;
}): DepthValues {
  const out: DepthValues = {};
  const curves = components.curves;
  if (curves) {
    const set = Object.fromEntries(
      CURVE_CHANNELS.map((c) => [c, (curves[c] ?? identity()).map((p) => [p[0], p[1]])]),
    ) as CurveSet;
    if (!CURVE_CHANNELS.every((c) => isIdentityCurve(set[c]))) out.curves = set;
  }
  const hsl = components.hsl;
  if (hsl) {
    const set = Object.fromEntries(
      HSL_BANDS.map((b) => [b, [...(hsl[b] ?? [0, 0, 0])] as Triple]),
    ) as HslValues;
    if (!HSL_BANDS.every((b) => isZero(set[b]))) out.hsl = set;
  }
  const wheels = components.wheels;
  if (wheels) {
    const set = Object.fromEntries(
      WHEELS.map((w) => [w, [...(wheels[w] ?? [0, 0, 0])] as Triple]),
    ) as WheelValues;
    if (!WHEELS.every((w) => isZero(set[w]))) out.wheels = set;
  }
  return out;
}

/** Clamps a keyed HSL band to -1..1. */
export const clampBand = (v: readonly number[]): Triple =>
  [0, 1, 2].map((i) => Math.min(1, Math.max(-1, v[i] ?? 0))) as Triple;

/** Clamps a keyed wheel: the point into the disc, the luminance to -1..1. */
export function clampWheel(v: readonly number[]): Triple {
  let x = v[0] ?? 0;
  let y = v[1] ?? 0;
  const r = Math.hypot(x, y);
  if (r > 1) {
    x /= r;
    y /= r;
  }
  return [x, y, Math.min(1, Math.max(-1, v[2] ?? 0))];
}

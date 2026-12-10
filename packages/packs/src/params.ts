// Parameter types (spec §7.2). Each has a Zod schema for its declaration in an item file, a
// default, a schema for the values a project stores, and a GLSL uniform the host binds.
//
// Stored values are what the control shows (the slider position, degrees, "#rrggbb"), never the
// shader value: shaping into shader values is the job of the item's `uniforms` expressions.

import { z } from "./zod";
import { nth } from "./util";

export const PARAM_TYPES = [
  "range",
  "toggle",
  "select",
  "color",
  "point",
  "angle",
  "curve",
  "gradient",
  "image",
] as const;
export type ParamType = (typeof PARAM_TYPES)[number];

export const PARAM_KEY_PATTERN = /^[a-z][a-zA-Z0-9]{0,31}$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const HEX_COLOR_ALPHA = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;
const LOCALE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

const Label = z
  .string()
  .trim()
  .min(1, "must not be empty")
  .max(60, "must be at most 60 characters");
const Finite = z.number().refine(Number.isFinite, "must be a finite number");
const Unit = z.string().min(1).max(8);

const common = {
  key: z
    .string()
    .regex(
      PARAM_KEY_PATTERN,
      "must be camelCase: a lowercase letter, then letters and digits (at most 32)",
    ),
  /** Required for keys outside the vocabulary; overrides the vocabulary label otherwise. */
  label: Label.optional(),
  /** Translations of `label`, by locale ("de", "pt-BR"). */
  labels: z
    .record(z.string().regex(LOCALE, "must be a locale such as de or pt-BR"), Label)
    .optional(),
  description: z.string().max(200).optional(),
  /** Inspector section the control sits in, in the item's own words. */
  group: Label.optional(),
};

export const ColorValue = z
  .string()
  .regex(HEX_COLOR_ALPHA, 'must be a colour such as "#ff8800" (or "#ff880080" with alpha)');
export const PointValue = z.tuple([Finite, Finite]);
export const CurvePoint = z.tuple([Finite, Finite]);
export const GradientStop = z.strictObject({
  at: z.number().min(0).max(1),
  color: ColorValue,
});

type Ctx = z.core.$RefinementCtx;
function issue(ctx: Ctx, path: (string | number)[], message: string): void {
  ctx.addIssue({ code: "custom", path, message });
}

const rangeParam = z
  .strictObject({
    ...common,
    type: z.literal("range"),
    min: Finite,
    max: Finite,
    default: Finite,
    /** Slider step. Values are not snapped to it; it only shapes the control. */
    step: z.number().positive().optional(),
    /** Read-out suffix: "%", "px", "×", "s". */
    unit: Unit.optional(),
  })
  .superRefine((p, ctx) => {
    if (!(p.min < p.max)) issue(ctx, ["max"], `must be greater than min (${p.min})`);
    else if (p.default < p.min || p.default > p.max)
      issue(ctx, ["default"], `must be within min and max (${p.min} to ${p.max})`);
    if (p.step !== undefined && p.min < p.max && p.step > p.max - p.min)
      issue(ctx, ["step"], `must not be larger than the range (${p.max - p.min})`);
  });

const toggleParam = z.strictObject({ ...common, type: z.literal("toggle"), default: z.boolean() });

const selectParam = z
  .strictObject({
    ...common,
    type: z.literal("select"),
    options: z
      .array(
        z.strictObject({
          value: z.string().regex(SLUG, "must be lowercase letters, digits and dashes"),
          label: Label,
          labels: common.labels,
        }),
      )
      .min(2, "must list at least two options")
      .max(64),
    default: z.string(),
  })
  .superRefine((p, ctx) => {
    const seen = new Set<string>();
    p.options.forEach((o, i) => {
      if (seen.has(o.value)) issue(ctx, ["options", i, "value"], `repeats "${o.value}"`);
      seen.add(o.value);
    });
    if (!seen.has(p.default))
      issue(ctx, ["default"], `must be one of the option values (${[...seen].join(", ")})`);
  });

const colorParam = z
  .strictObject({
    ...common,
    type: z.literal("color"),
    default: ColorValue,
    /** Whether the control offers transparency; "#rrggbbaa" defaults need it. */
    alpha: z.boolean().optional(),
  })
  .superRefine((p, ctx) => {
    if (!p.alpha && !HEX_COLOR.test(p.default))
      issue(ctx, ["default"], 'has an alpha part; set "alpha": true or use "#rrggbb"');
  });

/** A point is a fraction of the frame from its top-left corner; it may sit off the frame. */
const POINT_LIMIT = 4;
const pointParam = z
  .strictObject({
    ...common,
    type: z.literal("point"),
    default: PointValue,
    /** Whether the viewer offers to pick it by clicking the picture (default true). */
    pickable: z.boolean().optional(),
  })
  .superRefine((p, ctx) => {
    p.default.forEach((v, i) => {
      if (Math.abs(v) > POINT_LIMIT)
        issue(
          ctx,
          ["default", i],
          `must be within -${POINT_LIMIT} and ${POINT_LIMIT} (fractions of the frame)`,
        );
    });
  });

const angleParam = z
  .strictObject({
    ...common,
    type: z.literal("angle"),
    /** Degrees, clockwise. */
    default: Finite,
    min: Finite.optional(),
    max: Finite.optional(),
  })
  .superRefine((p, ctx) => {
    const min = p.min ?? -36000;
    const max = p.max ?? 36000;
    if (!(min < max)) issue(ctx, ["max"], `must be greater than min (${min})`);
    else if (p.default < min || p.default > max)
      issue(ctx, ["default"], `must be within ${min} and ${max} degrees`);
  });

const curveParam = z
  .strictObject({
    ...common,
    type: z.literal("curve"),
    /** Points [x, y]; x runs from 0 to 1 and strictly increases. */
    default: z.array(CurvePoint).min(2, "must have at least two points").max(32),
    /** Range of y; default 0 to 1. */
    min: Finite.optional(),
    max: Finite.optional(),
    /** "smooth" (monotone cubic, the default) or "linear". */
    interpolation: z.enum(["smooth", "linear"]).optional(),
  })
  .superRefine((p, ctx) => {
    const min = p.min ?? 0;
    const max = p.max ?? 1;
    if (!(min < max)) {
      issue(ctx, ["max"], `must be greater than min (${min})`);
      return;
    }
    const problem = curveProblem(p.default, min, max);
    if (problem) issue(ctx, ["default", ...problem.path], problem.message);
  });

const gradientParam = z
  .strictObject({
    ...common,
    type: z.literal("gradient"),
    default: z.array(GradientStop).min(2, "must have at least two stops").max(32),
  })
  .superRefine((p, ctx) => {
    const problem = gradientProblem(p.default);
    if (problem) issue(ctx, ["default", ...problem.path], problem.message);
  });

const imageParam = z.strictObject({
  ...common,
  type: z.literal("image"),
  /** An image file in the pack (PNG, JPEG or WebP), relative to the item file; none if absent. */
  default: z.string().optional(),
});

export const paramSchema = z.discriminatedUnion("type", [
  rangeParam,
  toggleParam,
  selectParam,
  colorParam,
  pointParam,
  angleParam,
  curveParam,
  gradientParam,
  imageParam,
]);

export type Param = z.output<typeof paramSchema>;
export type ParamOf<T extends ParamType> = Extract<Param, { type: T }>;

export type CurvePoints = readonly (readonly [number, number])[];
export type GradientStops = readonly { at: number; color: string }[];
export type ParamValue =
  number | boolean | string | readonly [number, number] | CurvePoints | GradientStops;

export function curveProblem(
  points: CurvePoints,
  min = 0,
  max = 1,
): { path: (string | number)[]; message: string } | null {
  if (points.length < 2) return { path: [], message: "must have at least two points" };
  if (nth(points, 0)[0] !== 0)
    return { path: [0, 0], message: "must be 0: the first point sits at x = 0" };
  if (nth(points, points.length - 1)[0] !== 1)
    return { path: [points.length - 1, 0], message: "must be 1: the last point sits at x = 1" };
  for (let i = 0; i < points.length; i++) {
    const [x, y] = nth(points, i);
    if (i > 0 && !(x > nth(points, i - 1)[0]))
      return { path: [i, 0], message: "must be greater than the previous point's x" };
    if (y < min || y > max) return { path: [i, 1], message: `must be within ${min} and ${max}` };
  }
  return null;
}

export function gradientProblem(
  stops: GradientStops,
): { path: (string | number)[]; message: string } | null {
  if (stops.length < 2) return { path: [], message: "must have at least two stops" };
  for (let i = 1; i < stops.length; i++) {
    if (nth(stops, i).at < nth(stops, i - 1).at)
      return { path: [i, "at"], message: "must not be less than the previous stop's position" };
  }
  return null;
}

/** The schema of a value a project stores for this parameter. */
export function paramValueSchema(param: Param): z.ZodType<ParamValue> {
  switch (param.type) {
    case "range":
      return Finite.min(param.min).max(param.max);
    case "angle":
      return Finite.min(param.min ?? -36000).max(param.max ?? 36000);
    case "toggle":
      return z.boolean();
    case "select": {
      const values = param.options.map((o) => o.value);
      return z.string().refine((v) => values.includes(v), `must be one of ${values.join(", ")}`);
    }
    case "color":
      return param.alpha
        ? ColorValue
        : z.string().regex(HEX_COLOR, 'must be a colour such as "#ff8800"');
    case "point":
      return PointValue.refine(
        (p) => p.every((v) => Math.abs(v) <= POINT_LIMIT),
        `must be within -${POINT_LIMIT} and ${POINT_LIMIT}`,
      );
    case "curve": {
      const min = param.min ?? 0;
      const max = param.max ?? 1;
      return z
        .array(CurvePoint)
        .max(32)
        .superRefine((points, ctx) => {
          const problem = curveProblem(points, min, max);
          if (problem) issue(ctx, problem.path, problem.message);
        });
    }
    case "gradient":
      return z
        .array(GradientStop)
        .max(32)
        .superRefine((stops, ctx) => {
          const problem = gradientProblem(stops);
          if (problem) issue(ctx, problem.path, problem.message);
        });
    case "image":
      return z.string();
  }
}

/** The value a parameter has before the user changes it. An image without a default is "". */
export function paramDefault(param: Param): ParamValue {
  return param.type === "image" ? (param.default ?? "") : param.default;
}

/** Parameter types whose values can be keyframed. */
export const ANIMATABLE_TYPES: readonly ParamType[] = ["range", "angle", "color", "point"];

/**
 * Parameter types expressions can read, and as what: range and angle as their stored number
 * (degrees for angles), toggle as 0 or 1, select as the option's index.
 */
export const EXPRESSION_TYPES: readonly ParamType[] = ["range", "angle", "toggle", "select"];

/** The number an expression sees for a parameter value, or undefined when it cannot read it. */
export function expressionValue(param: Param, value: ParamValue): number | undefined {
  switch (param.type) {
    case "range":
    case "angle":
      return value as number;
    case "toggle":
      return value ? 1 : 0;
    case "select":
      return Math.max(
        0,
        param.options.findIndex((o) => o.value === value),
      );
    default:
      return undefined;
  }
}

/** The GLSL declaration type of a parameter's uniform `p_<key>`. */
export function paramGlslType(type: ParamType): string {
  switch (type) {
    case "range":
    case "angle":
      return "float";
    case "toggle":
      return "bool";
    case "select":
      return "int";
    case "color":
      return "vec4";
    case "point":
      return "vec2";
    case "curve":
    case "gradient":
    case "image":
      return "sampler2D";
  }
}

export function paramUniform(key: string): string {
  return `p_${key}`;
}

// ---- Values for the shader ----
//
// How the host turns a stored value into the uniform's value:
//   range        the number
//   angle        radians (stored in degrees)
//   toggle       true or false
//   select       the option's index
//   color        straight RGBA in 0..1, display space (alpha 1 without an alpha part)
//   point        texture coordinates: x as stored, y = 1 - y (v_uv has its origin bottom-left)
//   curve        a 256×1 texture whose red channel at x holds the curve's y
//   gradient     a 256×1 RGBA texture of the gradient
//   image        the image's texture

export function colorToRgba(hex: string): [number, number, number, number] {
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
  return [n(1), n(3), n(5), hex.length === 9 ? n(7) : 1];
}

export function pointToUv(point: readonly [number, number]): [number, number] {
  return [point[0], 1 - point[1]];
}

/** Samples a curve at x (clamped to 0..1). */
export function evaluateCurve(
  points: CurvePoints,
  x: number,
  interpolation: "smooth" | "linear" = "smooth",
): number {
  const n = points.length;
  if (x <= nth(points, 0)[0]) return nth(points, 0)[1];
  if (x >= nth(points, n - 1)[0]) return nth(points, n - 1)[1];
  let i = 0;
  while (nth(points, i + 1)[0] < x) i++;
  const [x0, y0] = nth(points, i);
  const [x1, y1] = nth(points, i + 1);
  const h = x1 - x0;
  const t = (x - x0) / h;
  if (interpolation === "linear") return y0 + (y1 - y0) * t;
  const m0 = monotoneTangent(points, i);
  const m1 = monotoneTangent(points, i + 1);
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    (2 * t3 - 3 * t2 + 1) * y0 +
    (t3 - 2 * t2 + t) * h * m0 +
    (-2 * t3 + 3 * t2) * y1 +
    (t3 - t2) * h * m1
  );
}

/**
 * Tangent at point i, by the piecewise cubic Hermite rule (Fritsch and Carlson 1980; weights from
 * Fritsch and Butland 1984): a weighted harmonic mean of the neighbouring slopes, zero where the
 * curve turns, so the curve never overshoots its points.
 */
function monotoneTangent(points: CurvePoints, i: number): number {
  const n = points.length;
  const h = (k: number) => nth(points, k + 1)[0] - nth(points, k)[0];
  const slope = (k: number) => (nth(points, k + 1)[1] - nth(points, k)[1]) / h(k);
  if (i === 0) return slope(0);
  if (i === n - 1) return slope(n - 2);
  const a = slope(i - 1);
  const b = slope(i);
  if (a * b <= 0) return 0;
  const w1 = 2 * h(i) + h(i - 1);
  const w2 = h(i) + 2 * h(i - 1);
  return (w1 + w2) / (w1 / a + w2 / b);
}

/** Samples a gradient at x, mixing neighbouring stops in display space. Returns straight RGBA. */
export function evaluateGradient(
  stops: GradientStops,
  x: number,
): [number, number, number, number] {
  const first = nth(stops, 0);
  const last = nth(stops, stops.length - 1);
  if (x <= first.at) return colorToRgba(first.color);
  if (x >= last.at) return colorToRgba(last.color);
  let i = 0;
  while (nth(stops, i + 1).at < x) i++;
  const a = nth(stops, i);
  const b = nth(stops, i + 1);
  const t = b.at === a.at ? 1 : (x - a.at) / (b.at - a.at);
  const ca = colorToRgba(a.color);
  const cb = colorToRgba(b.color);
  return [0, 1, 2, 3].map((k) => nth(ca, k) + (nth(cb, k) - nth(ca, k)) * t) as [
    number,
    number,
    number,
    number,
  ];
}

/** Bakes a curve into the 256 values its texture holds. */
export function bakeCurve(
  points: CurvePoints,
  interpolation: "smooth" | "linear" = "smooth",
): Float32Array {
  const out = new Float32Array(256);
  for (let i = 0; i < 256; i++) out[i] = evaluateCurve(points, i / 255, interpolation);
  return out;
}

/** Bakes a gradient into the 256 RGBA texels its texture holds. */
export function bakeGradient(stops: GradientStops): Float32Array {
  const out = new Float32Array(256 * 4);
  for (let i = 0; i < 256; i++) out.set(evaluateGradient(stops, i / 255), i * 4);
  return out;
}

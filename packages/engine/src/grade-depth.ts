// Colour depth (S6.1-S6.3): curves, HSL by hue band and colour wheels, worked out on the CPU
// once per grade for the shader (grade-shader.ts) and written out again by the reference
// (reference.ts) from the same functions here. Pure. Display (sRGB-encoded) values, as the rest
// of the v1 grade (spec §10.1).
//
// Where they sit in the grade (docs/decisions/0034-colour-depth.md):
//   sharpen → LUT → white balance and exposure → **wheels** → tone curve → **curves** → **HSL**
//   → saturation and vibrance → vignette → grain.
// Wheels are a primary balance, so they come straight after white balance and exposure, before
// any shaping; the curves refine the adjust tone curve; HSL works on the hues the curves leave, and
// the global saturation comes last so it scales everything HSL did.

import { evaluateCurve } from "@renderly/packs";
import {
  HSL_BAND_HUES,
  HSL_BANDS,
  WHEELS,
  isIdentityCurve,
  type CurveSet,
  type HslValues,
  type WheelValues,
} from "@renderly/core";

type RGB = [number, number, number];

/** Rec. 709 luma weights on encoded values (as grade.ts LUMA). */
const LUMA: RGB = [0.2126, 0.7152, 0.0722];
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// --- curves (S6.1) ---

/** Entries per curve in the baked lookup texture (sampled linearly between). */
export const DEPTH_CURVE_SIZE = 1024;

/**
 * A curve at x: the monotone cubic through its points (Fritsch and Carlson; packs' curve
 * parameters use the same), so it never overshoots a point. Clamped to 0..1.
 */
export const curveValue = (points: readonly (readonly [number, number])[], x: number) =>
  clamp01(evaluateCurve(points as [number, number][], clamp01(x)));

/**
 * The four curves baked to one RGBA lookup: red, green and blue in R, G, B and luma in A, each
 * DEPTH_CURVE_SIZE samples over 0..1. Baked again only when a point changes (the plan is cached
 * by the grade's values).
 */
export function bakeCurves(curves: CurveSet): Float32Array {
  const out = new Float32Array(DEPTH_CURVE_SIZE * 4);
  const order = [curves.red, curves.green, curves.blue, curves.luma];
  for (let i = 0; i < DEPTH_CURVE_SIZE; i++) {
    const x = i / (DEPTH_CURVE_SIZE - 1);
    order.forEach((points, k) => {
      out[i * 4 + k] = isIdentityCurve(points) ? x : curveValue(points, x);
    });
  }
  return out;
}

/**
 * The curves applied to colour c: the luma curve moves Y' (Rec. 709) and keeps Cb and Cr (every
 * channel moves by the same amount), then the red, green and blue curves each map their channel.
 * `at(k, x)` reads curve k (0 red, 1 green, 2 blue, 3 luma) at x.
 */
export function applyCurves(c: RGB, at: (k: number, x: number) => number): RGB {
  const y = c[0] * LUMA[0] + c[1] * LUMA[1] + c[2] * LUMA[2];
  const shift = at(3, y) - y;
  return c.map((v, k) => at(k, clamp01(v + shift))) as RGB;
}

/** The exact curves (no baking), for the reference. */
export function curvesReference(c: RGB, curves: CurveSet): RGB {
  const order = [curves.red, curves.green, curves.blue, curves.luma];
  return applyCurves(c, (k, x) => curveValue(order[k] ?? [], x));
}

// --- HSL by hue band (S6.2) ---

/** Degrees a band's hue slider turns its hue at ±1. */
export const HSL_HUE_DEGREES = 30;
/** Lightness a band's lightness slider moves at ±1 (HSL lightness, 0..1), on saturated colour. */
export const HSL_LIGHTNESS = 0.25;
/** Chroma from which the lightness slider acts in full (it fades in from grey, whose hue is not defined). */
export const HSL_FULL_CHROMA = 0.25;

/** Band centres in degrees, in band order, closed with red again at 360. */
export const BAND_CENTRES = [...HSL_BANDS.map((b) => HSL_BAND_HUES[b]), 360];

/** Band values flattened: hue, saturation, lightness for each band in order (24 numbers). */
export function bandArray(hsl: HslValues): Float32Array {
  const out = new Float32Array(HSL_BANDS.length * 3);
  HSL_BANDS.forEach((band, i) => out.set(hsl[band], i * 3));
  return out;
}

/** Hexcone hue (degrees, 0..360), chroma and HSL lightness of colour c. */
export function hueChromaLightness(c: RGB): RGB {
  const [r, g, b] = c;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const chroma = max - min;
  let hue = 0;
  if (chroma > 0) {
    if (max === r) hue = 60 * ((((g - b) / chroma) % 6) + 6);
    else if (max === g) hue = 60 * ((b - r) / chroma + 2);
    else hue = 60 * ((r - g) / chroma + 4);
    hue %= 360;
  }
  return [hue, chroma, (max + min) / 2];
}

/** Colour from hexcone hue (degrees), chroma and HSL lightness. */
export function fromHueChromaLightness(hue: number, chroma: number, lightness: number): RGB {
  const h = (((hue % 360) + 360) % 360) / 60;
  const x = chroma * (1 - Math.abs((h % 2) - 1));
  const m = lightness - chroma / 2;
  const sector = Math.min(5, Math.floor(h));
  const [r, g, b]: RGB =
    sector === 0
      ? [chroma, x, 0]
      : sector === 1
        ? [x, chroma, 0]
        : sector === 2
          ? [0, chroma, x]
          : sector === 3
            ? [0, x, chroma]
            : sector === 4
              ? [x, 0, chroma]
              : [chroma, 0, x];
  return [clamp01(r + m), clamp01(g + m), clamp01(b + m)];
}

/**
 * The band adjustment at a hue: the two bands it lies between, weighted by a smoothstep of where
 * it lies (each band in full at its centre, nothing past its neighbours), so the weights sum to 1
 * and change smoothly: no edge between bands.
 */
export function bandAdjustment(bands: ArrayLike<number>, hue: number): RGB {
  const h = ((hue % 360) + 360) % 360;
  let i = 0;
  while (i < 7 && (BAND_CENTRES[i + 1] ?? 360) <= h) i++;
  const from = BAND_CENTRES[i] ?? 0;
  const to = BAND_CENTRES[i + 1] ?? 360;
  const s = smoothstep(0, 1, (h - from) / (to - from));
  const j = (i + 1) % 8;
  return [0, 1, 2].map(
    (k) => (bands[i * 3 + k] ?? 0) * (1 - s) + (bands[j * 3 + k] ?? 0) * s,
  ) as RGB;
}

/**
 * HSL by band on colour c: hue turned by up to HSL_HUE_DEGREES, chroma scaled by 1 + saturation
 * (0 makes grey, 2 doubles it), lightness moved by up to HSL_LIGHTNESS (fading in with chroma);
 * the chroma is then limited to what the new lightness can hold. Grey stays grey.
 */
export function hslReference(c: RGB, bands: ArrayLike<number>): RGB {
  const [hue, chroma, lightness] = hueChromaLightness(c);
  if (chroma <= 0) return c;
  const [dh, ds, dl] = bandAdjustment(bands, hue);
  const l = clamp01(lightness + dl * HSL_LIGHTNESS * smoothstep(0, HSL_FULL_CHROMA, chroma));
  const k = Math.min(chroma * (1 + ds), 2 * Math.min(l, 1 - l));
  return fromHueChromaLightness(hue + dh * HSL_HUE_DEGREES, Math.max(0, k), l);
}

// --- colour wheels (S6.3): the ASC CDL ---

/** Lift moves black by up to this at ±1 (white stays put). */
export const LIFT_RANGE = 0.25;
/** Offset moves every value by up to this at ±1. */
export const OFFSET_RANGE = 0.2;
/** One ASC CDL: per channel slope, offset and power. */
export interface Cdl {
  slope: RGB;
  offset: RGB;
  power: RGB;
}

export const IDENTITY_CDL: Cdl = { slope: [1, 1, 1], offset: [0, 0, 0], power: [1, 1, 1] };

/**
 * The colour a wheel's point pushes towards, per channel, with no change in luma: the hue at the
 * point's direction (red at the top, hues clockwise, as the wheel draws them: x right, y up),
 * fully saturated, minus its own luma, scaled so its largest channel is 1, times the point's
 * distance from the centre.
 */
export function wheelColour(x: number, y: number): RGB {
  const m = Math.min(1, Math.hypot(x, y));
  if (m === 0) return [0, 0, 0];
  const hue = (((90 - (Math.atan2(y, x) * 180) / Math.PI) % 360) + 360) % 360;
  const h = hue / 60;
  const full: RGB = [
    clamp01(Math.abs(h - 3) - 1),
    clamp01(2 - Math.abs(h - 2)),
    clamp01(2 - Math.abs(h - 4)),
  ];
  const luma = full[0] * LUMA[0] + full[1] * LUMA[1] + full[2] * LUMA[2];
  const d = full.map((v) => v - luma) as RGB;
  const peak = Math.max(...d.map(Math.abs));
  return d.map((v) => (v / peak) * m) as RGB;
}

/** A wheel's amount per channel: its colour plus its luminance slider (-2..2). */
export const wheelAmount = ([x, y, l]: readonly number[]): RGB =>
  wheelColour(x ?? 0, y ?? 0).map((v) => v + (l ?? 0)) as RGB;

/**
 * The four wheels as one ASC CDL per channel. Each wheel is a familiar operation on a value x
 * (0..1), in this order:
 *   lift L:    x(1 − L) + L          (black moves to L, white stays)
 *   gain G:    x · G                 (G = 2^a)
 *   offset O:  x + O
 *   gamma P:   clamp(x)^P            (P = 2^−a: a positive gamma brightens the middle)
 * which is exactly the CDL out = clamp(x · slope + offset)^power with
 *   slope = (1 − L) · G, offset = L · G + O, power = P.
 */
export function cdlFromWheels(wheels: WheelValues): Cdl {
  const [lift, gamma, gain, offset] = WHEELS.map((w) => wheelAmount(wheels[w]));
  const slope = [0, 0, 0] as RGB;
  const off = [0, 0, 0] as RGB;
  const power = [0, 0, 0] as RGB;
  for (let k = 0; k < 3; k++) {
    const L = Math.min(0.95, LIFT_RANGE * (lift?.[k] ?? 0));
    const G = 2 ** (gain?.[k] ?? 0);
    const O = OFFSET_RANGE * (offset?.[k] ?? 0);
    slope[k] = (1 - L) * G;
    off[k] = L * G + O;
    power[k] = 2 ** -(gamma?.[k] ?? 0);
  }
  return { slope, offset: off, power };
}

/** The ASC CDL (v1.2) slope, offset and power on colour c, clamped to 0..1 before the power. */
export function applyCdl(c: RGB, cdl: Cdl): RGB {
  return c.map((v, k) =>
    clamp01(Math.pow(clamp01(v * (cdl.slope[k] ?? 1) + (cdl.offset[k] ?? 0)), cdl.power[k] ?? 1)),
  ) as RGB;
}

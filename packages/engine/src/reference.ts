// The golden-frame reference: the compositor's result worked out on the CPU, from the same
// definitions but a separate implementation (plain loops, no shaders), so the two check each
// other. Images are RGBA floats, premultiplied, rows top first, values 0 to 1.
//
// It follows the GPU exactly where that matters: pixel centres at (i + 0.5) / size, bilinear
// sampling with edges clamped (as a linear-filtered render target samples), layers outside their
// rectangle (less the crop) not drawn, the background (a colour, or the bottom picture blurred to
// fill the frame) under everything, and each layer combined by its blend mode with the W3C
// "source over" rule. The blend formulas are written out again here, not shared with the shader.
// The grade (S2.6) is written out again too, stage by stage; only what the CPU works out once per
// grade (the white-balance matrix and the tone curve, grade.ts) is shared, and has tests of its
// own. So are the chroma key and the mask (S2.7, matte-shader.ts), in the same order: source →
// key → grade → mask → opacity → blend.
//
// Pack effects (S3.2) come between the grade and the mask: a clip with effects is first placed in
// the frame (keyed and graded), the effects run over that picture, then its mask, opacity and
// blend apply, as compositor.ts does. The reference has no shader runtime of its own: a test
// gives it each item's CPU version (`ReferenceEffect`).
//
// Transitions (S3.3): a layer with a transition draws its two clips whole (effects, mask and
// opacity, no blend) into pictures of their own, runs the transition's CPU version over them and
// puts the result over the composite with the clips' shared blend mode (normal otherwise), as
// compositor.ts does. `transitionReference` is the CPU version of the simple built-in transitions
// (crossfade, dip, wipe, slide), written from their definitions, not from their shaders.

import {
  applyMatrix,
  insidePlanes,
  outerScale,
  invertMatrix,
  MAX_MOTION_SAMPLES,
  placedMatrices,
  placedMatrix,
  scaledPlanes,
  transitionClock,
  type BackgroundSettings,
  type BlendMode,
  type EffectUse,
  type GraphShape,
  type GraphText,
  type KeyValues,
  type Mat3,
  type MaskValues,
  type Placement,
  type TransitionUse,
} from "@renderly/core";
import { edgeCoverage, ruleCoverage } from "@renderly/vector";
import { BLACK_BACKGROUND, BLUR_TAPS, blurPlan, fillZoom, hexColor } from "./blend";
import type { CutPair, Transform } from "./timeline";
import { LUMA, grainNoise, isNoGrade, planGrade, toEncoded, toLinear, type Grade } from "./grade";
import { applyCdl, bandArray, cdlFromWheels, curvesReference, hslReference } from "./grade-depth";
import type { LutData } from "./grade-shader";
import { gaussianWeights, invert, quadAt, RAMP_SIZE, type TextScene } from "./text-scene";
import { shapeSceneAt } from "./shape-layout";
import { gradientAt, type ShapeScene } from "./shape-scene";
import { coverScale } from "./background-image";
import { HEART_HALF, HEART_MIDDLE } from "./matte-shader";

export interface Image {
  width: number;
  height: number;
  /** RGBA, premultiplied, rows top first. */
  data: Float32Array;
}

/** Bilinear sample of `image` at texture coordinates (u, v) in 0..1, v down. */
export function sampleBilinear(
  image: Image,
  u: number,
  v: number,
): [number, number, number, number] {
  const { width, height, data } = image;
  const x = u * width - 0.5;
  const y = v * height - 0.5;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const clampX = (i: number) => Math.min(width - 1, Math.max(0, i));
  const clampY = (i: number) => Math.min(height - 1, Math.max(0, i));
  const at = (ix: number, iy: number, c: number) =>
    data[(clampY(iy) * width + clampX(ix)) * 4 + c] ?? 0;
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const top = at(x0, y0, c) * (1 - fx) + at(x0 + 1, y0, c) * fx;
    const bottom = at(x0, y0 + 1, c) * (1 - fx) + at(x0 + 1, y0 + 1, c) * fx;
    out[c] = top * (1 - fy) + bottom * fy;
  }
  return out;
}

/**
 * Where output pixel (px, py) samples layer `t` in a frame of `width` × `height`, as layer texture
 * coordinates (0..1, y down), or null when the pixel is outside the layer's picture less its crop.
 * `box` is the share of the layer the picture covers, per axis, about its centre.
 */
export function layerCoordinate(
  t: Transform,
  width: number,
  height: number,
  px: number,
  py: number,
  box: readonly [number, number] = [1, 1],
): [number, number] | null {
  const [u, v] = layerPosition(t, width, height, px, py);
  const [bx, by] = box;
  const left = 0.5 - bx / 2 + t.cropLeft * bx;
  const right = 0.5 + bx / 2 - t.cropRight * bx;
  const top = 0.5 - by / 2 + t.cropTop * by;
  const bottom = 0.5 + by / 2 - t.cropBottom * by;
  if (u < left || u > right || v < top || v > bottom) return null;
  return [u, v];
}

/** Where a layer whose matrix cannot be inverted (a scale of 0) samples: far outside it. */
const NOWHERE: Mat3 = [0, 0, 1e9, 0, 0, 1e9, 0, 0, 1];

/**
 * Frame pixels (from the top-left, y down) to layer pixels (from the layer's centre): the inverse
 * of core's `layerMatrix` (decision 0033), the one mapping the compositor's shader and this
 * reference both sample through.
 */
export function layerFromFrame(t: Transform, width: number, height: number): Mat3 {
  // The reference asks once or twice per pixel for the same layer: keep the last answer.
  if (last.t !== t || last.width !== width || last.height !== height)
    last = { t, width, height, m: invertMatrix(placedMatrix(t, width, height)) ?? NOWHERE };
  return last.m;
}
let last: { t: Transform | null; width: number; height: number; m: Mat3 } = {
  t: null,
  width: 0,
  height: 0,
  m: NOWHERE,
};

/**
 * Motion blur (decision 0039): frame pixels to layer pixels for each placement of a frame's
 * samples (core `motionMatrices`, inverted), as the compositor uploads them (`uSampleFromFrame`).
 */
export function sampleMatrices(
  placements: readonly Placement[],
  width: number,
  height: number,
  /** The layer's transform: inlined from a compound, its chain comes before each sample. */
  t: Pick<Transform, "nest"> = {},
): Mat3[] {
  return placedMatrices(t, placements.slice(0, MAX_MOTION_SAMPLES), width, height).map(
    (m) => invertMatrix(m) ?? NOWHERE,
  );
}

/**
 * The clip planes a layer tests (S7.2): its compounds' boxes, at the picture's size, less those of
 * the compounds an isolated ancestor's picture already clips by (`skip` numbers).
 */
export function layerPlanes(t: Transform, width: number, height: number, skip = 0): number[] {
  return scaledPlanes(t.nest, width, height).slice(skip);
}

/**
 * A layer's clip planes for a draw with `motion` (S7.4). When a camera's blur moves the compounds'
 * boxes, every sample has its own: the planes are then given in layer pixels (`perSample`), where a
 * box the layer sits still in is the same for all of them, and tested where each sample falls.
 * Else they are in frame pixels, tested once per pixel.
 */
export function layerClip(
  t: Transform,
  motion: readonly Placement[] | undefined,
  width: number,
  height: number,
  skip = 0,
): { planes: number[]; perSample: boolean } {
  const planes = layerPlanes(t, width, height, skip);
  const moved =
    planes.length > 0 &&
    (motion ?? []).some(
      (p) =>
        p.nest &&
        scaledPlanes(p.nest, width, height)
          .slice(skip)
          .some((v, i) => Math.abs(v - (planes[i] ?? 0)) > 1e-9),
    );
  if (!moved) return { planes, perSample: false };
  const m = placedMatrix(t, width, height);
  const out: number[] = [];
  for (let i = 0; i + 2 < planes.length; i += 3) {
    const [a, b, c] = [planes[i] ?? 0, planes[i + 1] ?? 0, planes[i + 2] ?? 0];
    out.push(a * m[0] + b * m[3], a * m[1] + b * m[4], a * m[2] + b * m[5] + c);
  }
  return { planes: out, perSample: true };
}

/** Where output pixel (px, py) falls in layer `t`, as layer texture coordinates, anywhere. */
export function layerPosition(
  t: Transform,
  width: number,
  height: number,
  px: number,
  py: number,
): [number, number] {
  const [lx, ly] = applyMatrix(layerFromFrame(t, width, height), px + 0.5, py + 0.5);
  return [lx / width + 0.5, ly / height + 0.5];
}

type RGB = [number, number, number];

const lum = ([r, g, b]: RGB) => 0.3 * r + 0.59 * g + 0.11 * b;

function clipColor(c: RGB): RGB {
  const l = lum(c);
  const n = Math.min(...c);
  const x = Math.max(...c);
  let out = c;
  if (n < 0) out = out.map((v) => l + ((v - l) * l) / (l - n)) as RGB;
  if (x > 1) out = out.map((v) => l + ((v - l) * (1 - l)) / (x - l)) as RGB;
  return out;
}

const setLum = (c: RGB, l: number): RGB => clipColor(c.map((v) => v + (l - lum(c))) as RGB);
const sat = (c: RGB) => Math.max(...c) - Math.min(...c);

/** Scales `c` so its saturation is `s`: the largest channel becomes s, the smallest 0. */
function setSat(c: RGB, s: number): RGB {
  const n = Math.min(...c);
  const x = Math.max(...c);
  return x > n ? (c.map((v) => ((v - n) * s) / (x - n)) as RGB) : [0, 0, 0];
}

/** W3C separable blend functions, backdrop `b` and source `s`, straight colour. */
const SEPARABLE: Partial<Record<BlendMode, (b: number, s: number) => number>> = {
  multiply: (b, s) => b * s,
  screen: (b, s) => b + s - b * s,
  // HardLight(Cs, Cb): multiply by 2b in the dark half, screen with 2b - 1 in the light half.
  overlay: (b, s) => (b <= 0.5 ? s * (2 * b) : s + (2 * b - 1) - s * (2 * b - 1)),
  softLight: (b, s) => {
    if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
    const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    return b + (2 * s - 1) * (d - b);
  },
  add: (b, s) => Math.min(1, b + s),
  darken: (b, s) => Math.min(b, s),
  lighten: (b, s) => Math.max(b, s),
  difference: (b, s) => Math.abs(b - s),
  colorDodge: (b, s) => (b === 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s))),
  colorBurn: (b, s) => (b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
};

/** The blend function B(Cb, Cs) for `mode`. */
export function blendReference(mode: BlendMode, b: RGB, s: RGB): RGB {
  switch (mode) {
    case "hue":
      return setLum(setSat(s, sat(b)), lum(b));
    case "saturation":
      return setLum(setSat(b, sat(s)), lum(b));
    case "color":
      return setLum(s, lum(b));
    case "luminosity":
      return setLum(b, lum(s));
    default: {
      const f = SEPARABLE[mode];
      return f ? (b.map((v, i) => f(v, s[i] ?? 0)) as RGB) : s;
    }
  }
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export interface ReferenceLayer {
  image: Image;
  transform: Transform;
  /** The share of the layer the picture covers (the uploader's fit); all of it when left out. */
  box?: readonly [number, number];
  /** An adjustment layer: grades what is below (`image` is not used). */
  adjustment?: boolean;
  /** The LUT the transform names, when it names one. */
  lut?: LutData;
  /** The grain's frame. */
  seed?: number;
  /** Time since the clip started, in flicks (its pack effects animate with it). */
  clipTime?: number;
  /**
   * A sticker (S3.10): the GPU draws the item at this time from its own picture; the reference
   * uses `image`, which must be that picture at the output size (premultiplied).
   */
  sticker?: { key: string; time: number };
  /**
   * A generator (S12.1): the GPU makes the picture from the item at this time; the reference uses
   * `image`, which must be that picture at the output size (premultiplied).
   */
  generator?: { use: EffectUse; time: number };
  /**
   * A text clip (S4.3): the GPU lays out and draws `text` at clip time `time` itself; the
   * reference draws `scene`, the same text's scene (text-scene.ts, built by the caller with the
   * same fonts), on the CPU (`textPicture`). `image` is not used.
   */
  text?: {
    text: GraphText;
    time: number;
    scene: TextScene | null;
    /** Its scene at each of `motion`'s placements, when a camera's blur moves it (S7.4). */
    samples?: readonly TextScene[];
  };
  /**
   * A shape clip (S10.3): both renderers build its scene (shape-layout.ts) and draw it in their
   * own way.
   */
  shape?: { shape: GraphShape; time: number };
  /**
   * A text mask (version 18): the scene of its words placed in the frame (mask-text.ts
   * `textMaskDraw`, built by the caller with the same fonts), whose alpha is the mask.
   */
  maskScene?: TextScene | null;
  /**
   * A transition from this layer's clip into `to` at timeline time `t` of its window (S3.3).
   * `to`'s own `transition` is ignored.
   */
  transition?: { to: ReferenceLayer; pair: CutPair; t: number };
  /** Motion blur (decision 0039): the placements of the frame's samples, averaged. */
  motion?: readonly Placement[];
  /**
   * A track matte (S7.5, decision 0042): `source` drawn whole (without its opacity or blend),
   * read by its alpha or luma, multiplies the clip before its opacity, with its several masks.
   */
  matte?: {
    source: ReferenceLayer;
    channel: "alpha" | "luma";
    invert: boolean;
    /** The source cannot be drawn now (offline): the clip is unmatted (golden frames give the
     * compositor no picture for it). */
    offline?: boolean;
  };
  /**
   * A compound drawn isolated (S7.2): its layers composited into a transparent picture of the
   * frame, which is then drawn as a clip already placed (`placed`), with the compound's effects,
   * mask, opacity and blend. `box` is its nested frame's share of its layer.
   */
  group?: { layers: ReferenceLayer[]; depth: number };
  /** A picture of the frame already placed (an isolated compound's): drawn 1:1. */
  placed?: Image;
  /** Numbers of the layer's clip planes an isolated ancestor already applies. */
  planeSkip?: number;
}

/**
 * The CPU version of a transition for the reference: the two clips' whole pictures (premultiplied,
 * output size) and the eased progress in, the result out; null when it has none.
 */
export type ReferenceTransition = (
  use: TransitionUse,
  progress: number,
  from: Image,
  to: Image,
) => Image | null;

const DIRECTIONS = ["left", "right", "up", "down"] as const;

/**
 * The simple built-in transitions on the CPU (builtin.transitions: crossfade, dip, wipe, slide),
 * from their definitions; null for any other item. Directions are those the pictures move in; v
 * runs down here (rows top first), so "up" is -v.
 */
export const transitionReference: ReferenceTransition = (use, progress, from, to) => {
  if (use.pack !== "builtin.transitions") return null;
  const { width, height } = from;
  const p = progress;
  const out = new Float32Array(width * height * 4);
  const at = (image: Image, o: number) => Array.from(image.data.subarray(o, o + 4));
  const mixed = (a: number[], b: number[], w: number) => a.map((v, c) => v + ((b[c] ?? 0) - v) * w);
  const param = (key: string, fallback: unknown) => use.params[key] ?? fallback;
  const direction = DIRECTIONS.indexOf(
    param("direction", use.item === "wipe" ? "right" : "left") as never,
  );
  // The direction in v-down coordinates.
  const [dx, dy] = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ][Math.max(0, direction)] as [number, number];
  for (let py = 0; py < height; py++)
    for (let px = 0; px < width; px++) {
      const o = (py * width + px) * 4;
      const u = (px + 0.5) / width;
      const v = (py + 0.5) / height;
      const a = at(from, o);
      const b = at(to, o);
      let c: number[];
      if (p <= 0) c = a;
      else if (p >= 1) c = b;
      else if (use.item === "crossfade") c = mixed(a, b, p);
      else if (use.item === "dip") {
        const [r, g, bl] = hexColor(String(param("color", "#000000")));
        const colour = [r, g, bl, 1];
        c = p < 0.5 ? mixed(a, colour, p * 2) : mixed(colour, b, p * 2 - 1);
      } else if (use.item === "wipe") {
        const d = (u - 0.5) * dx + (v - 0.5) * dy + 0.5;
        const soft = Math.max(Number(param("softness", 0.1)) * 0.25, 0.001);
        const edge = -soft + (1 + 2 * soft) * p;
        const k = clamp01((d - (edge - soft)) / (2 * soft));
        c = mixed(a, b, 1 - k * k * (3 - 2 * k));
      } else if (use.item === "slide") {
        const push = param("mode", "push") === "push";
        const inside = (x: number, y: number) => x >= 0 && x <= 1 && y >= 0 && y <= 1;
        const qa = push ? [u - dx * p, v - dy * p] : [u, v];
        const qb = [u + dx * (1 - p), v + dy * (1 - p)];
        const sa = inside(qa[0] ?? 0, qa[1] ?? 0)
          ? sampleBilinear(from, qa[0] ?? 0, qa[1] ?? 0)
          : [0, 0, 0, 0];
        const sb = inside(qb[0] ?? 0, qb[1] ?? 0)
          ? sampleBilinear(to, qb[0] ?? 0, qb[1] ?? 0)
          : [0, 0, 0, 0];
        c = sb.map((x, k) => x + (sa[k] ?? 0) * (1 - (sb[3] ?? 0)));
      } else return null;
      out.set(c, o);
    }
  return { width, height, data: out };
};

/**
 * The CPU version of a pack effect for the reference: `picture` (premultiplied, output size) in,
 * the effect's result out. `clipTime` is in flicks.
 */
export type ReferenceEffect = (
  use: EffectUse,
  picture: Image,
  clipTime: number,
  /** `u_layerScale`: the scale above the clip's own transform (core `outerScale`, S7.4). */
  layerScale: number,
) => Image;

/** Trilinear sample of a LUT at colour c (0..1), as a linear-filtered 3D texture does. */
function lutAt(lut: LutData, c: RGB): RGB {
  const n = lut.size;
  const at = c.map((v) => clamp01(v) * (n - 1));
  const i0 = at.map((v) => Math.min(n - 2, Math.floor(v)));
  const f = at.map((v, k) => v - (i0[k] ?? 0));
  const read = (r: number, g: number, b: number, k: number) =>
    lut.data[((b * n + g) * n + r) * 3 + k] ?? 0;
  const out: RGB = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    let sum = 0;
    for (let dz = 0; dz < 2; dz++)
      for (let dy = 0; dy < 2; dy++)
        for (let dx = 0; dx < 2; dx++) {
          const w =
            (dx ? (f[0] ?? 0) : 1 - (f[0] ?? 0)) *
            (dy ? (f[1] ?? 0) : 1 - (f[1] ?? 0)) *
            (dz ? (f[2] ?? 0) : 1 - (f[2] ?? 0));
          sum += w * read((i0[0] ?? 0) + dx, (i0[1] ?? 0) + dy, (i0[2] ?? 0) + dz, k);
        }
    out[k] = sum;
  }
  return out;
}

/** The tone curve at x, interpolated between its samples as the shader does. */
function curveAt(curve: Float32Array, x: number): number {
  const f = clamp01(x) * (curve.length - 1);
  const i = Math.floor(f);
  const a = curve[i] ?? 0;
  const b = curve[Math.min(i + 1, curve.length - 1)] ?? 0;
  return a + (b - a) * (f - i);
}

/** Plans by grade object: a frame grades every pixel with the same one (the plan bakes curves). */
const plans = new WeakMap<Grade, ReturnType<typeof planGrade>>();
const planOf = (grade: Grade) => {
  let plan = plans.get(grade);
  if (!plan) plans.set(grade, (plan = planGrade(grade)));
  return plan;
};

/** Every stage of the grade after sharpening, on straight colour (grade-shader.ts `gradeColor`). */
export function gradeReference(
  c: RGB,
  grade: Grade,
  lut: LutData | undefined,
  lutIntensity: number,
  pos: [number, number],
  aspect: number,
  pixel: [number, number],
  seed: number,
): RGB {
  const plan = planOf(grade);
  let v = c.map(clamp01) as RGB;
  if (lut && lutIntensity > 0) {
    const l = lutAt(lut, v);
    v = v.map((x, k) => x + ((l[k] ?? 0) - x) * lutIntensity) as RGB;
  }
  if (plan.balance) {
    const m = plan.balance;
    const [r0, g0, b0] = v.map(toLinear) as RGB;
    const row = (r: number) =>
      (m[r * 3] ?? 0) * r0 + (m[r * 3 + 1] ?? 0) * g0 + (m[r * 3 + 2] ?? 0) * b0;
    const out = [row(0), row(1), row(2)];
    v = out.map((x) => clamp01(toEncoded(Math.max(0, x)))) as RGB;
  }
  // Colour depth from the exact maths (grade-depth.ts): the wheels as the ASC CDL, the curves
  // evaluated on their points (not the baked table the shader reads), HSL by band.
  if (grade.wheels) v = applyCdl(v, cdlFromWheels(grade.wheels));
  if (plan.curve) {
    const curve = plan.curve;
    v = v.map((x) => curveAt(curve, x)) as RGB;
  }
  if (grade.curves) v = curvesReference(v, grade.curves);
  if (grade.hsl) v = hslReference(v, plan.hsl ?? bandArray(grade.hsl));
  if (grade.saturation !== 0 || grade.vibrance !== 0) {
    const luma = v[0] * LUMA[0] + v[1] * LUMA[1] + v[2] * LUMA[2];
    const s = Math.max(...v) - Math.min(...v);
    const k = (1 + grade.saturation) * (1 + grade.vibrance * (1 - s));
    v = v.map((x) => clamp01(luma + (x - luma) * k)) as RGB;
  }
  if (grade.vignette !== 0) {
    const dx = (pos[0] - 0.5) * aspect;
    const dy = pos[1] - 0.5;
    const r = Math.hypot(dx, dy) / Math.hypot(aspect * 0.5, 0.5);
    const t = clamp01((r - 0.4) / 0.6);
    const w = t * t * (3 - 2 * t) * 0.8;
    v = (
      grade.vignette > 0
        ? v.map((x) => x * (1 - grade.vignette * w))
        : v.map((x) => x + (1 - x) * -grade.vignette * w)
    ) as RGB;
  }
  if (grade.grain > 0) {
    const n = (grainNoise(pixel[0], pixel[1], seed) - 0.5) * grade.grain * 0.16;
    v = v.map((x) => x + n) as RGB;
  }
  return v.map(clamp01) as RGB;
}

/** A premultiplied sample, sharpened over its four neighbours (grade-shader.ts `sharpenedAt`). */
function sharpenedSample(image: Image, u: number, v: number, amount: number): number[] {
  const c = sampleBilinear(image, u, v);
  if (amount <= 0) return c;
  const tx = 1 / image.width;
  const ty = 1 / image.height;
  const n = [
    sampleBilinear(image, u + tx, v),
    sampleBilinear(image, u - tx, v),
    sampleBilinear(image, u, v + ty),
    sampleBilinear(image, u, v - ty),
  ];
  return c.map((x, k) =>
    Math.max(0, x + amount * 1.5 * (x - 0.25 * n.reduce((sum, s) => sum + (s[k] ?? 0), 0))),
  );
}

/** A premultiplied pixel graded (straight in between); unchanged when transparent. */
function gradePremultiplied(
  p: number[],
  layer: ReferenceLayer,
  pos: [number, number],
  aspect: number,
  pixel: [number, number],
): number[] {
  const a = p[3] ?? 0;
  if (a <= 0) return p;
  const t = layer.transform;
  const graded = gradeReference(
    [0, 1, 2].map((k) => (p[k] ?? 0) / a) as RGB,
    t.grade,
    t.lut ? layer.lut : undefined,
    t.lutIntensity,
    pos,
    aspect,
    pixel,
    layer.seed ?? 0,
  );
  return [graded[0] * a, graded[1] * a, graded[2] * a, a];
}

/** BT.709 Y'CbCr of straight colour c. */
function toYCbCr([r, g, b]: RGB): RGB {
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return [y, (b - y) / 1.8556, (r - y) / 1.5748];
}

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

/** How much the key goes by chroma alone: 1 for a saturated key, 0 for a grey one. */
const chromaWeight = (k: RGB) => smoothstep(0.04, 0.12, Math.hypot(k[1], k[2]));

/** The key's matte for one premultiplied sample: 0 keyed out, 1 kept. */
export function keyMatteReference(sample: readonly number[], key: KeyValues): number {
  const a = sample[3] ?? 0;
  const c = [0, 1, 2].map((i) => (a > 0 ? clamp01((sample[i] ?? 0) / a) : 0)) as RGB;
  const v = toYCbCr(c);
  const k = toYCbCr(hexColor(key.color) as RGB);
  const w = chromaWeight(k);
  const db = v[1] - k[1];
  const dr = v[2] - k[2];
  const dy = v[0] - k[0];
  const d = Math.sqrt(db * db + dr * dr + (1 - w) * dy * dy);
  const lo = key.tolerance * 0.5;
  const hi = lo + key.softness * 0.5 + 0.001;
  return clamp01((d - lo) / (hi - lo));
}

/**
 * The chroma key on a premultiplied colour sampled at (u, v) of `image`: the matte from the
 * source there (averaged over a 3 × 3 grid when smoothed), the spill taken out of the colour.
 */
function keyedSample(
  image: Image,
  u: number,
  v: number,
  color: readonly number[],
  key: KeyValues,
): number[] {
  let matte = 0;
  if (key.smoothing > 0) {
    const tx = (key.smoothing * 4) / image.width;
    const ty = (key.smoothing * 4) / image.height;
    for (let j = -1; j <= 1; j++)
      for (let i = -1; i <= 1; i++)
        matte += keyMatteReference(sampleBilinear(image, u + i * tx, v + j * ty), key);
    matte /= 9;
  } else {
    matte = keyMatteReference(sampleBilinear(image, u, v), key);
  }
  const a = color[3] ?? 0;
  if (a <= 0) return [0, 0, 0, 0];
  let c = [0, 1, 2].map((i) => clamp01((color[i] ?? 0) / a)) as RGB;
  const k = toYCbCr(hexColor(key.color) as RGB);
  const strength = key.spill * chromaWeight(k);
  if (strength > 0) {
    const length = Math.hypot(k[1], k[2]);
    const [dirB, dirR] = [k[1] / length, k[2] / length];
    let [y, cb, cr] = toYCbCr(c);
    const along = cb * dirB + cr * dirR;
    if (along > 0) {
      cb -= dirB * along * strength;
      cr -= dirR * along * strength;
    }
    const r = y + 1.5748 * cr;
    const b = y + 1.8556 * cb;
    y = (y - 0.2126 * r - 0.0722 * b) / 0.7152;
    c = [clamp01(r), clamp01(y), clamp01(b)];
  }
  const out = a * matte;
  return [c[0] * out, c[1] * out, c[2] * out, out];
}

/**
 * Signed distance (negative inside) to a star of `n` points in the unit box (y down): outer
 * corners at radius 1, one straight up, inner corners at radius `k`. A polygon is the star whose
 * inner corners sit on its edges (k = cos(π / n)).
 */
export function starDistance(x: number, y: number, n: number, k: number): number {
  const an = Math.PI / n;
  const len = Math.hypot(x, y);
  let qx = 0;
  let qy = 0;
  if (len > 0) {
    const t = Math.atan2(x, -y);
    const m = 2 * an;
    const bn = t - m * Math.floor(t / m) - an;
    qx = len * Math.cos(bn);
    qy = len * Math.abs(Math.sin(bn));
  }
  const ex = Math.cos(an) - k;
  const ey = Math.sin(an);
  const wx = qx - k;
  const wy = qy;
  const h = Math.min(1, Math.max(0, (wx * ex + wy * ey) / (ex * ex + ey * ey)));
  const d = Math.hypot(wx - ex * h, wy - ey * h);
  return ex * wy - ey * wx > 0 ? -d : d;
}

/** Signed distance to the heart filling the unit box (y down), in unit-box units. */
export function heartDistance(x: number, y: number): number {
  const hx = Math.abs(x) * HEART_HALF;
  const hy = HEART_MIDDLE - y * HEART_HALF;
  let d: number;
  if (hy + hx > 1) {
    d = Math.hypot(hx - 0.25, hy - 0.75) - Math.SQRT2 / 4;
  } else {
    const a = hx * hx + (hy - 1) * (hy - 1);
    const t = 0.5 * Math.max(hx + hy, 0);
    const b = (hx - t) * (hx - t) + (hy - t) * (hy - t);
    d = Math.sqrt(Math.min(a, b)) * Math.sign(hx - hy);
  }
  return d / HEART_HALF;
}

/**
 * The signed distance (picture pixels, negative inside) at `pos` in the fitted picture (0..1, y
 * down) of a picture `px` pixels in size to the mask's shape, moved out by `expand`. Not for text
 * masks (their coverage is a picture of their words).
 */
export function maskDistance(mask: MaskValues, pos: [number, number], px: [number, number]) {
  const x = (pos[0] - 0.5 - mask.x) * px[0];
  const y = (pos[1] - 0.5 - mask.y) * px[1];
  // Undo a clockwise turn (y down).
  const a = (mask.rotation * Math.PI) / 180;
  const qx = Math.cos(a) * x + Math.sin(a) * y;
  const qy = -Math.sin(a) * x + Math.cos(a) * y;
  const shorter = Math.min(px[0], px[1]);
  const hx = Math.max(0.001, (mask.width * px[0]) / 2);
  const hy = Math.max(0.001, (mask.height * px[1]) / 2);
  const half = Math.min(hx, hy);
  let d: number;
  switch (mask.shape) {
    case "rectangle": {
      const r = mask.radius * half;
      const ex = Math.abs(qx) - (hx - r);
      const ey = Math.abs(qy) - (hy - r);
      d = Math.hypot(Math.max(ex, 0), Math.max(ey, 0)) + Math.min(Math.max(ex, ey), 0) - r;
      break;
    }
    case "ellipse": {
      const k0 = Math.hypot(qx / hx, qy / hy);
      const k1 = Math.hypot(qx / (hx * hx), qy / (hy * hy));
      d = k1 > 0 ? (k0 * (k0 - 1)) / k1 : -half;
      break;
    }
    case "linear":
      d = -qy;
      break;
    case "circle":
      // Round in pixels: the diameter is `width` of the shorter side.
      d = Math.hypot(qx, qy) - Math.max(0.001, (mask.width * shorter) / 2);
      break;
    case "star":
      d = starDistance(qx / hx, qy / hy, mask.points, mask.inner) * half;
      break;
    case "heart":
      d = heartDistance(qx / hx, qy / hy) * half;
      break;
    case "polygon":
      d = starDistance(qx / hx, qy / hy, mask.points, Math.cos(Math.PI / mask.points)) * half;
      break;
    default:
      // A band along the line (mirror); text masks have no distance.
      d = Math.abs(qy) - hy;
  }
  return d - mask.expand * shorter;
}

/**
 * The mask's coverage (0..1) at `pos` in the fitted picture (0..1, y down) of a picture `px`
 * pixels in size: a signed distance to the shape, moved out by `expand`, across a smooth edge
 * `feather` wide (at least one pixel). A text mask's coverage is `text`, the alpha of its words'
 * picture at this point.
 */
export function maskReference(
  mask: MaskValues,
  pos: [number, number],
  px: [number, number],
  text = 0,
) {
  let m: number;
  if (mask.shape === "text") m = text;
  else {
    const width = Math.max(mask.feather * Math.min(px[0], px[1]), 1);
    m = smoothstep(0, 1, 0.5 - maskDistance(mask, pos, px) / width);
  }
  return mask.invert ? 1 - m : m;
}

/** How far `pos` is outside the picture's cropped rectangle, in picture pixels (negative in). */
function cropDistance(
  pos: [number, number],
  px: [number, number],
  crop: readonly [number, number, number, number],
): number {
  const [left, top, right, bottom] = crop;
  const ex = Math.abs((pos[0] - (left + 1 - right) / 2) * px[0]) - ((1 - right - left) / 2) * px[0];
  const ey = Math.abs((pos[1] - (top + 1 - bottom) / 2) * px[1]) - ((1 - bottom - top) / 2) * px[1];
  return Math.hypot(Math.max(ex, 0), Math.max(ey, 0)) + Math.min(Math.max(ex, ey), 0);
}

/**
 * A premultiplied colour with the mask applied, the mask's shadow under it and its stroke over it
 * (matte-shader.ts `masked`): `crop` is the picture's (left, top, right, bottom), `text` a text
 * mask's coverage at this point.
 */
export function maskedReference(
  color: readonly number[],
  mask: MaskValues,
  pos: [number, number],
  px: [number, number],
  crop: readonly [number, number, number, number],
  text = 0,
): number[] {
  const m = maskReference(mask, pos, px, text);
  let out = [0, 1, 2, 3].map((c) => (color[c] ?? 0) * m);
  if (mask.shape === "text") return out;
  const shorter = Math.min(px[0], px[1]);
  if (mask.shadowOpacity > 0) {
    const at: [number, number] = [
      pos[0] - (mask.shadowX * shorter) / px[0],
      pos[1] - (mask.shadowY * shorter) / px[1],
    ];
    const width = Math.max(Math.max(mask.feather, mask.shadowBlur) * shorter, 1);
    let s = smoothstep(0, 1, 0.5 - maskDistance(mask, at, px) / width);
    if (mask.invert) s = 1 - s;
    s *= smoothstep(0, 1, 0.5 - cropDistance(at, px, crop) / width);
    const a = s * mask.shadowOpacity;
    const [r, g, b] = hexColor(mask.shadowColor);
    const under = 1 - (out[3] ?? 0);
    out = [r * a, g * a, b * a, a].map((v, c) => (out[c] ?? 0) + v * under);
  }
  if (mask.strokeWidth > 0) {
    const d = maskDistance(mask, pos, px);
    let s = smoothstep(0, 1, 0.5 - (Math.abs(d) - mask.strokeWidth * shorter * 0.5));
    s *= smoothstep(0, 1, 0.5 - cropDistance(pos, px, crop));
    const [r, g, b] = hexColor(mask.strokeColor);
    out = [r, g, b, 1].map((v, c) => v * s + (out[c] ?? 0) * (1 - s));
  }
  return out;
}

const graded = (layer: ReferenceLayer) =>
  !isNoGrade(layer.transform.grade) ||
  (layer.transform.lut !== "" && layer.lut !== undefined && layer.transform.lutIntensity > 0);

/** The bottom picture magnified to cover the frame, shrunk, blurred and scaled up again. */
function blurredFill(width: number, height: number, layer: ReferenceLayer, amount: number): Image {
  const plan = blurPlan(width, height, amount);
  const { width: w, height: h, weights } = plan;
  const box = layer.box ?? [1, 1];
  const zoom = fillZoom(box);
  // Samples stay a texel inside the picture, so its edge never mixes in the empty bars.
  const inside = (c: number, share: number, size: number) =>
    Math.min(0.5 + share / 2 - 1 / size, Math.max(0.5 - share / 2 + 1 / size, c));
  let small = new Float32Array(w * h * 4);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const sum = [0, 0, 0];
      for (let b = 0; b < BLUR_TAPS; b++)
        for (let a = 0; a < BLUR_TAPS; a++) {
          const u = (i + (a + 0.5) / BLUR_TAPS) / w;
          const v = (j + (b + 0.5) / BLUR_TAPS) / h;
          const c = sampleBilinear(
            layer.image,
            inside(0.5 + (u - 0.5) / zoom, box[0], layer.image.width),
            inside(0.5 + (v - 0.5) / zoom, box[1], layer.image.height),
          );
          for (let k = 0; k < 3; k++) sum[k] = (sum[k] ?? 0) + (c[k] ?? 0);
        }
      const o = (j * w + i) * 4;
      for (let k = 0; k < 3; k++) small[o + k] = (sum[k] ?? 0) / (BLUR_TAPS * BLUR_TAPS);
      small[o + 3] = 1;
    }
  const radius = weights.length - 1;
  for (const [dx, dy] of [
    [1, 0],
    [0, 1],
  ] as const) {
    const next = new Float32Array(small.length);
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const o = (j * w + i) * 4;
        for (let k = -radius; k <= radius; k++) {
          const x = Math.min(w - 1, Math.max(0, i + dx * k));
          const y = Math.min(h - 1, Math.max(0, j + dy * k));
          const weight = weights[Math.abs(k)] ?? 0;
          const from = (y * w + x) * 4;
          for (let c = 0; c < 3; c++)
            next[o + c] = (next[o + c] ?? 0) + (small[from + c] ?? 0) * weight;
        }
        next[o + 3] = 1;
      }
    small = next;
  }
  const blurred: Image = { width: w, height: h, data: small };
  const data = new Float32Array(width * height * 4);
  for (let py = 0; py < height; py++)
    for (let px = 0; px < width; px++) {
      const c = sampleBilinear(blurred, (px + 0.5) / width, (py + 0.5) / height);
      const o = (py * width + px) * 4;
      data.set([c[0], c[1], c[2], 1], o);
    }
  return { width, height, data };
}

/** A picture magnified to cover the frame, over `color` by its alpha (straight RGBA in). */
function pictureFill(width: number, height: number, picture: Image, color: string): Float32Array {
  const [sx, sy] = coverScale({ width, height }, picture);
  const [r, g, b] = hexColor(color);
  const data = new Float32Array(width * height * 4);
  for (let py = 0; py < height; py++)
    for (let px = 0; px < width; px++) {
      const c = sampleBilinear(
        picture,
        0.5 + ((px + 0.5) / width - 0.5) * sx,
        0.5 + ((py + 0.5) / height - 0.5) * sy,
      );
      const a = c[3];
      data.set(
        [c[0] * a + r * (1 - a), c[1] * a + g * (1 - a), c[2] * a + b * (1 - a), 1],
        (py * width + px) * 4,
      );
    }
  return data;
}

/** Runs a layer's pack effects over `picture` with `effect`; the picture itself without any. */
function withEffects(
  layer: ReferenceLayer,
  picture: Image,
  effect: ReferenceEffect | undefined,
): Image {
  let out = picture;
  const scale = layer.adjustment ? 1 : outerScale(layer.transform, picture.width, picture.height);
  if (effect)
    for (const use of layer.transform.effects) out = effect(use, out, layer.clipTime ?? 0, scale);
  return out;
}

/** Composites `layers` (bottom first) over the background, as the compositor does. */
export function referenceComposite(
  width: number,
  height: number,
  layers: readonly ReferenceLayer[],
  background: BackgroundSettings = BLACK_BACKGROUND,
  /** CPU versions of the pack effects the layers use. */
  effect?: ReferenceEffect,
  /** CPU versions of the transitions the layers use. */
  transition: ReferenceTransition = transitionReference,
  /** A picture background's picture: straight RGBA, rows top first (version 18). */
  backgroundImage?: Image,
): Image {
  const bottom = layers[0];
  let data: Float32Array;
  if (background.kind === "blur" && bottom) {
    data = blurredFill(width, height, bottom, background.blur).data;
  } else if (background.kind === "image" && backgroundImage) {
    data = pictureFill(width, height, backgroundImage, background.color);
  } else {
    data = new Float32Array(width * height * 4);
    const [r, g, b] = hexColor(background.color);
    for (let o = 0; o < data.length; o += 4) data.set([r, g, b, 1], o);
  }
  compositeOnto(data, width, height, layers, effect, transition);
  return { width, height, data };
}

/** Composites `layers` (bottom first) over `data`, as the compositor does. */
function compositeOnto(
  data: Float32Array,
  width: number,
  height: number,
  layers: readonly ReferenceLayer[],
  effect: ReferenceEffect | undefined,
  transition: ReferenceTransition,
): void {
  for (const layer of layers) {
    if (layer.group) {
      // An isolated compound (S7.2): its layers into a transparent picture, clipped only by the
      // planes of compounds inside it, then that picture placed as it is.
      const skip = 12 * (layer.group.depth + 1);
      const picture = new Float32Array(width * height * 4);
      compositeOnto(
        picture,
        width,
        height,
        layer.group.layers.map((l) => ({ ...l, planeSkip: Math.max(l.planeSkip ?? 0, skip) })),
        effect,
        transition,
      );
      drawLayer(
        data,
        width,
        height,
        { ...layer, placed: { width, height, data: picture } },
        effect,
      );
      continue;
    }
    const { transform } = layer;
    if (layer.transition && !layer.adjustment) {
      const tr = layer.transition;
      const whole = (l: ReferenceLayer): Image => {
        const picture = new Float32Array(width * height * 4);
        drawLayer(
          picture,
          width,
          height,
          { ...l, transform: { ...l.transform, blend: "normal" } },
          effect,
        );
        return { width, height, data: picture };
      };
      const { progress } = transitionClock(tr.pair, tr.pair.use, tr.t);
      const from = whole(layer);
      const to = whole(tr.to);
      const result = transition(tr.pair.use, progress, from, to) ?? (progress < 0.5 ? from : to);
      const mode = transform.blend === tr.to.transform.blend ? transform.blend : "normal";
      for (let o = 0; o < data.length; o += 4)
        combine(data, o, Array.from(result.data.subarray(o, o + 4)), mode);
      continue;
    }
    if (transform.opacity <= 0) continue;
    if (layer.adjustment) {
      const effects = effect !== undefined && transform.effects.length > 0;
      if (!graded(layer) && !effects) continue;
      const below: Image = { width, height, data: data.slice() };
      const result = new Float32Array(below.data);
      if (graded(layer))
        for (let py = 0; py < height; py++)
          for (let px = 0; px < width; px++) {
            const o = (py * width + px) * 4;
            const u = (px + 0.5) / width;
            const v = (py + 0.5) / height;
            const b = sharpenedSample(below, u, v, transform.grade.sharpen);
            if ((b[3] ?? 0) <= 0) continue;
            // The pass's pixel position counts rows from the bottom, as gl_FragCoord does.
            const g = gradePremultiplied(b, layer, [u, v], width / height, [px, height - 1 - py]);
            for (let c = 0; c < 4; c++) result[o + c] = g[c] ?? 0;
          }
      const after = withEffects(layer, { width, height, data: result }, effect);
      for (let o = 0; o < data.length; o++)
        data[o] =
          (below.data[o] ?? 0) + ((after.data[o] ?? 0) - (below.data[o] ?? 0)) * transform.opacity;
      continue;
    }
    drawLayer(data, width, height, layer, effect);
  }
}

/**
 * A clip's coverage in the frame (S7.5), as the compositor's cover passes work it out: its
 * several masks combined in order (add the larger, subtract `c × (1 − m)`, intersect the smaller;
 * the first one's mode ignored; shapes only), times its track matte. Null without either.
 */
function coverageOf(
  width: number,
  height: number,
  layer: ReferenceLayer,
  effect: ReferenceEffect | undefined,
): Float32Array | null {
  const { transform, box } = layer;
  const masks = transform.masks ?? [];
  const matte = layer.matte?.offline ? undefined : layer.matte;
  if (masks.length === 0 && !matte) return null;
  const share = box ?? [1, 1];
  const size: [number, number] = [share[0] * width, share[1] * height];
  const cover = new Float32Array(width * height).fill(1);
  if (masks.length > 0)
    for (let py = 0; py < height; py++)
      for (let px = 0; px < width; px++) {
        const at = layerPosition(transform, width, height, px, py);
        const pos: [number, number] = [
          (at[0] - (0.5 - 0.5 * share[0])) / share[0],
          (at[1] - (0.5 - 0.5 * share[1])) / share[1],
        ];
        let c = 0;
        masks.forEach((use, i) => {
          const m = maskReference(use.values, pos, size, 0);
          c =
            i === 0 || use.mode === "add"
              ? Math.max(c, m)
              : use.mode === "subtract"
                ? c * (1 - m)
                : Math.min(c, m);
        });
        cover[py * width + px] = c;
      }
  if (matte) {
    const source = matte.source;
    const picture = source.shape
      ? placedInk(source, width, height).data
      : source.text
        ? source.text.scene
          ? placedInk(source, width, height).data
          : null
        : new Float32Array(width * height * 4);
    if (picture && !source.text && !source.shape)
      drawLayer(
        picture,
        width,
        height,
        { ...source, transform: { ...source.transform, opacity: 1, blend: "normal" } },
        effect,
      );
    // A source that cannot be drawn leaves the clip unmatted (decision 0042).
    if (picture)
      for (let i = 0; i < width * height; i++) {
        const o = i * 4;
        const luma =
          0.2126 * (picture[o] ?? 0) +
          0.7152 * (picture[o + 1] ?? 0) +
          0.0722 * (picture[o + 2] ?? 0);
        let m = clamp01(matte.channel === "luma" ? luma : (picture[o + 3] ?? 0));
        if (matte.invert) m = 1 - m;
        cover[i] = (cover[i] ?? 1) * m;
      }
  }
  return cover;
}

/** Puts one clip's layer over `data` (a frame of `width` × `height`), as the compositor does. */
function drawLayer(
  data: Float32Array,
  width: number,
  height: number,
  layer: ReferenceLayer,
  effect: ReferenceEffect | undefined,
): void {
  const { image, transform, box } = layer;
  if (transform.opacity <= 0) return;
  const cover = coverageOf(width, height, layer, effect);
  const grading = graded(layer);
  const share = box ?? [1, 1];
  const size: [number, number] = [share[0] * width, share[1] * height];
  const crop = [
    transform.cropLeft,
    transform.cropTop,
    transform.cropRight,
    transform.cropBottom,
  ] as const;
  // A text mask's words, drawn placed in the frame (version 18).
  const words =
    transform.mask?.shape === "text" && layer.maskScene
      ? textPicture(layer.maskScene, width, height)
      : null;
  const mask = (sampled: number[], pos: [number, number], o: number) =>
    transform.mask
      ? maskedReference(sampled, transform.mask, pos, size, crop, words?.data[o + 3] ?? 0)
      : sampled;
  // A clip with effects: placed in the frame (keyed and graded), then through its effects. A
  // text clip: its text drawn placed in the frame, then through its effects.
  if (layer.text && !layer.text.scene) return;
  const { planes, perSample } = layerClip(
    transform,
    layer.motion,
    width,
    height,
    layer.planeSkip ?? 0,
  );
  const processed = layer.placed
    ? withEffects(layer, layer.placed, effect)
    : layer.text?.scene || layer.shape
      ? withEffects(layer, placedInk(layer, width, height), effect)
      : effect !== undefined && transform.effects.length > 0
        ? withEffects(layer, placedPicture(width, height, layer), effect)
        : null;
  // Motion blur: one inverse matrix per sample (one, the frame's own placement, without blur).
  const samples = layer.motion
    ? sampleMatrices(layer.motion, width, height, transform)
    : [layerFromFrame(transform, width, height)];
  for (let py = 0; py < height; py++)
    for (let px = 0; px < width; px++) {
      const o = (py * width + px) * 4;
      if (!insideAny(planes, perSample, samples, px, py)) continue;
      if (processed) {
        const at = layerPosition(transform, width, height, px, py);
        const pos: [number, number] = [
          (at[0] - (0.5 - 0.5 * share[0])) / share[0],
          (at[1] - (0.5 - 0.5 * share[1])) / share[1],
        ];
        const sampled = mask(Array.from(processed.data.subarray(o, o + 4)), pos, o);
        const c = cover ? (cover[o / 4] ?? 1) : 1;
        combine(
          data,
          o,
          sampled.map((v) => v * c * transform.opacity),
          transform.blend,
        );
        continue;
      }
      const sum = [0, 0, 0, 0];
      let hit = false;
      for (const m of samples) {
        if (perSample && !insidePlanes(planes, ...applyMatrix(m, px + 0.5, py + 0.5))) continue;
        const at = throughMatrix(m, width, height, px, py);
        const pos: [number, number] = [
          (at[0] - (0.5 - 0.5 * share[0])) / share[0],
          (at[1] - (0.5 - 0.5 * share[1])) / share[1],
        ];
        const uv = insideCrop(at, transform, share);
        // Outside the picture only a mask's stroke and shadow can draw.
        if (!uv && !transform.mask) continue;
        let sampled: number[] = [0, 0, 0, 0];
        if (uv) {
          sampled = grading
            ? sharpenedSample(image, uv[0], uv[1], transform.grade.sharpen)
            : sampleBilinear(image, uv[0], uv[1]);
          if (transform.key) sampled = keyedSample(image, uv[0], uv[1], sampled, transform.key);
          if (grading)
            sampled = gradePremultiplied(
              sampled,
              layer,
              pos,
              (share[0] * width) / (share[1] * height),
              // The output pixel, rows from the bottom as gl_FragCoord counts them.
              [px, height - 1 - py],
            );
        }
        sampled = mask(sampled, pos, o);
        if (!uv && (sampled[3] ?? 0) <= 0) continue;
        hit = true;
        for (let c = 0; c < 4; c++) sum[c] = (sum[c] ?? 0) + (sampled[c] ?? 0);
      }
      if (!hit) continue;
      const c = cover ? (cover[o / 4] ?? 1) : 1;
      combine(
        data,
        o,
        sum.map((v) => (v / samples.length) * c * transform.opacity),
        transform.blend,
      );
    }
}

/** True when pixel (px, py) passes the clip planes (`layerClip`), at any sample when each has its own. */
const insideAny = (
  planes: readonly number[],
  perSample: boolean,
  samples: readonly Mat3[],
  px: number,
  py: number,
) =>
  planes.length === 0 ||
  (perSample
    ? samples.some((m) => insidePlanes(planes, ...applyMatrix(m, px + 0.5, py + 0.5)))
    : insidePlanes(planes, px + 0.5, py + 0.5));

/**
 * A text's or a shape's picture of the frame: its scene, or the mean of its scenes at the motion
 * blur samples (S5.6, S7.4), each clipped by its own compounds' boxes.
 */
function placedInk(layer: ReferenceLayer, width: number, height: number): Image {
  const { text, shape } = layer;
  const picture = (at: Transform, scene?: TextScene | null) =>
    shape
      ? shapePicture(shapeSceneAt(shape.shape, shape.time, at, { width, height }), width, height)
      : textPicture(scene as TextScene, width, height);
  const motion = shape || text?.samples?.length ? layer.motion : undefined;
  if (!motion) return picture(layer.transform, text?.scene);
  const data = new Float32Array(width * height * 4);
  motion.forEach((p, i) => {
    const sample = picture({ ...layer.transform, ...p }, text?.samples?.[i]).data;
    const nest = p.nest ?? layer.transform.nest;
    const planes = scaledPlanes(nest, width, height).slice(layer.planeSkip ?? 0);
    for (let p = 0; p < width * height; p++) {
      if (!insideAny(planes, false, [], p % width, Math.floor(p / width))) continue;
      for (let c = p * 4; c < p * 4 + 4; c++)
        data[c] = (data[c] ?? 0) + (sample[c] ?? 0) / motion.length;
    }
  });
  return { width, height, data };
}

/** Where output pixel (px, py) falls through `m` (frame to layer pixels), as layer coordinates. */
function throughMatrix(
  m: Mat3,
  width: number,
  height: number,
  px: number,
  py: number,
): [number, number] {
  const [lx, ly] = applyMatrix(m, px + 0.5, py + 0.5);
  return [lx / width + 0.5, ly / height + 0.5];
}

/** Layer coordinates `at` when inside the picture's box less the crop, else null. */
function insideCrop(
  at: [number, number],
  t: Transform,
  [bx, by]: readonly [number, number],
): [number, number] | null {
  const [u, v] = at;
  const left = 0.5 - bx / 2 + t.cropLeft * bx;
  const right = 0.5 + bx / 2 - t.cropRight * bx;
  const top = 0.5 - by / 2 + t.cropTop * by;
  const bottom = 0.5 + by / 2 - t.cropBottom * by;
  return u < left || u > right || v < top || v > bottom ? null : at;
}

/** Puts premultiplied `s` over the composite at offset `o` with `mode`. */
function combine(data: Float32Array, o: number, s: number[], mode: BlendMode): void {
  const sa = s[3] ?? 0;
  const ba = data[o + 3] ?? 0;
  if (mode === "normal") {
    for (let c = 0; c < 4; c++) data[o + c] = (s[c] ?? 0) + (data[o + c] ?? 0) * (1 - sa);
    return;
  }
  if (sa <= 0) return;
  const cs = [0, 1, 2].map((c) => clamp01((s[c] ?? 0) / sa)) as RGB;
  const cb = [0, 1, 2].map((c) => (ba > 0 ? clamp01((data[o + c] ?? 0) / ba) : 0)) as RGB;
  const mixed = blendReference(mode, cb, cs);
  for (let c = 0; c < 3; c++)
    data[o + c] =
      (s[c] ?? 0) * (1 - ba) + (data[o + c] ?? 0) * (1 - sa) + sa * ba * (mixed[c] ?? 0);
  data[o + 3] = sa + ba * (1 - sa);
}

/**
 * A clip as it sits in the frame, keyed and graded (and averaged over its motion blur samples),
 * transparent elsewhere: what effects read.
 */
function placedPicture(width: number, height: number, layer: ReferenceLayer): Image {
  const { image, transform, box } = layer;
  const share = box ?? [1, 1];
  const grading = graded(layer);
  const data = new Float32Array(width * height * 4);
  const samples = layer.motion
    ? sampleMatrices(layer.motion, width, height, transform)
    : [layerFromFrame(transform, width, height)];
  const { planes, perSample } = layerClip(
    transform,
    layer.motion,
    width,
    height,
    layer.planeSkip ?? 0,
  );
  for (let py = 0; py < height; py++)
    for (let px = 0; px < width; px++) {
      if (!insideAny(planes, perSample, samples, px, py)) continue;
      const sum = [0, 0, 0, 0];
      let hit = false;
      for (const m of samples) {
        if (perSample && !insidePlanes(planes, ...applyMatrix(m, px + 0.5, py + 0.5))) continue;
        const uv = insideCrop(throughMatrix(m, width, height, px, py), transform, share);
        if (!uv) continue;
        hit = true;
        let sampled = grading
          ? sharpenedSample(image, uv[0], uv[1], transform.grade.sharpen)
          : sampleBilinear(image, uv[0], uv[1]);
        if (transform.key) sampled = keyedSample(image, uv[0], uv[1], sampled, transform.key);
        const pos: [number, number] = [
          (uv[0] - (0.5 - 0.5 * share[0])) / share[0],
          (uv[1] - (0.5 - 0.5 * share[1])) / share[1],
        ];
        if (grading)
          sampled = gradePremultiplied(
            sampled,
            layer,
            pos,
            (share[0] * width) / (share[1] * height),
            [px, height - 1 - py],
          );
        for (let c = 0; c < 4; c++) sum[c] = (sum[c] ?? 0) + (sampled[c] ?? 0);
      }
      if (hit)
        data.set(
          sum.map((v) => v / samples.length),
          (py * width + px) * 4,
        );
    }
  return { width, height, data };
}

export interface Difference {
  /** Largest difference of any channel, in 8-bit steps. */
  max: number;
  /** Share of pixels with any channel off by more than `tolerance` steps. */
  outliers: number;
  /** Mean absolute difference per channel, in 8-bit steps. */
  mean: number;
}

/**
 * Compares 8-bit RGBA pixels from the GPU (rows bottom first, as WebGL reads them) with a
 * reference image (rows top first).
 */
export function compare(gpu: Uint8Array, reference: Image, tolerance: number): Difference {
  const { width, height, data } = reference;
  let max = 0;
  let sum = 0;
  let outliers = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const g = ((height - 1 - y) * width + x) * 4;
      const r = (y * width + x) * 4;
      let worst = 0;
      for (let c = 0; c < 4; c++) {
        const expected = Math.round(Math.min(1, Math.max(0, data[r + c] ?? 0)) * 255);
        const d = Math.abs((gpu[g + c] ?? 0) - expected);
        worst = Math.max(worst, d);
        sum += d;
      }
      max = Math.max(max, worst);
      if (worst > tolerance) outliers++;
    }
  return { max, outliers: outliers / (width * height), mean: sum / (width * height * 4) };
}

/** A smooth test picture (no hard edges inside), premultiplied: gradients and a soft disc. */
export function testPattern(width: number, height: number, alpha = false): Image {
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const v = (y + 0.5) / height;
      const d = Math.hypot(u - 0.35, (v - 0.4) * (height / width));
      const disc = Math.max(0, Math.min(1, (0.22 - d) / 0.08));
      const a = alpha ? 0.35 + 0.65 * disc : 1;
      const r = 0.15 + 0.7 * u;
      const g = 0.2 + 0.6 * v;
      const b = 0.25 + 0.6 * disc;
      const o = (y * width + x) * 4;
      data[o] = r * a;
      data[o + 1] = g * a;
      data[o + 2] = b * a;
      data[o + 3] = a;
    }
  return { width, height, data };
}

/**
 * A text scene drawn on the CPU (S4.3), as text-runtime.ts draws it on the GPU: each pass the
 * union (per-channel maximum) of its shapes at pixel centres, blurred (Gaussian, transparent
 * outside the picture) when it is a shadow or a glow, then laid over the picture so far; a pass
 * drawn smaller is sampled bilinearly. Premultiplied, `width` × `height`, rows top first.
 */
export function textPicture(scene: TextScene, width: number, height: number): Image {
  const picture = new Float32Array(width * height * 4);
  for (const pass of scene.passes) {
    const { width: w, height: h } = pass.size;
    let buffer = new Float32Array(w * h * 4);
    for (const q of pass.quads) {
      const inverse = invert(q.matrix);
      const [x0, y0, x1, y1] = q.rect;
      const corners = [
        [x0, y0],
        [x1, y0],
        [x0, y1],
        [x1, y1],
      ].map(([x, y]) => [
        q.matrix[0] * (x as number) + q.matrix[2] * (y as number) + q.matrix[4],
        q.matrix[1] * (x as number) + q.matrix[3] * (y as number) + q.matrix[5],
      ]);
      const left = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0] as number))));
      const right = Math.min(w - 1, Math.ceil(Math.max(...corners.map((c) => c[0] as number))));
      const top = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1] as number))));
      const bottom = Math.min(h - 1, Math.ceil(Math.max(...corners.map((c) => c[1] as number))));
      for (let py = top; py <= bottom; py++)
        for (let px = left; px <= right; px++) {
          const c = quadAt(q, scene, inverse, px + 0.5, py + 0.5);
          if (!c) continue;
          const o = (py * w + px) * 4;
          for (let k = 0; k < 4; k++) buffer[o + k] = Math.max(buffer[o + k] ?? 0, c[k] ?? 0);
        }
    }
    if (pass.sigma > 0) {
      const weights = gaussianWeights(pass.sigma);
      const r = weights.length - 1;
      const run = (source: Float32Array, dx: number, dy: number) => {
        const out = new Float32Array(source.length);
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const o = (y * w + x) * 4;
            for (let i = -r; i <= r; i++) {
              const sx = x + dx * i;
              const sy = y + dy * i;
              if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
              const weight = weights[Math.abs(i)] as number;
              const s = (sy * w + sx) * 4;
              for (let k = 0; k < 4; k++)
                out[o + k] = (out[o + k] ?? 0) + (source[s + k] ?? 0) * weight;
            }
          }
        return out;
      };
      buffer = run(run(buffer, 1, 0), 0, 1);
    }
    const image: Image = { width: w, height: h, data: buffer };
    const same = w === width && h === height;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4;
        const s = same
          ? [buffer[o] ?? 0, buffer[o + 1] ?? 0, buffer[o + 2] ?? 0, buffer[o + 3] ?? 0]
          : sampleBilinear(image, (x + 0.5) / width, (y + 0.5) / height);
        const a = s[3] ?? 0;
        if (a <= 0 && (s[0] ?? 0) <= 0 && (s[1] ?? 0) <= 0 && (s[2] ?? 0) <= 0) continue;
        for (let k = 0; k < 4; k++) picture[o + k] = (s[k] ?? 0) + (picture[o + k] ?? 0) * (1 - a);
      }
  }
  return { width, height, data: picture };
}

/**
 * A shape scene drawn on the CPU (decision 0057), as shape-runtime.ts draws it on the GPU: each
 * paint's edges summed into signed areas, in double precision, then its rule, its ink at the
 * pixel's centre, and "over" the picture so far. Premultiplied, rows top first.
 */
export function shapePicture(scene: ShapeScene, width: number, height: number): Image {
  const picture = new Float32Array(width * height * 4);
  for (const paint of scene.paints) {
    const [x0, y0, x1, y1] = paint.rect;
    const [w, h] = [x1 - x0, y1 - y0];
    const sums = new Float64Array(w * h);
    for (let i = 0; i < paint.edges.length; i += 4) {
      const [ax, ay, bx, by] = paint.edges.subarray(i, i + 4) as unknown as [
        number,
        number,
        number,
        number,
      ];
      const right = Math.ceil(Math.max(ax, bx));
      for (let x = Math.floor(Math.min(ax, bx)); x < right; x++)
        for (let y = Math.floor(Math.min(ay, by)); y < h; y++)
          sums[y * w + x] = (sums[y * w + x] ?? 0) + edgeCoverage(ax, ay, bx, by, x, y);
    }
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const cover = ruleCoverage(sums[y * w + x] ?? 0, paint.rule) * paint.opacity;
        if (cover <= 0) continue;
        let color: readonly number[] = paint.color;
        const g = paint.gradient;
        if (g) {
          const t = Math.min(1, Math.max(0, gradientAt(g, x0 + x + 0.5, y0 + y + 0.5)));
          const f = t * (RAMP_SIZE - 1);
          const i = Math.min(RAMP_SIZE - 2, Math.floor(f));
          const o = (g.row * RAMP_SIZE + i) * 4;
          color = [0, 1, 2, 3].map((k) => {
            const from = scene.ramps[o + k] ?? 0;
            return from + ((scene.ramps[o + 4 + k] ?? 0) - from) * (f - i);
          });
        }
        const o = ((y0 + y) * width + x0 + x) * 4;
        const under = 1 - (color[3] ?? 0) * cover;
        for (let k = 0; k < 4; k++)
          picture[o + k] = (color[k] ?? 0) * cover + (picture[o + k] ?? 0) * under;
      }
  }
  return { width, height, data: picture };
}

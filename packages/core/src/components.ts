// Components: the typed features attached to a clip (transform, crop, effect, ...). Adding a
// feature adds a component type here; the clip type never grows, and old clips are untouched.
//
// Each component type registers a Zod schema for its own fields. Every component may also carry
// keyframes under `keys`: per property, a list of { t, v, ease } with `t` in flicks relative to
// the clip start; and expressions under `exprs`: per number, its text and links (links.ts).

import { MAX_EXPRESSION_LENGTH } from "@renderly/expr";
import { z } from "./zod";
import { ID_PATTERN } from "./ids";
import { FLICKS_PER_SECOND } from "./time";
import { counterFields, textAnimationFields, textFields } from "./text-schema";
import { shapeFields } from "./shape-schema";
import { curveProblem } from "./timemap";
import { loudnessFields } from "./loudness-schema";
import { curvesFields, hslFields, wheelsFields } from "./colour-depth";
import {
  AUDIO_EFFECT_TYPES,
  audioCompressorFields,
  audioEqFields,
  audioLimiterFields,
  audioNoiseFields,
} from "./audio-effects-schema";

export const Ease = z.enum(["linear", "auto", "bezier", "hold"]);

/**
 * A value at a time (keyframes.ts). Handles are [time offset in flicks, progress offset] from the
 * key: progress is the share of the span's change, so numbers and pairs ease alike.
 */
/** What a property does before its first key or after its last (version 19); none is "hold". */
export const KeyBehaviour = z.enum(["loop", "pingPong", "continue"]);

/**
 * `t` may be before the clip's start (version 19): a looping, ping-ponging or continuing property
 * keeps the keys a trim or split moved there, since they still shape the motion after it.
 */
export const Keyframe = z.strictObject({
  t: z.int(),
  v: z.union([z.number(), z.array(z.number()).min(1).max(4)]),
  ease: Ease.default("auto"),
  in: z.tuple([z.int(), z.number()]).optional(),
  out: z.tuple([z.int(), z.number()]).optional(),
  /** Only on the first key of a list: what happens before it. */
  before: KeyBehaviour.optional(),
  /** Only on the last key of a list: what happens after it. */
  after: KeyBehaviour.optional(),
  // Spatial tangents of a pair's key (version 23, S5.4): offsets in value units (motion-path.ts).
  pathIn: z.tuple([z.number(), z.number()]).optional(),
  pathOut: z.tuple([z.number(), z.number()]).optional(),
});

const KeyList = z
  .array(Keyframe)
  .min(1)
  .refine(
    (list) =>
      list.every(
        (key, i) =>
          (key.before === undefined || i === 0) &&
          (key.after === undefined || i === list.length - 1),
      ),
    "`before` belongs on the first key and `after` on the last",
  );

export const Keys = z.record(z.string(), KeyList);

/** The furthest a link may lag behind its source, or run ahead of it: an hour. */
export const MAX_LINK_DELAY = 3600 * FLICKS_PER_SECOND;

/**
 * What a name in a property's expression stands for (version 30, S7.6, decision 0044). Live: a
 * number of another clip of the same sequence (`path` in its `component`; `effect` names a
 * repeatable component or a mask by its id), read `delay` flicks earlier. Baked: the values a
 * link was reading when its source went away, in this clip's time, clamped to `from` and `to`;
 * `axis` is the element when its keys are a pair's.
 */
export const LinkBinding = z.union([
  z.strictObject({
    clip: z.string().regex(ID_PATTERN, "must be a 16-character id"),
    component: z.string().min(1),
    effect: z.string().regex(ID_PATTERN, "must be a 16-character id").optional(),
    path: z.string().min(1).max(128),
    delay: z.int().min(-MAX_LINK_DELAY).max(MAX_LINK_DELAY).default(0),
  }),
  z.strictObject({
    baked: z.strictObject({
      value: z.number(),
      keys: KeyList.optional(),
      axis: z.union([z.literal(0), z.literal(1)]).optional(),
      from: z.int().optional(),
      to: z.int().optional(),
    }),
  }),
]);
export type LinkBinding = z.infer<typeof LinkBinding>;

/**
 * A property's expression (version 30, S7.6): its text in the expression language
 * (docs/packs/expressions.md) and what its names are bound to. `offset` (flicks) is added to the
 * clip time it sees and `seed` is the clip id `wiggle` is seeded by: a split or a trimmed start
 * writes them, so the motion does not change.
 */
export const Expression = z.strictObject({
  source: z.string().min(1).max(MAX_EXPRESSION_LENGTH),
  links: z.record(z.string(), LinkBinding).default({}),
  offset: z.int().optional(),
  seed: z.string().regex(ID_PATTERN, "must be a 16-character id").optional(),
});
export type Expression = z.infer<typeof Expression>;

type ComponentShape = Record<string, z.ZodType>;

const registry = new Map<string, z.ZodObject>();
/** Fields no expression may drive or read, by type: true for all of a component's. */
const stillFields = new Map<string, true | readonly string[]>();
let version = 0;

const RESERVED = ["type", "keys", "exprs"];

/**
 * Registers a component type. `fields` must not include `type`, `keys` or `exprs`; those are
 * added. Any number in it, and either axis of a pair of numbers, can hold an expression and be
 * linked to (S7.6), except whole numbers and the fields listed in `still`, which the evaluator
 * does not read over time (true: none of them). Call at module load, before any document is
 * parsed.
 */
export function registerComponent(
  type: string,
  fields: ComponentShape,
  { still }: { still?: true | readonly string[] } = {},
): void {
  if (registry.has(type)) throw new Error(`Component type "${type}" is already registered`);
  if (RESERVED.some((name) => name in fields))
    throw new Error("`type`, `keys` and `exprs` are reserved");
  registry.set(
    type,
    z.strictObject({
      type: z.literal(type),
      ...fields,
      keys: Keys.optional(),
      exprs: z.record(z.string(), Expression).optional(),
    }),
  );
  if (still) stillFields.set(type, still);
  version++;
}

/** The range of a number an expression may drive. */
export interface NumberRange {
  min?: number;
  max?: number;
}

/** The smallest step over a bound a value may not touch (a scale is never 0). */
const ABOVE = 1e-6;

/**
 * The range of the number at `path` in a component of `type`, from its schema ("position.x" is a
 * pair's first element); null when the path names no number an expression may drive.
 */
export function drivableRange(type: string, path: string): NumberRange | null {
  const schema = registry.get(type);
  const still = stillFields.get(type);
  const parts = path.split(".");
  const last = parts[parts.length - 1] as string;
  if (!schema || still === true || RESERVED.includes(parts[0] as string)) return null;
  if (still?.includes(parts[0] as string) || /^\d+$/.test(last)) return null;
  type Def = {
    type: string;
    innerType?: z.ZodType;
    shape?: ComponentShape;
    items?: z.ZodType[];
    element?: z.ZodType;
    valueType?: z.ZodType;
    options?: z.ZodType[];
  };
  let node: z.ZodType | undefined = schema;
  const bare = (s: z.ZodType | undefined): z.ZodType | undefined => {
    for (let at = s; at; at = (at.def as unknown as Def).innerType)
      if (!(at.def as unknown as Def).innerType) return at;
    return undefined;
  };
  for (const [i, part] of parts.entries()) {
    const def: Def | undefined = bare(node)?.def as unknown as Def | undefined;
    if (!def) return null;
    // An effect's parameter: what it stores says whether it is a number (its pack has its range).
    if (def.type === "union") {
      // A shape's node, of whatever kind: a field's range is the same in every kind that has it.
      const holder: ComponentShape | undefined = def.options
        ?.map((o) => (bare(o)?.def as unknown as Def | undefined)?.shape)
        .find((shape) => shape && Object.hasOwn(shape, part));
      if (holder) {
        node = holder[part];
        continue;
      }
      return i === parts.length - 1 && /^[xy]$/.test(part) ? {} : null;
    }
    if (def.type === "object" && def.shape && Object.hasOwn(def.shape, part))
      node = def.shape[part];
    else if (def.type === "tuple" && def.items?.length === 2 && /^[xy]$/.test(part))
      node = def.items[part === "x" ? 0 : 1];
    else if (def.type === "array" && /^\d+$/.test(part)) node = def.element;
    else if (def.type === "record") node = def.valueType;
    else return null;
  }
  const end = bare(node);
  const kind = (end?.def as unknown as Def | undefined)?.type;
  if (kind === "union") return {};
  if (!end || kind !== "number") return null;
  // Read from the checks themselves: Zod 4.6 no longer gathers them on the schema's `bag`.
  type Check = { check: string; value?: number; inclusive?: boolean; format?: string };
  const def = end.def as unknown as { format?: string; checks?: { _zod: { def: Check } }[] };
  const checks = (def.checks ?? []).map((c) => c._zod.def);
  if ([def, ...checks].some((c) => c.format !== undefined && /int/.test(c.format))) return null;
  let min: number | undefined;
  let max: number | undefined;
  for (const { check, value, inclusive } of checks) {
    if (value === undefined) continue;
    if (check === "greater_than")
      min = Math.max(min ?? -Infinity, inclusive ? value : value + ABOVE);
    if (check === "less_than") max = Math.min(max ?? Infinity, inclusive ? value : value - ABOVE);
  }
  return {
    ...(min !== undefined && Number.isFinite(min) ? { min } : {}),
    ...(max !== undefined && Number.isFinite(max) ? { max } : {}),
  };
}

export function componentTypes(): string[] {
  return [...registry.keys()];
}

/** A component of `type` with every field at its default (without keyframes). */
export function componentDefaults(type: string): Record<string, unknown> {
  const schema = registry.get(type);
  if (!schema) throw new Error(`No component type "${type}"`);
  return schema.parse({ type }) as Record<string, unknown>;
}

/** Bumped on every registration, so cached schemas know to rebuild. */
export function registryVersion(): number {
  return version;
}

/** One schema accepting any registered component type, chosen by `type`. */
export function componentSchema(): z.ZodType {
  const types = [...registry.values()];
  if (types.length === 0) throw new Error("No component types are registered");
  return z.discriminatedUnion("type", types as [z.ZodObject, ...z.ZodObject[]]);
}

// --- built-in component types ---

/**
 * Where a visual clip sits in the frame (schema version 2).
 * - `position`: where the anchor sits, as a fraction of the sequence size from the frame's centre
 *   (x right, y down).
 * - `scale`: per axis; [1, 1] fits the clip to the frame. `uniform` keeps the two together in the
 *   inspector (it does not change the picture).
 * - `rotation`: degrees clockwise, about the anchor.
 * - `anchor`: the point of the clip that `position` places and that scale and rotation turn about,
 *   as a fraction of the clip's (fitted) picture from its centre.
 * - `flipX`, `flipY`: mirror the picture.
 * - `opacity`: 0 to 1.
 * - `fit` (version 3): how a picture of another shape fills the frame at scale 1: `fit` shows
 *   all of it (letterboxed), `fill` covers the frame (cutting off the overflow), `stretch` covers
 *   it exactly (distorting).
 * - `separated` (version 22, S5.3): the pairs keyed per axis ("position.x", "position.y") rather
 *   than as one list (pairs.ts). Absent: every pair is keyed whole.
 * - `autoOrient` (version 23, S5.4): the layer turns to follow its motion path; the evaluator adds
 *   the path's direction on screen to `rotation`. Absent: off.
 * - `motionBlur` (version 24, S5.6): blur the clip along its keyframed movement, with the sequence's
 *   shutter and samples (decision 0039).
 */
registerComponent("transform", {
  position: z.tuple([z.number(), z.number()]).default([0, 0]),
  scale: z.tuple([z.number().positive(), z.number().positive()]).default([1, 1]),
  uniform: z.boolean().default(true),
  rotation: z.number().default(0),
  anchor: z.tuple([z.number(), z.number()]).default([0, 0]),
  flipX: z.boolean().default(false),
  flipY: z.boolean().default(false),
  opacity: z.number().min(0).max(1).default(1),
  fit: z.enum(["fit", "fill", "stretch"]).default("fit"),
  separated: z
    .array(z.enum(["position", "scale", "anchor"]))
    .max(3)
    .optional(),
  autoOrient: z.boolean().optional(),
  motionBlur: z.boolean().default(false),
  /**
   * The clip's parent (version 27, S7.3, decision 0042): a clip in the same sequence whose
   * placement this clip's placement is relative to. Only placement is inherited (position, scale,
   * rotation, anchor and flips through the parent's matrix), at the parent's nearest covered time.
   * Absent: placed in the frame.
   */
  parent: z.string().regex(ID_PATTERN, "must be a 16-character id").optional(),
});

/**
 * A null (version 27, S7.3): a sourceless clip on an effect track that draws nothing, grades
 * nothing and runs no effects. Its transform places the clips parented to it; the viewer shows a
 * handle for it.
 */
registerComponent("null", {});

/**
 * A camera (version 29, S7.4, decision 0043): a sourceless clip on an effect track that moves what
 * the tracks below it show while it covers the time. Its fields place a viewfinder, a rectangle
 * the size of the frame, with a transform's units; what is inside it fills the frame (`scale` 0.5
 * is a zoom of 200%). Nothing else of a transform means anything on it, so it holds none.
 * - `motionBlur`: its movement blurs every layer it moves, with the sequence's shutter and samples.
 * - `parent`: as a transform's (decision 0042).
 */
registerComponent("camera", {
  position: z.tuple([z.number(), z.number()]).default([0, 0]),
  scale: z.tuple([z.number().positive(), z.number().positive()]).default([1, 1]),
  rotation: z.number().default(0),
  anchor: z.tuple([z.number(), z.number()]).default([0, 0]),
  motionBlur: z.boolean().default(false),
  parent: z.string().regex(ID_PATTERN, "must be a 16-character id").optional(),
});

/**
 * Blend modes (spec §9.2, tier 1), as defined by W3C Compositing and Blending Level 1. `add` is
 * the sum, clamped to 1.
 */
export const BLEND_MODES = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "softLight",
  "add",
  "darken",
  "lighten",
  "difference",
  "colorDodge",
  "colorBurn",
  "hue",
  "saturation",
  "color",
  "luminosity",
] as const;
export type BlendMode = (typeof BLEND_MODES)[number];

/** How a picture clip combines with what is under it (version 3). */
registerComponent("blend", {
  mode: z.enum(BLEND_MODES).default("normal"),
});

/** Channel mappings for a clip's sound (version 4). */
export const CHANNEL_MAPS = ["stereo", "left", "right", "mono", "swap"] as const;
export type ChannelMap = (typeof CHANNEL_MAPS)[number];

/**
 * A clip's sound (version 4): video and audio clips alike.
 * - `enabled`: false silences it (a video clip whose sound was detached to an audio clip).
 * - `gain`: decibels, -60 (silent) to +24, keyframable (volume keyframes).
 * - `pan`: -1 (left) to 1 (right), keyframable; equal power, so the centre is unchanged.
 * - `channels`: stereo as is, left or right only on both sides, mono (the two averaged), or swap.
 * - `stream`: which audio stream of a file with several.
 * - `unducked` (version 34, S8.3, decision 0053): on a ducked clip, the volume from before its
 *   ducking, with that volume's keys (if any) under `keys.unducked`, so ducking again starts from
 *   it and removing the ducking brings it back. Only `audio.duck` and `audio.unduck` use it; the
 *   mix never reads it.
 */
registerComponent(
  "audio",
  {
    enabled: z.boolean().default(true),
    gain: z.number().min(-60).max(24).default(0),
    pan: z.number().min(-1).max(1).default(0),
    channels: z.enum(CHANNEL_MAPS).default("stereo"),
    stream: z.int().min(0).default(0),
    unducked: z.number().min(-60).max(24).optional(),
  },
  { still: ["unducked"] },
);

/** Shapes of a fade, from silent (0) to full (1). */
export const FADE_CURVES = ["linear", "equalPower", "slow", "fast", "sCurve"] as const;
export type FadeCurve = (typeof FADE_CURVES)[number];

/** A clip's fade in from its start and fade out to its end, in flicks, each with a shape (version 4). */
registerComponent(
  "audioFade",
  {
    in: z.int().min(0).default(0),
    out: z.int().min(0).default(0),
    inCurve: z.enum(FADE_CURVES).default("linear"),
    outCurve: z.enum(FADE_CURVES).default("linear"),
  },
  { still: true },
);

/**
 * Clips that move, trim, split and delete together (version 4): a video clip and its detached
 * sound. Every clip with the same `group` is linked.
 */
registerComponent(
  "link",
  {
    group: z.string().regex(ID_PATTERN, "must be a 16-character id"),
  },
  { still: true },
);

/**
 * Cuts the picture back from each edge, as a fraction of the fitted picture (version 3). The
 * transform then applies to what is left, about the same anchor. Edges that meet show nothing.
 */
registerComponent("crop", {
  left: z.number().min(0).max(1).default(0),
  top: z.number().min(0).max(1).default(0),
  right: z.number().min(0).max(1).default(0),
  bottom: z.number().min(0).max(1).default(0),
});

/** Fields of the `adjust` component that run from -1 to 1 (the others run from 0 to 1). */
export const ADJUST_SIGNED = [
  "temperature",
  "tint",
  "exposure",
  "contrast",
  "highlights",
  "shadows",
  "whites",
  "blacks",
  "saturation",
  "vibrance",
  "vignette",
] as const;
export const ADJUST_POSITIVE = ["sharpen", "fade", "grain"] as const;
export const ADJUST_FIELDS = [...ADJUST_SIGNED, ...ADJUST_POSITIVE] as const;
export type AdjustField = (typeof ADJUST_FIELDS)[number];

/**
 * Basic colour (version 6): one pass of corrections and looks, every field 0 by default (no
 * change) and keyframable. In order: sharpen; white balance (`temperature` warmer +, `tint`
 * magenta +) and `exposure` (±2 stops) in linear light; the tone curve (`contrast`,
 * `highlights`, `shadows`, `whites`, `blacks`, `fade`); `saturation` and `vibrance`; `vignette`
 * (+ darkens the edges, - lightens them); `grain`. On an adjustment layer it grades everything
 * below. The engine's grade.ts says exactly what each does.
 */
registerComponent("adjust", {
  ...Object.fromEntries(ADJUST_SIGNED.map((f) => [f, z.number().min(-1).max(1).default(0)])),
  ...Object.fromEntries(ADJUST_POSITIVE.map((f) => [f, z.number().min(0).max(1).default(0)])),
});

/**
 * A colour lookup table on a clip (version 6), the filter slot, before `adjust`: `lut` is one of
 * the project's `luts`, mixed in by `intensity` (keyframable).
 */
registerComponent("lut", {
  /** Empty until one is chosen: the clip is then unchanged. */
  lut: z
    .string()
    .refine((v) => v === "" || ID_PATTERN.test(v), "must be a 16-character id or empty")
    .default(""),
  intensity: z.number().min(0).max(1).default(1),
});

/**
 * Curves (version 21, S6.1): luma, red, green and blue, each a list of points [x, y] from x 0 to
 * x 1 (colour-depth.ts). After the adjust tone curve. Not keyframed.
 */
registerComponent("curves", curvesFields);

/**
 * HSL by eight hue bands (version 21, S6.2): each band [hue, saturation, lightness] from -1 to 1,
 * weighted smoothly between neighbouring bands. Keyframable.
 */
registerComponent("hsl", hslFields);

/**
 * Colour wheels (version 21, S6.3): lift, gamma, gain and offset, each [x, y, luminance], the
 * point inside the unit disc. Worked out as one ASC CDL (slope, offset, power) per channel.
 * Keyframable.
 */
registerComponent("wheels", wheelsFields);

/**
 * How a clip's speed plays (version 5); the clip's `speed` is its average speed.
 * - `keepPitch`: sound played faster or slower keeps its pitch (time-stretched); off, it plays
 *   like a tape, higher when faster.
 * - `curve`: speed over the clip's source (timemap.ts): points from x 0 to 1, each a speed of
 *   MIN_SPEED to MAX_SPEED. Without one the speed is constant.
 */
registerComponent(
  "speed",
  {
    keepPitch: z.boolean().default(true),
    curve: z
      .array(z.strictObject({ x: z.number().min(0).max(1), v: z.number() }))
      .superRefine((points, ctx) => {
        const problem = curveProblem(points);
        if (problem) ctx.addIssue({ code: "custom", message: problem });
      })
      .optional(),
  },
  { still: true },
);

/**
 * Shapes of a mask (version 7; `circle` version 11; `star`, `heart`, `polygon` and `text` version
 * 18); "none" is no mask. New shapes go at the end: the engine numbers them by their place.
 */
export const MASK_SHAPES = [
  "none",
  "rectangle",
  "ellipse",
  "linear",
  "mirror",
  "circle",
  "star",
  "heart",
  "polygon",
  "text",
] as const;
export type MaskShape = (typeof MASK_SHAPES)[number];

/** Shapes drawn in the box `size` (a width and a height; box handles in the viewer). */
export const MASK_BOX_SHAPES: readonly MaskShape[] = [
  "rectangle",
  "ellipse",
  "star",
  "heart",
  "polygon",
];

/** The font a text mask starts with: the app's own Geist (built in, so no project font). */
export const MASK_TEXT_FONT = { family: "Geist", weight: 700, italic: false } as const;

const maskColour = (fallback: string) =>
  z
    .string()
    .regex(/^#[0-9a-f]{6}$/, "must be a colour like #1a2b3c")
    .default(fallback);

/**
 * A mask on a picture clip (version 7): cuts a shape out of the clip after its colour and before
 * it is blended (it multiplies the clip's alpha). Defined in the clip's fitted picture, like the
 * crop, so it moves, scales and turns with the clip. Every number is keyframable.
 * - `shape`: `rectangle`, `ellipse` and `circle` keep what is inside; `linear` keeps the side of
 *   a line below it (turned by `rotation`); `mirror` keeps a band along a line, `size[1]` tall.
 *   A `circle` is round in pixels on a picture of any shape: its diameter is `size[0]` of the
 *   picture's shorter side (`size[1]` and `rotation` do not change it).
 * - `position`: the shape's centre (the line's point), as a fraction of the picture from its
 *   centre (x right, y down).
 * - `size`: width and height as a fraction of the picture.
 * - `rotation`: degrees clockwise.
 * - `feather`: the width of a smooth edge, as a fraction of the picture's shorter side.
 * - `expand`: grows (+) or shrinks (-) the shape by this share of the picture's shorter side.
 * - `radius`: a rectangle's corner radius, as a share of its shorter half side.
 * - `invert`: keeps the outside instead.
 *
 * Version 18:
 * - `star`, `heart` and `polygon` fill the box `size`: a star's and a polygon's corners on the
 *   ellipse touching the box's edges, one straight up; the heart touches all four edges, its point
 *   at the bottom. `points`: a star's points or a polygon's corners (3 to 24); `inner`: a star's
 *   inner corners as a share of its outer ones.
 * - `text` keeps the shape of `text` written in `fontFamily`, `fontWeight`, `fontItalic` (one
 *   line, centred on `position`), its letters `size[1]` of the picture's height tall; `feather`, `expand`, the stroke and the shadow
 *   do not apply to it.
 * - A stroke along the mask's edge: `strokeWidth` (a share of the picture's shorter side, 0 for
 *   none) in `strokeColor`, centred on the edge, drawn over the clip.
 * - A shadow of what the mask keeps, under the clip: `shadowOpacity` (0 for none) of
 *   `shadowColor`, moved by `shadowOffset` (shares of the picture's shorter side, x right, y
 *   down) and softened over `shadowBlur` of the shorter side.
 */
/** How a mask combines with the masks before it (version 28, decision 0042). */
export const MASK_MODES = ["add", "subtract", "intersect"] as const;
export type MaskMode = (typeof MASK_MODES)[number];

/**
 * A clip's mask. A clip may hold several (version 28, S7.5): each has an `id` (unique on the clip;
 * a clip with more than one mask names every one) and a `mode` saying how it combines with the
 * masks before it: coverage starts at 0, `add` takes the larger, `subtract` takes this mask's
 * share away, `intersect` the smaller. The first mask's mode is ignored. A command that names no
 * mask acts on the first.
 */
registerComponent("mask", {
  id: z.string().regex(ID_PATTERN, "must be a 16-character id").optional(),
  mode: z.enum(MASK_MODES).default("add"),
  shape: z.enum(MASK_SHAPES).default("none"),
  position: z.tuple([z.number(), z.number()]).default([0, 0]),
  size: z.tuple([z.number().min(0), z.number().min(0)]).default([0.5, 0.5]),
  rotation: z.number().default(0),
  feather: z.number().min(0).max(1).default(0),
  expand: z.number().min(-1).max(1).default(0),
  radius: z.number().min(0).max(1).default(0),
  invert: z.boolean().default(false),
  points: z.int().min(3).max(24).default(5),
  inner: z.number().min(0.05).max(1).default(0.5),
  text: z.string().max(200).default("TEXT"),
  fontFamily: z.string().min(1).max(128).default(MASK_TEXT_FONT.family),
  fontWeight: z.int().min(1).max(1000).default(MASK_TEXT_FONT.weight),
  fontItalic: z.boolean().default(MASK_TEXT_FONT.italic),
  strokeWidth: z.number().min(0).max(1).default(0),
  strokeColor: maskColour("#ffffff"),
  shadowOpacity: z.number().min(0).max(1).default(0),
  shadowColor: maskColour("#000000"),
  shadowOffset: z.tuple([z.number().min(-1).max(1), z.number().min(-1).max(1)]).default([0, 0]),
  shadowBlur: z.number().min(0).max(1).default(0),
});

/**
 * A track matte (version 28, S7.5, decision 0042): the clip shows only where `source`, another
 * picture or text clip of the same sequence, is opaque (`alpha`) or bright (`luma`, BT.709 of its
 * picture over black), or the opposite with `invert`. The source is read at the same time through
 * its own chain, key, grade, effects and masks (not its opacity or blend) and is never drawn
 * itself. Where the source does not cover the time the matte is empty; a source that cannot be
 * drawn now (offline, a pack or font missing) leaves the clip unmatted. Set by `matte.set`.
 */
registerComponent("matte", {
  source: z.string().regex(ID_PATTERN, "must be a 16-character id"),
  channel: z.enum(["alpha", "luma"]).default("alpha"),
  invert: z.boolean().default(false),
});

/** The mask's keyframable fields. */
export const MASK_ANIMATABLE = [
  "position",
  "size",
  "rotation",
  "feather",
  "expand",
  "radius",
  "inner",
  "strokeWidth",
  "shadowOpacity",
  "shadowOffset",
  "shadowBlur",
] as const;

/**
 * A chroma key on a picture clip (version 7): makes the clip transparent where its source picture
 * is near `color`. It reads the source picture as decoded, before the clip's LUT and `adjust`
 * (the grade then works on what is left). Off until `enabled`.
 * - `color`: the key colour, `#rrggbb` (picked from the viewer).
 * - `tolerance`: how far from the key colour still goes fully transparent (0 to 1).
 * - `softness`: how wide the edge from transparent to opaque is past the tolerance.
 * - `spill`: how much of the key colour's tint is taken out of what is kept (0 to 1).
 * - `smoothing`: averages the matte over neighbouring pixels (0 to 1), softening jagged edges.
 * The engine's key.ts says exactly how. All numbers are keyframable.
 */
registerComponent("chromaKey", {
  enabled: z.boolean().default(false),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/, "must be a colour like #1a2b3c")
    .default("#00b140"),
  tolerance: z.number().min(0).max(1).default(0.25),
  softness: z.number().min(0).max(1).default(0.1),
  spill: z.number().min(0).max(1).default(0.5),
  smoothing: z.number().min(0).max(1).default(0),
});

/** The chroma key's keyframable fields. */
export const KEY_ANIMATABLE = ["tolerance", "softness", "spill", "smoothing"] as const;

/** What stands behind a cut-out person. */
export const CUTOUT_BACKGROUNDS = ["none", "blur", "color"] as const;
export type CutoutBackground = (typeof CUTOUT_BACKGROUNDS)[number];

/**
 * A cut-out of the people in a clip's footage (version 35, S11.1, decision 0059), made from the
 * footage's person masks, which are worked out on the device and are not project data. It reads the
 * source picture as decoded and runs before the chroma key, the grade and the masks. Without the
 * masks (no model, or footage it cannot read) the clip is drawn unchanged. Off until `enabled`.
 * - `background`: what stands behind the people: nothing (the clips below show), the clip's own
 *   background out of focus, or one colour.
 * - `color`: that colour, `#rrggbb`. `blur`: how far out of focus (0 to 1).
 * - `edge`: moves the edge in (below 0) or out (above 0), -1 to 1.
 * - `outlineWidth`: a line round the people, as a share of the picture's shorter side (0: none);
 *   `outlineColor`: its colour.
 * `blur`, `edge` and `outlineWidth` are keyframable.
 */
registerComponent("cutout", {
  enabled: z.boolean().default(false),
  background: z.enum(CUTOUT_BACKGROUNDS).default("none"),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/, "must be a colour like #1a2b3c")
    .default("#ffffff"),
  blur: z.number().min(0).max(1).default(0.5),
  edge: z.number().min(-1).max(1).default(0),
  outlineWidth: z.number().min(0).max(0.05).default(0),
  outlineColor: z
    .string()
    .regex(/^#[0-9a-f]{6}$/, "must be a colour like #1a2b3c")
    .default("#ffffff"),
});

/** The cut-out's keyframable fields. */
export const CUTOUT_ANIMATABLE = ["blur", "edge", "outlineWidth"] as const;

/** What an effect parameter stores (version 9): what its control shows (packs' params.ts). */
export const EffectParamValue = z.union([
  z.number(),
  z.boolean(),
  /** select values, colours ("#rrggbb"), image references */
  z.string(),
  /** a point: fractions of the frame from its top-left corner */
  z.tuple([z.number(), z.number()]),
  /** a curve's points */
  z
    .array(z.tuple([z.number(), z.number()]))
    .min(2)
    .max(32),
  /** a gradient's stops */
  z
    .array(z.strictObject({ at: z.number(), color: z.string() }))
    .min(2)
    .max(32),
]);
export type EffectParamValue = z.infer<typeof EffectParamValue>;

/**
 * A pack effect on a clip or an adjustment layer (version 9, spec §7). A clip may have several;
 * they run in the order of their item's slot (filter, adjust, grade, stylize), and effects in the
 * same slot keep the order they have here (the user's order).
 * - `id`: names the effect on its clip (commands use it); unique within the clip.
 * - `pack`, `item`, `version`: the item, as `pack/item@version`. Every pack a project's effects
 *   use is in the project's `packs` list with its content hash (AGENTS rule 7), except the app's
 *   own `builtin.` packs.
 * - `enabled`: false skips it.
 * - `params`: stored values by parameter key; a key left out is at the item's default. Numbers
 *   and points can be keyframed: their keys sit under `keys`, by parameter key.
 */
registerComponent("effect", {
  id: z.string().regex(ID_PATTERN, "must be a 16-character id"),
  pack: z.string().min(1).max(64),
  item: z.string().min(1).max(64),
  version: z.string().regex(/^\d+\.\d+\.\d+$/, "must be MAJOR.MINOR.PATCH"),
  enabled: z.boolean().default(true),
  params: z.record(z.string(), EffectParamValue).default({}),
});

/**
 * A generator clip's picture (version 36, S12.1, decision 0061): the item that makes it. The clip
 * has no other source and sits on a video track; a clip holds one generator, and it never leaves
 * its clip (`generator.add` makes both).
 * - `id`: names it for the commands it shares with effects (`effect.set`, `effect.update`, the
 *   keyframe and expression commands); made from the clip's id.
 * - `pack`, `item`, `version`, `params` and the keys under `keys`: as an effect's.
 * - `seed`: what its randomness starts from (`u_seed`). Kept here, not worked out from the clip's
 *   id, so both halves of a split show the same picture and a person can ask for another one.
 */
registerComponent(
  "generator",
  {
    id: z.string().regex(ID_PATTERN, "must be a 16-character id"),
    pack: z.string().min(1).max(64),
    item: z.string().min(1).max(64),
    version: z.string().regex(/^\d+\.\d+\.\d+$/, "must be MAJOR.MINOR.PATCH"),
    seed: z.int().min(0).max(0xffffffff).default(0),
    params: z.record(z.string(), EffectParamValue).default({}),
  },
  { still: ["seed"] },
);

/** Named easings of a transition's progress (the pack format's, docs/packs/format.md). */
export const TRANSITION_EASINGS = ["linear", "easeIn", "easeOut", "easeInOut"] as const;

/** How a transition's progress runs: a named easing or a cubic Bézier [x1, y1, x2, y2]. */
export const TransitionEasing = z.union([
  z.enum(TRANSITION_EASINGS),
  z.tuple([z.number().min(0).max(1), z.number(), z.number().min(0).max(1), z.number()]),
]);
export type TransitionEasing = z.infer<typeof TransitionEasing>;

/**
 * A transition from this clip into the clip that starts where it ends on its track (version 10,
 * spec §7): one per clip, on the outgoing clip, so it moves, trims and deletes with it.
 * - `pack`, `item`, `version`: the transition item, pinned like an effect's (the project's
 *   `packs` lists every pack but the app's own `builtin.` ones, with its content hash).
 * - `duration`: flicks, whole frames of the sequence. The evaluator shortens it where the clips
 *   around the cut are too short (transitions.ts).
 * - `overlap`: true, the incoming clip starts under the outgoing clip's last `duration` (read from
 *   before its in-point, so nothing moves: clips stay end to end, magnetic tracks stay packed),
 *   and the two sounds crossfade; false, the transition sits across the cut, half on each side,
 *   reading past the outgoing clip's end and before the incoming clip's start.
 * - `easing`: how progress runs; from the item when added.
 * - `params`: stored values by parameter key, as an effect's (not keyframed: a transition is short
 *   and its parameters shape the whole of it).
 */
registerComponent(
  "transitionOut",
  {
    pack: z.string().min(1).max(64),
    item: z.string().min(1).max(64),
    version: z.string().regex(/^\d+\.\d+\.\d+$/, "must be MAJOR.MINOR.PATCH"),
    duration: z.int().positive(),
    overlap: z.boolean().default(true),
    easing: TransitionEasing.default("linear"),
    params: z.record(z.string(), EffectParamValue).default({}),
  },
  { still: true },
);

/**
 * A text clip's text (version 13, S4.3; text-schema.ts): the content, its style, style runs over
 * ranges of it, and how the block is sized. A text clip has no source and sits on a text track.
 */
registerComponent("text", textFields, { still: ["runs", "width"] });

/**
 * A shape clip's drawing (version 37, S10.3, decision 0058; shape-schema.ts): a tree of groups,
 * sources (rectangle, ellipse, star or polygon, path) and paints, kept by node id so that keys
 * and expressions name a node's field ("nodes.<id>.size"). A shape clip has no source and sits on
 * a video track.
 */
registerComponent("shape", shapeFields, { still: ["root"] });

/**
 * A text clip's counter (version 30, S7.6): its content is replaced by a number that keys or an
 * expression move (text-schema.ts; text.ts `counterText` writes it).
 */
registerComponent("counter", counterFields);

/**
 * A text clip's animations (version 13, S4.5): an in, an out and a loop slot, each optional
 * (text-animation.ts evaluates them).
 */
registerComponent("textAnimation", textAnimationFields, { still: true });

/**
 * Audio effects on a clip (version 26, S8.2, decision 0047): an equaliser, a compressor and a
 * limiter, each repeatable with an `id`. The clip's chain is these components in their order in
 * `components`; it runs on the clip's sound before its loudness trim, volume, fades and pan.
 * Every number can be keyed, in clip time, through the keyframe commands naming the id.
 */
registerComponent("audioEq", audioEqFields);
registerComponent("audioCompressor", audioCompressorFields);
registerComponent("audioLimiter", audioLimiterFields);
registerComponent("audioNoise", audioNoiseFields, { still: ["profile"] });

/** Component types whose fields are a pack item's parameters, under `params`. */
export const ITEM_COMPONENTS: readonly string[] = ["effect", "generator"];

/**
 * Component types commands name by an `id`: the ones a clip may hold more than one of, and a
 * generator, which shares the effects' commands.
 */
export const REPEATABLE_COMPONENTS: readonly string[] = [...ITEM_COMPONENTS, ...AUDIO_EFFECT_TYPES];

/**
 * A clip's loudness normalisation (version 25, S8.1): a gain in decibels the mix applies on top of
 * the volume, worked out by `loudness.normalizeClips` from the clip's measured loudness, with the
 * measurement and target it came from. Never keyed.
 */
registerComponent("loudness", loudnessFields, { still: true });

/**
 * The clip plays its media backwards (version 31, S9.5, decision 0052): its `in` and its markers
 * count from the end of the media (reverse.ts). Only `clip.reverse` adds or removes it, since the
 * clip's times change with it.
 */
registerComponent("reverse", {});

/**
 * How a clip makes pictures its source does not have (version 31, S9.5, decision 0052).
 * - `interpolation`: between two source frames, the nearest one, a blend of both, or a picture
 *   made by moving both along the measured motion (optical flow).
 * - `shutter`: motion blur along the footage's own measured motion, in degrees of an output
 *   frame; 0 is off. The transform's blur (S5.6) is separate: it follows the layer's keys.
 */
registerComponent("retime", {
  interpolation: z.enum(["nearest", "blend", "flow"]).default("nearest"),
  shutter: z.number().min(0).max(720).default(0),
});

/**
 * Time remap (version 32, S9.6, decision 0056; remap.ts): the source time shown, in flicks, keyed
 * over the clip's time. It is then the clip's only timing: the clip has `in` 0, speed 1, no speed
 * curve and no `reverse`. Only `clip.remap` adds or removes it; the keyframe commands edit its
 * keys. No expression drives it: core has to know where its time turns.
 */
registerComponent("remap", { time: z.int().min(0).default(0) }, { still: true });

/** Component types only their own commands add, change or remove, each with why. */
export const OWN_COMMAND_COMPONENTS: Readonly<Record<string, string>> = {
  loudness: "Loudness changes through the loudness commands",
  reverse: "A clip is reversed through the reverse command",
  remap: "A clip's time is remapped through the time remap command",
};

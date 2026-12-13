// The text model's schemas (S4.3, S4.5; docs/decisions/0014-text-model.md). Pure Zod, no other
// imports, so components.ts can register the `text` and `textAnimation` components from it.
//
// Units:
// - Offsets into a text (style runs, edits) are UTF-16 code units, what JavaScript strings and the
//   text engine's layout report. A run boundary may fall inside a grapheme cluster; the renderer
//   gives a whole cluster the style of its first code unit.
// - Lengths of a style (size, stroke widths, shadow offsets, padding, radii, box width) are style
//   units: 1/1080 of the frame's shorter side, so a 1080p (or 1080×1920) sequence counts pixels
//   and a text keeps its look on any frame size.
// - `letterSpacing` is a share of the font size (em); `lineSpacing` multiplies the font size.
// - Colours are "#rrggbb" or "#rrggbbaa" (lowercase).

import { z } from "./zod";

export const TEXT_COLOUR = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/;
export const Colour = z.string().regex(TEXT_COLOUR, "must be a colour like #1a2b3c or #1a2b3c80");

/** The longest text a clip holds, in UTF-16 code units. */
export const MAX_TEXT_LENGTH = 10_000;
/** The most strokes a style has. */
export const MAX_STROKES = 8;

/** Four-letter OpenType variation axis tags ("wght", "wdth", "opsz", "GRAD"). */
const AxisTag = z.string().regex(/^[A-Za-z0-9 ]{4}$/, "must be a four-character axis tag");
const Length = z.number().min(0).max(4000);

// --- field definitions, shared by the full style and the run patch ---

const fontFields = {
  family: z.string().min(1).max(128),
  weight: z.number().min(1).max(1000),
  italic: z.boolean(),
  axes: z.record(AxisTag, z.number()),
};

export const TEXT_ALIGNS = ["left", "center", "right", "justify"] as const;
export const TEXT_CASES = ["none", "upper", "lower", "title"] as const;
export const FILL_KINDS = ["solid", "linear", "radial"] as const;
export const STROKE_JOINS = ["miter", "round", "bevel"] as const;
export const STROKE_POSITIONS = ["outside", "center", "inside"] as const;
export const BOX_EXTENTS = ["block", "line"] as const;

const GradientStop = z.strictObject({ at: z.number().min(0).max(1), color: Colour });

const fillFields = {
  kind: z.enum(FILL_KINDS),
  color: Colour,
  stops: z.array(GradientStop).min(2).max(16),
  /** Degrees clockwise from left-to-right, for a linear gradient. */
  angle: z.number(),
};

export const Stroke = z.strictObject({
  color: Colour.default("#000000"),
  width: Length.default(4),
  join: z.enum(STROKE_JOINS).default("round"),
  position: z.enum(STROKE_POSITIONS).default("outside"),
});

const shadowFields = {
  enabled: z.boolean(),
  color: Colour,
  /** [x right, y down] in style units. */
  offset: z.tuple([z.number(), z.number()]),
  blur: Length,
};

const glowFields = {
  enabled: z.boolean(),
  color: Colour,
  radius: Length,
  strength: z.number().min(0).max(1),
};

const boxFields = {
  enabled: z.boolean(),
  color: Colour,
  /** [horizontal, vertical] in style units. */
  padding: z.tuple([Length, Length]),
  radius: Length,
  /** One box around the whole text block, or one per line. A run's box always hugs the run. */
  extent: z.enum(BOX_EXTENTS),
};

// --- the full style ---

export const Font = z.strictObject({
  family: fontFields.family.default("Geist"),
  weight: fontFields.weight.default(400),
  italic: fontFields.italic.default(false),
  /** Variable-font axis values, by tag; `wght` and `ital` come from weight and italic. */
  axes: fontFields.axes.optional(),
});

export const Fill = z.strictObject({
  kind: fillFields.kind.default("solid"),
  color: fillFields.color.default("#ffffff"),
  stops: fillFields.stops.default(() => [
    { at: 0, color: "#ffffff" },
    { at: 1, color: "#9a9a9a" },
  ]),
  angle: fillFields.angle.default(90),
});

export const Shadow = z.strictObject({
  enabled: shadowFields.enabled.default(false),
  color: shadowFields.color.default("#000000b3"),
  offset: shadowFields.offset.default([4, 4]),
  blur: shadowFields.blur.default(8),
});

export const Glow = z.strictObject({
  enabled: glowFields.enabled.default(false),
  color: glowFields.color.default("#ffffff"),
  radius: glowFields.radius.default(16),
  strength: glowFields.strength.default(1),
});

export const TextBox = z.strictObject({
  enabled: boxFields.enabled.default(false),
  color: boxFields.color.default("#000000b3"),
  padding: boxFields.padding.default([24, 12]),
  radius: boxFields.radius.default(8),
  extent: boxFields.extent.default("block"),
});

/**
 * A text's style. Every field is set; a run (`RunStyle`) overrides some of them over a range.
 * `align` and `lineSpacing` shape whole lines, so runs cannot override them.
 */
export const TextStyle = z.strictObject({
  font: Font.prefault({}),
  /** Font size in style units. */
  size: z.number().min(0).max(4000).default(96),
  /** Extra space after each character, as a share of the font size. */
  letterSpacing: z.number().min(-1).max(4).default(0),
  /** Line height as a multiple of the font size. */
  lineSpacing: z.number().min(0.25).max(8).default(1.2),
  align: z.enum(TEXT_ALIGNS).default("center"),
  case: z.enum(TEXT_CASES).default("none"),
  fill: Fill.prefault({}),
  /** Drawn in order, the first under the others; none by default. */
  strokes: z.array(Stroke).max(MAX_STROKES).default([]),
  shadow: Shadow.prefault({}),
  glow: Glow.prefault({}),
  box: TextBox.prefault({}),
});
export type TextStyleValue = z.output<typeof TextStyle>;

// --- a run's overrides: the same fields, all optional, objects merged field by field ---

const optional = <S extends Record<string, z.ZodType>>(fields: S) =>
  Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()])) as {
    [K in keyof S]: z.ZodOptional<S[K]>;
  };

/**
 * A style patch: what a run overrides, or what `text.setStyle` changes. Objects merge field by
 * field (a run may change only the font's weight); lists (`strokes`, `fill.stops`) and other
 * values replace.
 */
export const RunStyle = z.strictObject({
  font: z.strictObject(optional(fontFields)).optional(),
  size: z.number().min(0).max(4000).optional(),
  letterSpacing: z.number().min(-1).max(4).optional(),
  case: z.enum(TEXT_CASES).optional(),
  fill: z.strictObject(optional(fillFields)).optional(),
  strokes: z.array(Stroke).max(MAX_STROKES).optional(),
  shadow: z.strictObject(optional(shadowFields)).optional(),
  glow: z.strictObject(optional(glowFields)).optional(),
  box: z.strictObject(optional(boxFields)).optional(),
});
export type RunStyleValue = z.output<typeof RunStyle>;

/** The style patch `text.setStyle` takes for a whole text: a run's fields plus the line ones. */
export const StylePatch = RunStyle.extend({
  lineSpacing: z.number().min(0.25).max(8).optional(),
  align: z.enum(TEXT_ALIGNS).optional(),
});
export type StylePatchValue = z.output<typeof StylePatch>;

/** Style overrides over [start, end) of the content, in UTF-16 code units. */
export const TextRun = z.strictObject({
  start: z.int().min(0),
  end: z.int().min(1),
  style: RunStyle,
});
export type TextRunValue = z.output<typeof TextRun>;

/** How a text block is sized: to its longest line, or to a fixed width it wraps within. */
export const BOX_MODES = ["auto", "fixed"] as const;

/**
 * The `text` component's fields. Keyframes sit under the component's `keys` by style path
 * ("style.size", "style.fill.color", "style.strokes.0.width"): numbers, number pairs and colours
 * can be keyed, and a keyed value applies to the whole text, over any run's override of it.
 */
export const textFields = {
  content: z.string().max(MAX_TEXT_LENGTH).default(""),
  style: TextStyle.prefault({}),
  /** Sorted, not overlapping, not empty, within the content; touching runs differ. */
  runs: z.array(TextRun).default([]),
  boxMode: z.enum(BOX_MODES).default("auto"),
  /** The block's width in style units when `boxMode` is "fixed": lines wrap within it. */
  width: z.number().min(1).max(40_000).default(960),
};

/** How a counter's whole part is grouped in thousands; "period" also makes the decimal mark ",". */
export const COUNTER_GROUPINGS = ["none", "comma", "period", "space"] as const;
export type CounterGrouping = (typeof COUNTER_GROUPINGS)[number];

/**
 * The `counter` component (version 30, S7.6, decision 0044): a text clip holding it shows `value`
 * as a number instead of its content. `value` can be keyed or driven by an expression.
 */
export const counterFields = {
  value: z.number().min(-1e15).max(1e15).default(0),
  /** Digits after the decimal mark (the value is rounded to them). */
  decimals: z.int().min(0).max(6).default(0),
  prefix: z.string().max(32).default(""),
  suffix: z.string().max(32).default(""),
  grouping: z.enum(COUNTER_GROUPINGS).default("comma"),
};

// --- animators (S4.5) ---

export const ANIMATOR_UNITS = ["character", "word", "line", "all"] as const;
export type AnimatorUnit = (typeof ANIMATOR_UNITS)[number];
export const ANIMATOR_ORDERS = ["forward", "backward", "center", "edges", "random"] as const;
export type AnimatorOrder = (typeof ANIMATOR_ORDERS)[number];
export const ANIMATOR_EASINGS = ["linear", "hold", "easeIn", "easeOut", "easeInOut"] as const;

/** How a key's value moves on to the next: a named easing, "hold", or a cubic Bézier. */
export const AnimatorEase = z.union([
  z.enum(ANIMATOR_EASINGS),
  z.tuple([
    z.number().min(0).max(1),
    z.number().min(-2).max(3),
    z.number().min(0).max(1),
    z.number().min(-2).max(3),
  ]),
]);
export type AnimatorEaseValue = z.output<typeof AnimatorEase>;

function animatorKeys<V extends z.ZodType>(value: V) {
  return z
    .array(
      z.strictObject({
        /** When, over the unit's own progress: 0 its start, 1 its end. */
        t: z.number().min(0).max(1),
        v: value,
        ease: AnimatorEase.default("linear"),
      }),
    )
    .min(1)
    .max(64)
    .refine(
      (keys) => keys.every((k, i) => i === 0 || (keys[i - 1] as { t: number }).t <= k.t),
      "keys must be in time order",
    );
}

const Em = z.number().min(-100).max(100);
const Factor = z.number().min(0).max(100);

/**
 * What an animator moves, each keyed over a unit's progress. Values are relative to the glyph as
 * laid out: `position` adds [x right, y down] in em (of the unit's font size); `scale` multiplies
 * (one number or [x, y]) and `rotation` adds degrees clockwise, both about the unit's centre;
 * `opacity` multiplies; `fill`, `stroke` and `shadow` mix the glyph's colours toward a colour by
 * its alpha ("#ff000080": half way to red); `box` draws a box behind the unit in that colour (its
 * alpha the box's opacity); `blur` blurs by that many em.
 */
export const AnimatorProperties = z
  .strictObject({
    position: animatorKeys(z.tuple([Em, Em])).optional(),
    scale: animatorKeys(z.union([Factor, z.tuple([Factor, Factor])])).optional(),
    rotation: animatorKeys(z.number().min(-36_000).max(36_000)).optional(),
    opacity: animatorKeys(z.number().min(0).max(1)).optional(),
    fill: animatorKeys(Colour).optional(),
    stroke: animatorKeys(Colour).optional(),
    shadow: animatorKeys(Colour).optional(),
    box: animatorKeys(Colour).optional(),
    blur: animatorKeys(z.number().min(0).max(10)).optional(),
  })
  .refine((p) => Object.keys(p).length > 0, "must animate at least one property");
export type AnimatorPropertiesValue = z.output<typeof AnimatorProperties>;
export const ANIMATOR_PROPERTIES = [
  "position",
  "scale",
  "rotation",
  "opacity",
  "fill",
  "stroke",
  "shadow",
  "box",
  "blur",
] as const;

/**
 * An animator (text-animation.ts says exactly how it evaluates): the text is cut into `unit`s
 * (characters, words, lines, or all of it as one), ordered by `order` (`random` shuffled by
 * `seed`); a range moves over them during [`start`, `end`) of the animation's time, and each
 * unit runs `properties` over its own progress while the range passes it. `spread` is how far
 * apart units start: 0 all together, 1 one after another.
 */
export const Animator = z
  .strictObject({
    unit: z.enum(ANIMATOR_UNITS).default("character"),
    order: z.enum(ANIMATOR_ORDERS).default("forward"),
    seed: z.int().min(0).max(0xffffffff).default(0),
    start: z.number().min(0).max(1).default(0),
    end: z.number().min(0).max(1).default(1),
    spread: z.number().min(0).max(1).default(0),
    properties: AnimatorProperties,
  })
  .refine((a) => a.start < a.end, { message: "`start` must come before `end`", path: ["end"] });
export type AnimatorValue = z.output<typeof Animator>;

export const TEXT_ANIMATION_SLOTS = ["in", "out", "loop"] as const;
export type TextAnimationSlot = (typeof TEXT_ANIMATION_SLOTS)[number];

const VERSION = z.string().regex(/^\d+\.\d+\.\d+$/, "must be MAJOR.MINOR.PATCH");

/**
 * One slot's animation: its own animators, or a pack's `textAnimation` item pinned like an
 * effect's (`pack`, `item`, `version`; the project's `packs` lists every pack but `builtin.`
 * ones). `duration` is flicks: how long an in or out animation runs, or one cycle of a loop.
 */
export const TextAnimationUse = z
  .strictObject({
    duration: z.int().positive(),
    pack: z.string().min(1).max(64).optional(),
    item: z.string().min(1).max(64).optional(),
    version: VERSION.optional(),
    animators: z.array(Animator).min(1).max(16).optional(),
  })
  .refine(
    (u) =>
      (u.animators !== undefined) !==
      (u.pack !== undefined && u.item !== undefined && u.version !== undefined),
    "needs either `animators` or all of `pack`, `item` and `version`",
  )
  .refine(
    (u) => u.animators === undefined || (u.pack ?? u.item ?? u.version) === undefined,
    "has both `animators` and a pack item",
  );
export type TextAnimationUseValue = z.output<typeof TextAnimationUse>;

/** The `textAnimation` component's fields: one optional animation per slot. */
export const textAnimationFields = {
  in: TextAnimationUse.optional(),
  out: TextAnimationUse.optional(),
  loop: TextAnimationUse.optional(),
};

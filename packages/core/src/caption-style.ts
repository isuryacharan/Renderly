// Caption styles (S4.8, docs/decisions/0020-caption-styles.md): how a caption clip is drawn. A
// caption clip (captions.ts) holds words with times; at a time, its page on screen becomes a text
// layer drawn by the one text path (evaluate.ts `frameTextAt`, the engine's text scene), styled by
// a caption style:
//
// - `base`: the text style (a patch over `DEFAULT_CAPTION_TEXT_STYLE`), unless the clip has a
//   `text` component of its own, whose style then wins;
// - `emphasis`: a style patch for words marked `emphasis`;
// - `words`: animators bound to word timing (`CaptionAnimator`, evaluated in text-animation.ts);
// - `pageIn`, `pageOut`: ordinary text animators run over the start and end of each page;
// - `placement`: where the block sits in the frame (lower centre inside the title-safe area by
//   default) and how wide it may be;
// - `show`: the whole page, or only the word being spoken.
//
// A caption clip names its style with a `captionStyle` component ({pack, item, version}), pinned
// like an effect's pack (builtin. packs never are). Its own changes sit in a `captionLook`
// component (version 17): a text style patch over the style's base and placement fields over the
// style's placement, so choosing another style keeps them. The core does not read packs: the caller of
// `evaluateSequence` resolves the item to a `CaptionStyleValue` (the editor from the item's pack,
// the golden page from its cases). Durations are integer flicks here; pack items say seconds.

import { z } from "./zod";
import { registerComponent } from "./components";
import { mergeStyle } from "./text";
import {
  Animator,
  AnimatorProperties,
  RunStyle,
  StylePatch,
  TextStyle,
  type TextStyleValue,
} from "./text-schema";
import { FLICKS_PER_SECOND } from "./time";

const VERSION = z.string().regex(/^\d+\.\d+\.\d+$/, "must be MAJOR.MINOR.PATCH");

/** A caption clip's style: a `captionStyle` pack item (version 16). */
export const CaptionStyleRef = z.strictObject({
  pack: z.string().min(1).max(64),
  item: z.string().min(1).max(64),
  version: VERSION,
});
export type CaptionStyleRefValue = z.infer<typeof CaptionStyleRef>;

registerComponent("captionStyle", CaptionStyleRef.shape, { still: true });

/** `pack/item@version` of a caption style reference. */
export const captionStyleKey = (ref: CaptionStyleRefValue) =>
  `${ref.pack}/${ref.item}@${ref.version}`;

// --- the style ---

export const CAPTION_ANCHORS = ["bottom", "middle", "top"] as const;
export const CAPTION_SIDES = ["center", "left", "right"] as const;

/**
 * Where a caption block sits: its bottom (top, middle) `margin` of the frame's height from that
 * edge, its side `sideMargin` of the frame's width from the left or right edge (or centred), and
 * scaled down to fit when wider than `maxWidth` of the frame's width. The defaults keep it in the
 * title-safe area (90% of the frame).
 */
export const CaptionPlacement = z.strictObject({
  anchor: z.enum(CAPTION_ANCHORS).default("bottom"),
  margin: z.number().min(0).max(0.45).default(0.1),
  side: z.enum(CAPTION_SIDES).default("center"),
  sideMargin: z.number().min(0).max(0.45).default(0.1),
  maxWidth: z.number().min(0.1).max(1).default(0.9),
});
export type CaptionPlacementValue = z.output<typeof CaptionPlacement>;

/** Placement fields a caption clip sets over its style's (`captionLook`); the rest is the style's. */
export const CaptionPlacementPatch = z.strictObject({
  anchor: z.enum(CAPTION_ANCHORS).optional(),
  margin: z.number().min(0).max(0.45).optional(),
  side: z.enum(CAPTION_SIDES).optional(),
  sideMargin: z.number().min(0).max(0.45).optional(),
  maxWidth: z.number().min(0.1).max(1).optional(),
});
export type CaptionPlacementPatchValue = z.output<typeof CaptionPlacementPatch>;

/**
 * A caption clip's own look (version 17): `style` is merged over its caption style's base text
 * style (and so under the emphasis style), `placement` over the style's placement. Never keyed:
 * captions animate through their style. Left off the clip when it changes nothing.
 */
export const CaptionLook = z.strictObject({
  style: StylePatch.default({}),
  placement: CaptionPlacementPatch.default({}),
});
export type CaptionLookValue = z.output<typeof CaptionLook>;

registerComponent("captionLook", CaptionLook.shape, { still: true });

/** Which words an animator acts on, by where the spoken word is. */
export const CAPTION_SELECTS = ["all", "active", "spoken", "upcoming", "notActive"] as const;
/** How a selected unit's progress runs: over its word's own time, or from its word's start. */
export const CAPTION_DRIVES = ["word", "enter"] as const;

/**
 * An animator bound to word timing. At a time, the active word is the last word of the page that
 * has started (held through pauses between words); words before it are spoken, after it upcoming.
 * Each selected unit (a word, or a character of a word) runs `properties` (the text animators'
 * properties) over its progress u:
 * - `drive: "word"`: u runs 0..1 over its word's own time (0 before it, 1 after it); a character
 *   takes its share of the word in reading order, so a highlight sweeps through the word;
 * - `drive: "enter"`: u runs 0..1 over `duration` from its word's start (0 before it).
 * `emphasis` narrows the selection to emphasised words ("only") or the others ("none").
 */
export const CaptionAnimator = z.strictObject({
  unit: z.enum(["word", "character"]).default("word"),
  select: z.enum(CAPTION_SELECTS).default("all"),
  emphasis: z.enum(["any", "only", "none"]).default("any"),
  drive: z.enum(CAPTION_DRIVES).default("word"),
  /** Flicks: how long an "enter" drive runs. */
  duration: z
    .int()
    .positive()
    .default(FLICKS_PER_SECOND * 0.3),
  properties: AnimatorProperties,
});
export type CaptionAnimatorValue = z.output<typeof CaptionAnimator>;

/** A page animation: text animators over the first (in) or last (out) `duration` of a page. */
export const CaptionPageAnimation = z.strictObject({
  duration: z.int().positive(),
  animators: z.array(Animator).min(1).max(16),
});
export type CaptionPageAnimationValue = z.output<typeof CaptionPageAnimation>;

export const CaptionStyle = z.strictObject({
  /** The text style, over `DEFAULT_CAPTION_TEXT_STYLE`. */
  base: StylePatch.default({}),
  /** Over the base style for emphasised words. */
  emphasis: RunStyle.optional(),
  words: z.array(CaptionAnimator).max(16).default([]),
  pageIn: CaptionPageAnimation.optional(),
  pageOut: CaptionPageAnimation.optional(),
  placement: CaptionPlacement.prefault({}),
  /** The whole page, or the active word alone. */
  show: z.enum(["page", "word"]).default("page"),
});
export type CaptionStyleValue = z.output<typeof CaptionStyle>;

/**
 * Captions with no style of their own: Geist semibold, 64 units (64 px at 1080p), white with a
 * black outline and a soft shadow, centred. Scripts Geist lacks fall back to the fonts the editor
 * gives for them (Noto Sans Arabic, Noto Sans Devanagari, ...: see `captionScriptFamilies`).
 */
export const DEFAULT_CAPTION_TEXT_STYLE: TextStyleValue = TextStyle.parse({
  font: { family: "Geist", weight: 600 },
  size: 64,
  lineSpacing: 1.25,
  strokes: [{ color: "#000000", width: 5, position: "outside" }],
  shadow: { enabled: true, color: "#00000099", offset: [0, 4], blur: 10 },
});

/** The style captions have when their clip names none, or one that cannot be found. */
export const DEFAULT_CAPTION_STYLE: CaptionStyleValue = CaptionStyle.parse({});

/** A caption style's full text style: its base patch over the default. */
export const captionBaseStyle = (style: CaptionStyleValue): TextStyleValue =>
  mergeStyle(DEFAULT_CAPTION_TEXT_STYLE, style.base);

// --- placement ---

/**
 * Where a caption block of `block` layout pixels (drawn at `scale`) goes in a frame of `frame`
 * pixels: the offset of its centre from the frame's centre as fractions of the frame (the
 * transform's x and y), and a factor that shrinks it to fit `maxWidth`.
 */
export function captionPlacement(
  placement: CaptionPlacementValue,
  block: { width: number; height: number },
  frame: { width: number; height: number },
  scale: { x: number; y: number } = { x: 1, y: 1 },
): { x: number; y: number; fit: number } {
  const room = placement.maxWidth * frame.width;
  const drawn = block.width * Math.abs(scale.x);
  const fit = drawn > room && drawn > 0 ? room / drawn : 1;
  const w = (drawn * fit) / frame.width;
  const h = (block.height * Math.abs(scale.y) * fit) / frame.height;
  const x =
    placement.side === "center"
      ? 0
      : placement.side === "left"
        ? -0.5 + placement.sideMargin + w / 2
        : 0.5 - placement.sideMargin - w / 2;
  const y =
    placement.anchor === "middle"
      ? 0
      : placement.anchor === "bottom"
        ? 0.5 - placement.margin - h / 2
        : -0.5 + placement.margin + h / 2;
  return { x, y, fit };
}

// --- fonts per script ---

/** Script ranges caption fonts are chosen for, with the Noto family that covers each. */
const SCRIPT_FAMILIES: readonly [RegExp, string][] = [
  [/\p{Script=Arabic}/u, "Noto Sans Arabic"],
  [/\p{Script=Hebrew}/u, "Noto Sans Hebrew"],
  [/\p{Script=Devanagari}/u, "Noto Sans Devanagari"],
  [/\p{Script=Bengali}/u, "Noto Sans Bengali"],
  [/\p{Script=Tamil}/u, "Noto Sans Tamil"],
  [/\p{Script=Telugu}/u, "Noto Sans Telugu"],
  [/\p{Script=Gujarati}/u, "Noto Sans Gujarati"],
  [/\p{Script=Gurmukhi}/u, "Noto Sans Gurmukhi"],
  [/\p{Script=Kannada}/u, "Noto Sans Kannada"],
  [/\p{Script=Malayalam}/u, "Noto Sans Malayalam"],
  [/\p{Script=Thai}/u, "Noto Sans Thai"],
  [/\p{Script=Hangul}/u, "Noto Sans KR"],
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, "Noto Sans JP"],
  [/\p{Script=Han}/u, "Noto Sans SC"],
  [/[\p{Script=Cyrillic}\p{Script=Greek}]/u, "Noto Sans"],
];

/**
 * The fallback families caption words in other scripts need, in a fixed order: the Noto family
 * of each script the words use that a Latin caption font does not cover. The editor gives these
 * fonts with the style's own, so Arabic or Hindi captions draw in a font made for them.
 */
export function captionScriptFamilies(words: readonly { text: string }[]): string[] {
  const found = new Set<string>();
  for (const word of words)
    for (const [pattern, family] of SCRIPT_FAMILIES)
      if (!found.has(family) && pattern.test(word.text)) found.add(family);
  return SCRIPT_FAMILIES.map(([, family]) => family).filter((f) => found.has(f));
}

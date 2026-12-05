// Golden frames for caption styles (S4.8), used by golden-text.ts: every style of the app's own
// `builtin.captions` pack drawn on a caption page at two times (the GPU against the CPU reference
// drawing the same scene), Arabic and Hindi captions (right to left, conjuncts), and each style in
// the determinism check (frame N cold equals frame N after frames 0 to N).
//
// The golden page has the Noto files only, so each style's font is replaced by Noto Sans (other
// scripts fall back to Noto Sans Arabic and Noto Sans Devanagari) and its size scaled for the
// 320×180 frame. Placement, animators, emphasis, page animations are the style's own. The styles
// reach the renderer as text items by key (`textItems`), as the editor gives them; the texts name
// them as `golden.captions/<id>@1.0.0` (the emphasis style without its font).

import {
  captionBaseStyle,
  paginate,
  DEFAULT_PAGING,
  type CaptionStyleValue,
  type CaptionWordValue,
  type GraphText,
} from "@renderly/core";
import {
  captionStyleFromItem,
  type CaptionStyleItemData,
  type TextItemData,
} from "@renderly/engine";

const S = 705_600_000;

const FILES = import.meta.glob("../../../packs/builtin/captions/styles/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** A built-in caption style on the golden page: its key, its item as given, its style. */
export interface GoldenCaptionStyle {
  key: string;
  item: TextItemData;
  style: CaptionStyleValue;
}

/** A caption style item for a page with the Noto fonts only: its emphasis keeps no font. */
export function pageCaptionStyle(key: string, item: unknown): GoldenCaptionStyle {
  const def = structuredClone(item) as CaptionStyleItemData & { emphasis?: { font?: unknown } };
  if (def.emphasis) delete def.emphasis.font;
  return { key, item: { type: "captionStyle", hash: "", def }, style: captionStyleFromItem(def) };
}

/** The built-in caption styles, by item id, as the golden page gives them. */
export function builtinCaptionStyles(): Record<string, GoldenCaptionStyle> {
  const out: Record<string, GoldenCaptionStyle> = {};
  for (const text of Object.values(FILES)) {
    const def = JSON.parse(text) as { id: string };
    out[def.id] = pageCaptionStyle(`golden.captions/${def.id}@1.0.0`, def);
  }
  return out;
}

/** The styles as text items, by key. */
export const captionItems = (styles: Record<string, GoldenCaptionStyle>) =>
  Object.fromEntries(Object.values(styles).map((s) => [s.key, s.item]));

/** Words timed one every `step` seconds, each `length` long, paginated as the editor does. */
export function timedWords(texts: string[], step: number, length: number, emphasis: number[] = []) {
  const words: CaptionWordValue[] = texts.map((text, i) => ({
    start: Math.round(i * step * S),
    end: Math.round((i * step + length) * S),
    text,
    ...(emphasis.includes(i) ? { emphasis: true as const } : {}),
  }));
  const breaks = paginate(words, { ...DEFAULT_PAGING, maxChars: 18, pauseGap: 0 });
  return words.map((w, i) => (breaks[i] ? { ...w, br: breaks[i] } : w));
}

/**
 * A caption clip's graph text in `style`, with the golden page's fonts: Noto Sans for the style's
 * family, sizes scaled by `scale`.
 */
export function captionText(
  words: CaptionWordValue[],
  { key, style }: GoldenCaptionStyle,
  scale = 2.6,
): GraphText {
  // The clip's own text style (the style's base in Noto Sans, scaled) wins over the base.
  const base = captionBaseStyle(style);
  const font = { family: "Noto Sans", weight: 400, italic: false };
  const span = (words.at(-1)?.end ?? 0) + S;
  return {
    content: "",
    style: {
      ...base,
      font,
      size: base.size * scale,
      strokes: base.strokes.map((s) => ({ ...s, width: s.width * scale })),
      box: { ...base.box, padding: [base.box.padding[0] * scale, base.box.padding[1] * scale] },
    },
    runs: [],
    boxMode: "auto",
    width: 960,
    duration: span,
    caption: {
      words,
      in: 0,
      timing: { duration: span, span },
      item: { key, hash: "" },
      ownStyle: true,
    },
  };
}

/** The words each style is shown with: English, one emphasised word. */
export const ENGLISH = ["Captions", "follow", "every", "spoken", "word", "here."];
export const ARABIC = ["مرحبا", "بكم", "في", "عالم", "الترجمة"];
export const HINDI = ["क्षेत्र", "में", "स्वागत", "है", "मित्रों"];

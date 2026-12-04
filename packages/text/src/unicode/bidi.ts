// Bidirectional text (UAX #9). Embedding levels come from `bidi-js` (rules P through I); line
// reordering (L1 trailing whitespace, L2 reversal) is done here on runs of glyphs.

import bidiFactory from "bidi-js";

const bidi = bidiFactory();

export type Direction = "auto" | "ltr" | "rtl";

export interface BidiParagraph {
  /** The embedding level of every UTF-16 unit. */
  levels: Uint8Array;
  /** The paragraph's base level: 0 left to right, 1 right to left. */
  level: number;
}

/** Embedding levels of one paragraph (no paragraph separators inside). */
export function bidiParagraph(text: string, direction: Direction): BidiParagraph {
  if (direction !== "rtl" && isAllLeftToRight(text))
    return { levels: new Uint8Array(text.length), level: 0 };
  const result = bidi.getEmbeddingLevels(text, direction);
  const level = result.paragraphs[0]?.level ?? (direction === "rtl" ? 1 : 0);
  return { levels: result.levels, level };
}

/** Text with no strong right-to-left characters or controls (a fast path for most titles). */
function isAllLeftToRight(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x590) continue;
    if (c >= 0x590 && c <= 0x8ff) return false; // Hebrew, Arabic, Syriac, Thaana, NKo, …
    if (c >= 0x200e && c <= 0x200f) return false;
    if (c >= 0x202a && c <= 0x202e) return false;
    if (c >= 0x2066 && c <= 0x2069) return false;
    if (c >= 0xfb1d && c <= 0xfdff) return false;
    if (c >= 0xfe70 && c <= 0xfeff) return false;
    if (c >= 0xd800 && c <= 0xdbff) {
      const cp = text.codePointAt(i) as number;
      if (cp >= 0x10800 && cp <= 0x10fff) return false;
      if (cp >= 0x1e800 && cp <= 0x1efff) return false;
      i++;
    }
  }
  return true;
}

/** Whether a character is whitespace for rule L1 (types WS, S, B and isolate controls). */
export function isBidiWhitespace(char: string): boolean {
  const type = bidi.getBidiCharTypeName(char);
  return (
    type === "WS" ||
    type === "S" ||
    type === "B" ||
    type === "LRI" ||
    type === "RLI" ||
    type === "FSI" ||
    type === "PDI"
  );
}

/**
 * Rule L2: the visual order of runs given their levels in logical order. From the highest level
 * down to the lowest odd level, every maximal sequence of runs at that level or higher is
 * reversed. Returns run indices, left to right.
 */
export function visualOrder(levels: readonly number[]): number[] {
  const order = levels.map((_, i) => i);
  if (levels.length < 2) return order;
  let highest = 0;
  let lowestOdd = 255;
  for (const l of levels) {
    highest = Math.max(highest, l);
    if (l & 1) lowestOdd = Math.min(lowestOdd, l);
  }
  for (let level = highest; level >= lowestOdd && level > 0; level--) {
    for (let i = 0; i < order.length;) {
      if ((levels[order[i] as number] as number) < level) {
        i++;
        continue;
      }
      let j = i;
      while (j < order.length && (levels[order[j] as number] as number) >= level) j++;
      const slice = order.slice(i, j).reverse();
      for (let k = 0; k < slice.length; k++) order[i + k] = slice[k] as number;
      i = j;
    }
  }
  return order;
}

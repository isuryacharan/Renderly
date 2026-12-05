// Grapheme clusters and words (UAX #29, through Intl.Segmenter) and line-break opportunities
// (UAX #14, through the `linebreak` package, plus dictionary word boundaries from
// Intl.Segmenter for scripts written without spaces, such as Thai and Khmer).

import { LineBreaker } from "linebreak";
import { DICTIONARY_SCRIPTS, scriptOf } from "./script";

let graphemeSegmenter: Intl.Segmenter | null = null;
const wordSegmenters = new Map<string, Intl.Segmenter>();

function wordSegmenter(language: string | undefined): Intl.Segmenter {
  const key = language ?? "";
  let s = wordSegmenters.get(key);
  if (!s) {
    s = new Intl.Segmenter(language || undefined, { granularity: "word" });
    wordSegmenters.set(key, s);
  }
  return s;
}

/** Boundaries as UTF-16 offsets: `starts[i]` is where segment i begins; `index[u]` is the segment of unit u. */
export interface Segmentation {
  starts: number[];
  index: Int32Array;
}

/** Grapheme clusters of `text`. */
export function graphemes(text: string): Segmentation {
  const index = new Int32Array(text.length);
  const starts: number[] = [];
  // Fast path: Latin-1 without CR and combining marks is one grapheme per unit.
  let simple = true;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0x300 || c === 13) {
      simple = false;
      break;
    }
  }
  if (simple) {
    for (let i = 0; i < text.length; i++) {
      starts.push(i);
      index[i] = i;
    }
    return { starts, index };
  }
  graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  let n = 0;
  for (const s of graphemeSegmenter.segment(text)) {
    starts.push(s.index);
    index.fill(n, s.index, s.index + s.segment.length);
    n++;
  }
  return { starts, index };
}

/**
 * Words of `text`: `index[u]` is the word of unit u, or -1 for spaces and punctuation between
 * words. `starts` lists only word-like segments.
 */
export function words(text: string, language?: string): Segmentation {
  const index = new Int32Array(text.length).fill(-1);
  const starts: number[] = [];
  for (const s of wordSegmenter(language).segment(text)) {
    if (!s.isWordLike) continue;
    index.fill(starts.length, s.index, s.index + s.segment.length);
    starts.push(s.index);
  }
  return { starts, index };
}

export interface BreakOpportunity {
  /** A line may start at this UTF-16 offset. */
  position: number;
  /** The break is mandatory (a hard line break before it). */
  required: boolean;
}

/** Line-break opportunities of `text`, in order, ending with text.length. */
export function lineBreaks(text: string, language?: string): BreakOpportunity[] {
  const out: BreakOpportunity[] = [];
  const breaker = new LineBreaker(text);
  for (let b = breaker.nextBreak(); b; b = breaker.nextBreak())
    out.push({ position: b.position, required: b.required });
  // Runs of dictionary scripts get the word boundaries inside them.
  const extra: number[] = [];
  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i) as number;
    if (!DICTIONARY_SCRIPTS.has(scriptOf(cp))) {
      i += cp > 0xffff ? 2 : 1;
      continue;
    }
    let end = i;
    while (end < text.length) {
      const c = text.codePointAt(end) as number;
      const s = scriptOf(c);
      if (!DICTIONARY_SCRIPTS.has(s) && s !== "Zinh") break;
      end += c > 0xffff ? 2 : 1;
    }
    for (const seg of wordSegmenter(language ?? "th").segment(text.slice(i, end)))
      if (seg.index > 0) extra.push(i + seg.index);
    i = end;
  }
  if (extra.length) {
    const have = new Set(out.map((b) => b.position));
    for (const p of extra) if (!have.has(p)) out.push({ position: p, required: false });
    out.sort((a, b) => a.position - b.position);
  }
  return out;
}

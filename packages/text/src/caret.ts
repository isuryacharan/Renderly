// Carets, selections and hit-testing over a laid-out text (S4.4, on-canvas text editing).
//
// A caret is a logical offset (UTF-16) plus an affinity: which grapheme it is attached to. At
// most offsets the two agree on one place on screen; where they do not (the end of a wrapped line
// and the start of the next, or the edge between a left-to-right and a right-to-left run), the
// affinity says which: "backward" is the grapheme before the offset (the caret sits at its
// logical end), "forward" the grapheme after it (at its logical start).
//
// Movement rules (the owner may change them; docs/decisions/0017-text-editing.md):
// - Left and Right move visually, one grapheme on screen at a time, also inside right-to-left
//   and mixed text: Right always moves the caret to the right. Past the end of a line they go
//   on to the next line in reading order (Right in a left-to-right paragraph goes to the next
//   line's left end; in a right-to-left paragraph to the previous line's left end).
// - Word movement is logical: forward in reading order to the start of the next word, backward
//   to the start of the word; Ctrl+Right is forward in a left-to-right paragraph and backward in
//   a right-to-left one.
// - Up and Down keep a goal x; Home and End go to the logical start and end of the line.
// - Selections are logical ranges; they are drawn as one rectangle per visual stretch, so a
//   selection across a direction change may show as several pieces.

import type { TextLayout } from "./layout";
import { graphemes, words, type Segmentation } from "./unicode/segments";

export type Affinity = "backward" | "forward";

export interface Caret {
  offset: number;
  affinity: Affinity;
}

/** One grapheme as drawn: its source range, its box in layout pixels and its direction. */
export interface CaretCluster {
  start: number;
  end: number;
  /** Left and right edges, layout pixels. */
  x0: number;
  x1: number;
  /** Bidi level: odd is right to left. */
  level: number;
  line: number;
}

/** A text's grapheme clusters and words: what logical movement needs, without a layout. */
export interface TextSegments {
  text: string;
  graphemes: Segmentation;
  words: Segmentation;
}

/** Segments a text for logical movement (deleting, word steps) when there is no layout. */
export function textSegments(text: string, language?: string): TextSegments {
  return { text, graphemes: graphemes(text), words: words(text, language) };
}

/** Everything caret code needs from a layout, worked out once per layout. */
export interface CaretMap extends TextSegments {
  layout: TextLayout;
  /** Line by line, each line's graphemes left to right. */
  clusters: CaretCluster[];
  /** Each line's clusters: [from, to) in `clusters`. */
  lines: [number, number][];
  /** Index into `clusters` per grapheme (-1 when the grapheme is not drawn: a line break). */
  byGrapheme: Int32Array;
}

export interface CaretRect {
  x: number;
  top: number;
  height: number;
  line: number;
}

export interface SelectionRect {
  x: number;
  y: number;
  width: number;
  height: number;
  line: number;
}

const rtl = (level: number) => (level & 1) === 1;
const isHardBreak = (c: number) => c === 10 || c === 13 || c === 0x2028 || c === 0x2029;
const isWhite = (c: number) =>
  c === 32 || c === 9 || c === 0xa0 || c === 0x3000 || isHardBreak(c) || c === 0x200b;

/** Works out the drawn graphemes of a layout. */
export function caretMap(layout: TextLayout, language?: string): CaretMap {
  const text = layout.text;
  const g = graphemes(text);
  const w = words(text, language);
  const clusters: CaretCluster[] = [];
  const lines: [number, number][] = [];
  const byGrapheme = new Int32Array(g.starts.length).fill(-1);
  const graphemeEnd = (k: number) => g.starts[k + 1] ?? text.length;

  layout.lines.forEach((line, lineIndex) => {
    const from = clusters.length;
    for (let r = line.runStart; r < line.runEnd; r++) {
      const run = layout.runs[r];
      if (!run) continue;
      let pen = run.x;
      let i = run.glyphStart;
      while (i < run.glyphEnd) {
        // A HarfBuzz cluster: consecutive glyphs with the same source range.
        const first = layout.glyphs[i];
        if (!first) break;
        let x1 = pen;
        let j = i;
        while (j < run.glyphEnd && layout.glyphs[j]?.start === first.start) {
          x1 += layout.glyphs[j]?.advance ?? 0;
          j++;
        }
        // Its graphemes share its width (a ligature of two letters gives each half).
        const kFirst = g.index[first.start] ?? 0;
        let kLast = kFirst;
        while (graphemeEnd(kLast) < first.end) kLast++;
        const count = kLast - kFirst + 1;
        const step = (x1 - pen) / count;
        for (let n = 0; n < count; n++) {
          const k = rtl(run.level) ? kLast - n : kFirst + n;
          const x0 = pen + step * n;
          const previous = clusters[clusters.length - 1];
          // A grapheme split over two HarfBuzz clusters (rare) is one box.
          if (previous && clusters.length > from && byGrapheme[k] === clusters.length - 1) {
            previous.x1 = x0 + step;
            continue;
          }
          byGrapheme[k] = clusters.length;
          clusters.push({
            start: Math.max(g.starts[k] ?? 0, 0),
            end: graphemeEnd(k),
            x0,
            x1: x0 + step,
            level: run.level,
            line: lineIndex,
          });
        }
        pen = x1;
        i = j;
      }
    }
    lines.push([from, clusters.length]);
  });
  return { text, layout, clusters, lines, byGrapheme, graphemes: g, words: w };
}

type Attachment = { cluster: number; side: "left" | "right" } | { line: number };

/** The cluster index of the grapheme ending at `offset` (or starting at it), if drawn. */
function clusterEndingAt(map: CaretMap, offset: number): number {
  if (offset <= 0) return -1;
  const k = map.graphemes.index[offset - 1];
  if (k === undefined) return -1;
  const c = map.byGrapheme[k] ?? -1;
  return c >= 0 && map.clusters[c]?.end === offset ? c : -1;
}

function clusterStartingAt(map: CaretMap, offset: number): number {
  if (offset >= map.text.length) return -1;
  const k = map.graphemes.index[offset];
  if (k === undefined) return -1;
  const c = map.byGrapheme[k] ?? -1;
  return c >= 0 && map.clusters[c]?.start === offset ? c : -1;
}

/** The line holding a logical offset that has no drawn grapheme beside it (an empty line). */
function lineAt(map: CaretMap, offset: number): number {
  const lines = map.layout.lines;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line && offset >= line.start && offset <= line.end) return i;
  }
  return Math.max(0, lines.length - 1);
}

/** Which grapheme a caret is attached to, and on which side of it on screen. */
function attachment(map: CaretMap, caret: Caret): Attachment {
  const before = clusterEndingAt(map, caret.offset);
  const after = clusterStartingAt(map, caret.offset);
  const end = (c: number): Attachment => ({
    cluster: c,
    side: rtl(map.clusters[c]?.level ?? 0) ? "left" : "right",
  });
  const start = (c: number): Attachment => ({
    cluster: c,
    side: rtl(map.clusters[c]?.level ?? 0) ? "right" : "left",
  });
  if (caret.affinity === "backward") {
    if (before >= 0) return end(before);
    if (after >= 0) return start(after);
  } else {
    if (after >= 0) return start(after);
    if (before >= 0) return end(before);
  }
  return { line: lineAt(map, caret.offset) };
}

/** The caret that sits on one side of a cluster. */
function attach(map: CaretMap, c: number, side: "left" | "right"): Caret {
  const cluster = map.clusters[c] as CaretCluster;
  const logicalEnd = (side === "right") !== rtl(cluster.level);
  return logicalEnd
    ? { offset: cluster.end, affinity: "backward" }
    : { offset: cluster.start, affinity: "forward" };
}

/** The line a caret is on. */
export function caretLine(map: CaretMap, caret: Caret): number {
  const a = attachment(map, caret);
  return "line" in a ? a.line : (map.clusters[a.cluster]?.line ?? 0);
}

/** Where a caret is drawn: its x and its line's top and height, layout pixels. */
export function caretRect(map: CaretMap, caret: Caret): CaretRect {
  const a = attachment(map, caret);
  let x: number;
  let lineIndex: number;
  if ("line" in a) {
    lineIndex = a.line;
    const line = map.layout.lines[lineIndex];
    x = line ? (line.level === 1 ? line.x + line.width : line.x) : 0;
  } else {
    const cluster = map.clusters[a.cluster] as CaretCluster;
    lineIndex = cluster.line;
    x = a.side === "left" ? cluster.x0 : cluster.x1;
  }
  const line = map.layout.lines[lineIndex];
  return { x, top: line?.top ?? 0, height: line?.height ?? 0, line: lineIndex };
}

/** The caret one grapheme to the left (-1) or right (+1) on screen. */
export function moveVisual(map: CaretMap, caret: Caret, dir: -1 | 1): Caret {
  const step = (from: Caret): Caret => {
    const a = attachment(map, from);
    const lineIndex = "line" in a ? a.line : (map.clusters[a.cluster]?.line ?? 0);
    const [lo, hi] = map.lines[lineIndex] ?? [0, 0];
    const p = "line" in a ? 0 : a.cluster - lo + (a.side === "right" ? 1 : 0);
    if (dir > 0 && p < hi - lo) return attach(map, lo + p, "right");
    if (dir < 0 && p > 0) return attach(map, lo + p - 1, "left");
    // Off the line's end: on to the next line in reading order.
    const level = map.layout.lines[lineIndex]?.level ?? 0;
    const next = lineIndex + (dir > 0 !== (level === 1) ? 1 : -1);
    const range = map.lines[next];
    const line = map.layout.lines[next];
    if (!range || !line) return from;
    const [f, t] = range;
    if (t === f) return { offset: line.start, affinity: "forward" };
    return dir > 0 ? attach(map, f, "left") : attach(map, t - 1, "right");
  };
  const moved = step(caret);
  // The end of a wrapped line and the start of the next are the same offset: one more step, so
  // every press moves through the text.
  if (moved.offset === caret.offset && caretLine(map, moved) !== caretLine(map, caret))
    return step(moved);
  return moved;
}

/** The grapheme boundary after (+1) or before (-1) an offset, in reading order. */
export function graphemeBoundary(map: TextSegments, offset: number, dir: -1 | 1): number {
  const starts = map.graphemes.starts;
  const length = map.text.length;
  if (dir > 0) {
    for (const s of starts) if (s > offset) return s;
    return length;
  }
  for (let i = starts.length - 1; i >= 0; i--)
    if ((starts[i] as number) < offset) return starts[i] as number;
  return 0;
}

/**
 * The offset a word away, in reading order: forward to the start of the next word (past the end
 * of this one and the spaces after it), backward to the start of this or the previous word.
 */
export function wordBoundary(map: TextSegments, offset: number, dir: -1 | 1): number {
  const text = map.text;
  const index = map.words.index;
  const n = text.length;
  let i = offset;
  if (dir > 0) {
    if (i < n && (index[i] as number) >= 0) {
      const w = index[i];
      while (i < n && index[i] === w) i++;
    } else while (i < n && (index[i] as number) < 0 && !isWhite(text.charCodeAt(i))) i++;
    while (i < n && isWhite(text.charCodeAt(i))) i++;
    return i === offset ? graphemeBoundary(map, offset, 1) : i;
  }
  while (i > 0 && isWhite(text.charCodeAt(i - 1))) i--;
  if (i > 0 && (index[i - 1] as number) >= 0) {
    const w = index[i - 1];
    while (i > 0 && index[i - 1] === w) i--;
  } else while (i > 0 && (index[i - 1] as number) < 0 && !isWhite(text.charCodeAt(i - 1))) i--;
  return i === offset ? graphemeBoundary(map, offset, -1) : i;
}

/** Ctrl+Left (-1) or Ctrl+Right (+1): a word in reading order, by the paragraph's direction. */
export function moveWord(map: CaretMap, caret: Caret, dir: -1 | 1): Caret {
  const level = map.layout.lines[caretLine(map, caret)]?.level ?? 0;
  const logical = (level === 1 ? -dir : dir) as -1 | 1;
  return { offset: wordBoundary(map, caret.offset, logical), affinity: "forward" };
}

/** The caret nearest `x` on a line. */
export function hitTestLine(map: CaretMap, lineIndex: number, x: number): Caret {
  const [lo, hi] = map.lines[lineIndex] ?? [0, 0];
  const line = map.layout.lines[lineIndex];
  if (hi === lo) return { offset: line?.start ?? 0, affinity: "forward" };
  for (let c = lo; c < hi; c++) {
    const cluster = map.clusters[c] as CaretCluster;
    if (x < (cluster.x0 + cluster.x1) / 2) return attach(map, c, "left");
  }
  return attach(map, hi - 1, "right");
}

/** The caret nearest a point of the layout (pixels, y down from the first line's top). */
export function hitTest(map: CaretMap, x: number, y: number): Caret {
  const lines = map.layout.lines;
  let index = lines.length - 1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line && y < line.top + line.height) {
      index = i;
      break;
    }
  }
  return hitTestLine(map, Math.max(0, index), x);
}

/** Up (-1) or Down (+1) a line, keeping `goalX`; past the first or last line, its start or end. */
export function moveLine(map: CaretMap, caret: Caret, dir: -1 | 1, goalX: number): Caret {
  const next = caretLine(map, caret) + dir;
  if (next < 0) return { offset: 0, affinity: "forward" };
  if (next >= map.layout.lines.length) return { offset: map.text.length, affinity: "backward" };
  return hitTestLine(map, next, goalX);
}

/** Home (logical start of the caret's line) or End (its logical end). */
export function lineEdge(map: CaretMap, caret: Caret, edge: "start" | "end"): Caret {
  const line = map.layout.lines[caretLine(map, caret)];
  if (!line) return caret;
  if (edge === "start") return { offset: line.start, affinity: "forward" };
  return { offset: line.end, affinity: line.end > line.start ? "backward" : "forward" };
}

/** The rectangles that show a logical selection [a, b), one per visual stretch per line. */
export function selectionRects(map: CaretMap, a: number, b: number): SelectionRect[] {
  const start = Math.min(a, b);
  const end = Math.max(a, b);
  if (start === end) return [];
  const out: SelectionRect[] = [];
  const text = map.text;
  map.layout.lines.forEach((line, lineIndex) => {
    const [lo, hi] = map.lines[lineIndex] ?? [0, 0];
    let open: SelectionRect | null = null;
    for (let c = lo; c < hi; c++) {
      const cluster = map.clusters[c] as CaretCluster;
      const inside = cluster.start >= start && cluster.end <= end;
      if (!inside) {
        open = null;
        continue;
      }
      if (open && Math.abs(open.x + open.width - cluster.x0) < 0.5)
        open.width = cluster.x1 - open.x;
      else {
        open = {
          x: cluster.x0,
          y: line.top,
          width: cluster.x1 - cluster.x0,
          height: line.height,
          line: lineIndex,
        };
        out.push(open);
      }
    }
    // A selected line break shows as a sliver at the line's logical end.
    if (line.end < text.length && isHardBreak(text.charCodeAt(line.end)))
      if (line.end >= start && line.end < end) {
        const width = Math.max(2, line.height * 0.25);
        const x = line.level === 1 ? line.x - width : line.x + line.width;
        out.push({ x, y: line.top, width, height: line.height, line: lineIndex });
      }
  });
  return out;
}

/** The word around an offset (double-click), or the run of spaces or punctuation there. */
export function wordRange(map: TextSegments, offset: number): [number, number] {
  const text = map.text;
  const index = map.words.index;
  const n = text.length;
  if (n === 0) return [0, 0];
  let at = Math.min(offset, n - 1);
  // A click just past a word's end selects that word.
  if ((index[at] as number) < 0 && at > 0 && (index[at - 1] as number) >= 0 && offset === at)
    at = at - 1;
  if (isHardBreak(text.charCodeAt(at)) && at > 0) at--;
  const w = index[at] as number;
  const same =
    w >= 0
      ? (i: number) => index[i] === w
      : isWhite(text.charCodeAt(at))
        ? (i: number) =>
            (index[i] as number) < 0 &&
            isWhite(text.charCodeAt(i)) &&
            !isHardBreak(text.charCodeAt(i))
        : (i: number) => (index[i] as number) < 0 && !isWhite(text.charCodeAt(i));
  let s = at;
  let e = at + 1;
  while (s > 0 && same(s - 1)) s--;
  while (e < n && same(e)) e++;
  // Never split a grapheme.
  s = map.graphemes.starts[map.graphemes.index[s] as number] ?? s;
  if (e < n) e = map.graphemes.starts[map.graphemes.index[e] as number] ?? e;
  return [s, e];
}

/** The paragraph around an offset (triple-click): between hard line breaks. */
export function paragraphRange(map: TextSegments, offset: number): [number, number] {
  const text = map.text;
  let s = Math.min(offset, text.length);
  let e = s;
  while (s > 0 && !isHardBreak(text.charCodeAt(s - 1))) s--;
  while (e < text.length && !isHardBreak(text.charCodeAt(e))) e++;
  return [s, e];
}

// Carets over real layouts (Noto fonts from .cache/fonts; skipped when they are missing).

import { beforeAll, describe, expect, test } from "vitest";
import {
  caretLine,
  caretMap,
  caretRect,
  hitTest,
  lineEdge,
  moveLine,
  moveVisual,
  moveWord,
  paragraphRange,
  selectionRects,
  wordBoundary,
  wordRange,
  type Caret,
  type CaretMap,
} from "./caret";
import { TextEngine } from "./engine";
import type { TextInput, TextStyle } from "./layout";
import { haveFonts, testFonts } from "./test-fonts";

const style = (family = "Noto Sans", size = 48): TextStyle => ({
  font: { family, weight: 400, italic: false },
  size,
});

let engine: TextEngine;
const mapOf = async (text: string, extra: Partial<TextInput> = {}): Promise<CaretMap> => {
  const input: TextInput = { text, style: style(), ...extra };
  await engine.prepare(input);
  return caretMap(engine.layout(input));
};

/** Pen positions where each glyph cluster starts and ends, left to right, per line. */
function glyphEdges(map: CaretMap): Set<number> {
  const edges = new Set<number>();
  for (const run of map.layout.runs) {
    let pen = run.x;
    edges.add(Math.round(pen * 1000));
    for (let i = run.glyphStart; i < run.glyphEnd; i++) {
      pen += map.layout.glyphs[i]!.advance;
      edges.add(Math.round(pen * 1000));
    }
  }
  return edges;
}

/** Every caret reached by pressing Right (or Left) from `from` until it stops moving. */
function walk(map: CaretMap, from: Caret, dir: -1 | 1): Caret[] {
  const out = [from];
  for (let i = 0; i < 200; i++) {
    const next = moveVisual(map, out[out.length - 1]!, dir);
    const last = out[out.length - 1]!;
    if (next.offset === last.offset && next.affinity === last.affinity) break;
    out.push(next);
  }
  return out;
}

describe.skipIf(!haveFonts)("carets (Noto fonts)", () => {
  beforeAll(async () => {
    engine = await TextEngine.create(testFonts);
  });

  test("left to right: a caret after each grapheme sits on that glyph's right edge", async () => {
    const map = await mapOf("Hello, world");
    expect(map.clusters.length).toBe(12);
    const edges = glyphEdges(map);
    let pen = 0;
    for (let i = 1; i <= 12; i++) {
      pen += map.layout.glyphs[i - 1]!.advance;
      const r = caretRect(map, { offset: i, affinity: "backward" });
      expect(r.x).toBeCloseTo(pen, 6);
      expect(edges.has(Math.round(r.x * 1000))).toBe(true);
    }
    // Right walks every offset in order, each further right.
    const steps = walk(map, { offset: 0, affinity: "forward" }, 1);
    expect(steps.map((c) => c.offset)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const xs = steps.map((c) => caretRect(map, c).x);
    for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeGreaterThan(xs[i - 1]!);
    // Left walks back.
    expect(walk(map, steps[steps.length - 1]!, -1).map((c) => c.offset)).toEqual(
      [...steps.map((c) => c.offset)].reverse(),
    );
  });

  test("a ligature's two letters each get half of it", async () => {
    const map = await mapOf("fi");
    expect(map.layout.glyphs.length).toBe(1);
    expect(map.clusters.length).toBe(2);
    const w = map.layout.glyphs[0]!.advance;
    expect(caretRect(map, { offset: 1, affinity: "backward" }).x).toBeCloseTo(w / 2, 6);
  });

  test("right to left: Right moves the caret to the right, which is logically backward", async () => {
    const map = await mapOf("שלום עולם", { style: style("Noto Sans Hebrew") });
    expect(map.layout.lines[0]!.level).toBe(1);
    // The start of the text is on the right.
    const start = caretRect(map, { offset: 0, affinity: "forward" });
    expect(start.x).toBeCloseTo(map.layout.lines[0]!.x + map.layout.lines[0]!.width, 3);
    // Left from the start goes forward through the text, one grapheme a press.
    const left = walk(map, { offset: 0, affinity: "forward" }, -1);
    expect(left.map((c) => c.offset)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const xs = left.map((c) => caretRect(map, c).x);
    for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeLessThan(xs[i - 1]!);
    // Right from the end comes back.
    const right = walk(map, { offset: 9, affinity: "backward" }, 1);
    expect(right.map((c) => c.offset)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
    // Carets after each grapheme are on glyph edges.
    const edges = glyphEdges(map);
    for (const c of left) expect(edges.has(Math.round(caretRect(map, c).x * 1000))).toBe(true);
  });

  test("Arabic: carets fall on joined glyphs' edges, and Ctrl+Right moves backward", async () => {
    const text = "مرحبا بالعالم";
    const map = await mapOf(text, { style: style("Noto Sans Arabic") });
    const edges = glyphEdges(map);
    for (let i = 0; i <= text.length; i++) {
      if (map.graphemes.starts.includes(i) || i === text.length) {
        const r = caretRect(map, { offset: i, affinity: i === 0 ? "forward" : "backward" });
        expect(edges.has(Math.round(r.x * 1000))).toBe(true);
      }
    }
    // Words in reading order: Ctrl+Left goes forward in a right-to-left paragraph.
    expect(moveWord(map, { offset: 0, affinity: "forward" }, -1).offset).toBe(6);
    expect(moveWord(map, { offset: 6, affinity: "forward" }, 1).offset).toBe(0);
  });

  test("mixed directions: every grapheme is one press, and the boundary has two places", async () => {
    const text = "abc אבג def";
    const map = await mapOf(text, { style: style() });
    const steps = walk(map, { offset: 0, affinity: "forward" }, 1);
    // Twelve stops on screen for eleven graphemes plus the start.
    expect(steps.length).toBe(12);
    const xs = steps.map((c) => caretRect(map, c).x);
    for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeGreaterThan(xs[i - 1]!);
    // Visual order: a b c ␠ ג ב א ␠ d e f. After the space comes the Hebrew run's left end,
    // which is its logical end (after ג).
    expect(steps[4]).toEqual({ offset: 4, affinity: "backward" });
    expect(steps[5]).toEqual({ offset: 6, affinity: "forward" });
    expect(steps[7]).toEqual({ offset: 4, affinity: "forward" });
    // Offset 4 is in two places: after the space (backward) and at the right of א (forward).
    const a = caretRect(map, { offset: 4, affinity: "backward" }).x;
    const b = caretRect(map, { offset: 4, affinity: "forward" }).x;
    expect(b).toBeGreaterThan(a);
    // Selecting "abc אב" (logical [0, 6)) shows two pieces: "abc " and "אב" (the left end of
    // the Hebrew run, ג, is not selected).
    const rects = selectionRects(map, 0, 6);
    expect(rects.length).toBe(2);
    expect(rects[0]!.x).toBeCloseTo(0, 6);
    expect(rects[0]!.width).toBeCloseTo(caretRect(map, { offset: 4, affinity: "backward" }).x, 6);
    expect(rects[1]!.x + rects[1]!.width).toBeCloseTo(b, 6);
  });

  test("hit-testing: a point in a glyph's left half puts the caret on its left edge", async () => {
    const map = await mapOf("Hello");
    const line = map.layout.lines[0]!;
    for (const cluster of map.clusters) {
      const y = line.top + line.height / 2;
      const left = hitTest(map, cluster.x0 + (cluster.x1 - cluster.x0) * 0.25, y);
      const right = hitTest(map, cluster.x0 + (cluster.x1 - cluster.x0) * 0.75, y);
      expect(left.offset).toBe(cluster.start);
      expect(right.offset).toBe(cluster.end);
    }
    expect(hitTest(map, -50, 0).offset).toBe(0);
    expect(hitTest(map, 5000, 5000).offset).toBe(5);
    // Right to left: the left half of a Hebrew letter is its logical end.
    const hebrew = await mapOf("אב", { style: style("Noto Sans Hebrew") });
    const alef = hebrew.clusters.find((c) => c.start === 0)!;
    expect(hitTest(hebrew, alef.x0 + 1, 10)).toEqual({ offset: 1, affinity: "backward" });
    expect(hitTest(hebrew, alef.x1 - 1, 10)).toEqual({ offset: 0, affinity: "forward" });
  });

  test("lines: wrapping, Up and Down keep the goal x, Home and End, hard breaks", async () => {
    const map = await mapOf("one two three four", { box: { mode: "fixed", width: 200 } });
    expect(map.layout.lines.length).toBeGreaterThan(1);
    const second = map.layout.lines[1]!;
    // Right at the end of a wrapped line goes on into the next one, never stalling.
    const end = lineEdge(map, { offset: 0, affinity: "forward" }, "end");
    expect(end.offset).toBe(second.start);
    expect(caretLine(map, end)).toBe(0);
    const on = moveVisual(map, end, 1);
    expect(caretLine(map, on)).toBe(1);
    expect(on.offset).toBe(second.start + 1);
    // Home on line 2.
    expect(lineEdge(map, on, "start")).toEqual({ offset: second.start, affinity: "forward" });
    expect(caretLine(map, lineEdge(map, on, "start"))).toBe(1);
    // Down from offset 1 keeps x close.
    const x = caretRect(map, { offset: 1, affinity: "backward" }).x;
    const down = moveLine(map, { offset: 1, affinity: "backward" }, 1, x);
    expect(caretLine(map, down)).toBe(1);
    expect(Math.abs(caretRect(map, down).x - x)).toBeLessThan(30);
    expect(caretLine(map, moveLine(map, down, -1, x))).toBe(0);
    expect(moveLine(map, { offset: 0, affinity: "forward" }, -1, 0).offset).toBe(0);

    const hard = await mapOf("ab\ncd");
    expect(hard.layout.lines.length).toBe(2);
    const after = moveVisual(hard, { offset: 2, affinity: "backward" }, 1);
    expect(after).toEqual({ offset: 3, affinity: "forward" });
    expect(caretLine(hard, after)).toBe(1);
    // A selection across the break shows its line break as a sliver.
    expect(selectionRects(hard, 1, 4).length).toBe(3);
    expect(paragraphRange(hard, 4)).toEqual([3, 5]);
    // An empty line has a caret too.
    const empty = await mapOf("a\n\nb");
    const middle = moveVisual(empty, { offset: 1, affinity: "backward" }, 1);
    expect(middle).toEqual({ offset: 2, affinity: "forward" });
    expect(caretLine(empty, middle)).toBe(1);
    expect(moveVisual(empty, middle, 1)).toEqual({ offset: 3, affinity: "forward" });
  });

  test("words: Ctrl+arrows go to word starts; double-click picks the word", async () => {
    const map = await mapOf("Hello, big world");
    const forward: number[] = [0];
    while (forward[forward.length - 1]! < 16)
      forward.push(wordBoundary(map, forward[forward.length - 1]!, 1));
    expect(forward).toEqual([0, 5, 7, 11, 16]);
    const back: number[] = [16];
    while (back[back.length - 1]! > 0) back.push(wordBoundary(map, back[back.length - 1]!, -1));
    expect(back).toEqual([16, 11, 7, 5, 0]);
    expect(moveWord(map, { offset: 0, affinity: "forward" }, 1).offset).toBe(5);
    expect(wordRange(map, 8)).toEqual([7, 10]);
    expect(wordRange(map, 10)).toEqual([7, 10]);
    expect(wordRange(map, 2)).toEqual([0, 5]);
    // Japanese words come from the dictionary segmenter.
    const jp = await mapOf("日本語のテキスト", { style: style("Noto Sans JP") });
    const [s, e] = wordRange(jp, 0);
    expect(s).toBe(0);
    expect(e).toBeGreaterThan(0);
    expect(e).toBeLessThan(8);
  });
});

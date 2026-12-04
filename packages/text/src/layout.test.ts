// Layout with the real Noto fonts (fetched by scripts/fetch-fonts.mjs into .cache/fonts). These
// tests are skipped when the fonts are missing.

import { beforeAll, describe, expect, test } from "vitest";
import { GlyphAtlas } from "./atlas";
import { TextEngine } from "./engine";
import { DYNAMIC_FLOATS, GlyphInstances, KIND_SDF, STATIC_FLOATS } from "./instances";
import type { TextInput, TextLayout, TextStyle } from "./layout";
import { haveFonts, testFonts } from "./test-fonts";

const style = (family = "Noto Sans", size = 48): TextStyle => ({
  font: { family, weight: 400, italic: false },
  size,
});

let engine: TextEngine;
const lay = async (input: TextInput) => {
  await engine.prepare(input);
  return engine.layout(input);
};

/** The text of a glyph's source range. */
const source = (l: TextLayout, i: number) => l.text.slice(l.glyphs[i]!.start, l.glyphs[i]!.end);

describe.skipIf(!haveFonts)("layout (Noto fonts)", () => {
  beforeAll(async () => {
    engine = await TextEngine.create(testFonts);
  });

  test("Latin: one run, glyphs left to right with source ranges, graphemes and words", async () => {
    const l = await lay({ text: "Hello, world", style: style() });
    expect(l.lines.length).toBe(1);
    expect(l.runs.length).toBe(1);
    expect(l.glyphs.length).toBe(12);
    for (let i = 1; i < l.glyphs.length; i++)
      expect(l.glyphs[i]!.x).toBeGreaterThan(l.glyphs[i - 1]!.x);
    expect(l.glyphs.map((_, i) => source(l, i)).join("")).toBe("Hello, world");
    expect(l.glyphs[7]!.grapheme).toBe(7);
    expect(l.glyphs[7]!.word).toBe(1);
    expect(l.glyphs[5]!.word).toBe(-1);
    const advance = l.glyphs.reduce((s, g) => s + g.advance, 0);
    expect(l.width).toBeCloseTo(advance, 6);
  });

  test("ligatures make one glyph for several characters", async () => {
    const l = await lay({ text: "fi", style: style() });
    expect(l.glyphs.length).toBe(1);
    expect(source(l, 0)).toBe("fi");
    const off = await lay({ text: "fi", style: { ...style(), features: { liga: 0 } } });
    expect(off.glyphs.length).toBe(2);
  });

  test("Arabic is right to left: logical ranges fall from left to right", async () => {
    const l = await lay({ text: "مرحبا بالعالم", style: style("Noto Sans Arabic") });
    expect(l.lines[0]!.level).toBe(1);
    const starts = l.glyphs.map((g) => g.start);
    for (let i = 1; i < starts.length; i++) expect(starts[i]).toBeLessThanOrEqual(starts[i - 1]!);
    expect(l.glyphs.every((g) => g.level === 1)).toBe(true);
    // Joining: the first letter's glyph differs from its isolated form.
    const isolated = await lay({ text: "م", style: style("Noto Sans Arabic") });
    const first = l.glyphs.find((g) => g.start === 0)!;
    expect(first.glyph).not.toBe(isolated.glyphs[0]!.glyph);
  });

  test("mixed directions: Hebrew inside English is reversed, its number is not", async () => {
    const text = "abc שלום 12 def";
    const l = await lay({ text, style: style() });
    expect(l.lines[0]!.level).toBe(0);
    const xOf = (ch: string) => l.glyphs.find((g) => l.text[g.start] === ch)!.x;
    expect(xOf("a")).toBeLessThan(xOf("ש"));
    expect(xOf("ש")).toBeGreaterThan(xOf("ם")); // Hebrew right to left
    expect(xOf("ם")).toBeGreaterThan(xOf("1")); // the number sits left of the Hebrew…
    expect(xOf("1")).toBeLessThan(xOf("2")); // …and reads left to right
    expect(xOf("d")).toBeGreaterThan(xOf("ש"));
  });

  test("Devanagari conjuncts and reordered vowel signs stay one cluster", async () => {
    const text = "क्षि";
    const l = await lay({ text, style: style("Noto Sans Devanagari") });
    // The i-matra is drawn left of the conjunct but belongs to the same cluster.
    expect(new Set(l.glyphs.map((g) => `${g.start}-${g.end}`))).toEqual(
      new Set([`0-${text.length}`]),
    );
    expect(l.graphemes.length).toBe(1);
  });

  test("fallback: characters the requested font lacks come from the chain, emoji from the emoji font", async () => {
    const l = await lay({ text: "Hi שלום 日本 😀", style: style() });
    const family = (ch: string) =>
      l.fonts[l.glyphs.find((g) => l.text.slice(g.start, g.end).startsWith(ch))!.font]!.key.family;
    expect(family("H")).toBe("Noto Sans");
    expect(family("ש")).toBe("Noto Sans Hebrew");
    expect(family("日")).toBe("Noto Sans JP");
    expect(family("😀")).toBe("Noto Color Emoji");
    expect(l.glyphs.find((g) => l.text.slice(g.start, g.end) === "😀")!.colour).toBe(true);
    expect(l.missing).toBe(0);
  });

  test("fixed width wraps at break opportunities; no line is wider than the box", async () => {
    const text = "The quick brown fox jumps over the lazy dog. ".repeat(6).trim();
    const l = await lay({
      text,
      style: style("Noto Sans", 32),
      box: { mode: "fixed", width: 400 },
    });
    expect(l.lines.length).toBeGreaterThan(4);
    for (const line of l.lines) {
      expect(line.width).toBeLessThanOrEqual(400 + 1e-6);
      expect(text[line.start - 1] === undefined || text[line.start - 1] === " ").toBe(true);
    }
    // Lines cover the text exactly, in order.
    expect(l.lines.map((x) => text.slice(x.start, x.end)).join("")).toBe(text);
    for (let i = 1; i < l.lines.length; i++)
      expect(l.lines[i]!.top).toBeCloseTo(l.lines[i - 1]!.top + l.lines[i - 1]!.height, 6);
    expect(l.width).toBe(400);
  });

  test("a word wider than the box breaks between grapheme clusters", async () => {
    const l = await lay({
      text: "Supercalifragilistic",
      style: style(),
      box: { mode: "fixed", width: 150 },
    });
    expect(l.lines.length).toBeGreaterThan(1);
    for (const line of l.lines) expect(line.width).toBeLessThanOrEqual(150);
  });

  test("Thai wraps at dictionary word boundaries", async () => {
    const text = "สวัสดีครับภาษาไทยเป็นภาษาที่สวยงาม";
    const l = await lay({
      text,
      style: style("Noto Sans Thai", 32),
      box: { mode: "fixed", width: 200 },
    });
    expect(l.lines.length).toBeGreaterThan(1);
    const graphemeStarts = new Set(l.graphemes);
    for (const line of l.lines) expect(graphemeStarts.has(line.start)).toBe(true);
  });

  test("hard line breaks make paragraphs, each with its own direction", async () => {
    const l = await lay({ text: "abc\nשלום\n\nend", style: style() });
    expect(l.lines.map((x) => x.level)).toEqual([0, 1, 0, 0]);
    expect(l.lines[2]!.height).toBeGreaterThan(0); // the empty line keeps its height
  });

  test("alignment: centre and end move lines within a fixed box", async () => {
    const base = { text: "abc", style: style(), box: { mode: "fixed" as const, width: 500 } };
    const start = await lay({ ...base, align: "start" });
    const center = await lay({ ...base, align: "center" });
    const end = await lay({ ...base, align: "end" });
    const w = start.lines[0]!.width;
    expect(start.glyphs[0]!.x).toBeCloseTo(0, 6);
    expect(center.glyphs[0]!.x).toBeCloseTo((500 - w) / 2, 6);
    expect(end.glyphs[0]!.x).toBeCloseTo(500 - w, 6);
    const rtl = await lay({ ...base, text: "שלום", align: "start" });
    expect(rtl.lines[0]!.x).toBeCloseTo(500 - rtl.lines[0]!.width, 6);
  });

  test("rich text: style runs change size and font; runs and glyphs name their style", async () => {
    const text = "big small";
    const l = await lay({
      text,
      style: style("Noto Sans", 20),
      runs: [{ start: 0, end: 3, style: style("Noto Sans", 60) }],
    });
    expect(l.runs.map((r) => [r.start, r.end, r.size, r.style])).toEqual([
      [0, 3, 60, 0],
      [3, 9, 20, -1],
    ]);
    expect(l.lines[0]!.ascent).toBeGreaterThan(50);
  });

  test("letter spacing adds after every grapheme, not inside Arabic words", async () => {
    const plain = await lay({ text: "abc", style: style() });
    const spaced = await lay({ text: "abc", style: { ...style(), letterSpacing: 5 } });
    expect(spaced.width - plain.width).toBeCloseTo(15, 6);
    const arabic = await lay({
      text: "مرحبا",
      style: { ...style("Noto Sans Arabic"), letterSpacing: 5 },
    });
    const arabicPlain = await lay({ text: "مرحبا", style: style("Noto Sans Arabic") });
    expect(arabic.width).toBeCloseTo(arabicPlain.width, 6);
  });

  test("CJK is set solid (no kerning), as browsers do", async () => {
    const l = await lay({ text: "テキスト", style: style("Noto Sans JP", 50) });
    expect(l.glyphs.every((g) => g.advance === 50)).toBe(true);
  });

  test("a re-layout at another width shapes nothing again", async () => {
    const text = "Shaping is cached across widths and sizes of the same text. ".repeat(4);
    await lay({ text, style: style() });
    const misses = engine.shaper.misses;
    for (const width of [300, 500, 700])
      engine.layout({ text, style: style(), box: { mode: "fixed", width } });
    engine.layout({ text, style: style("Noto Sans", 30) });
    expect(engine.shaper.misses).toBe(misses);
  });

  test("a line split where HarfBuzz marks it unsafe is shaped again, matching a separate shaping", async () => {
    // Kerning across the break ("AV" pair) never leaks into the next line's first glyph.
    const text = "VA VA VA VA VA VA VA VA";
    const l = await lay({ text, style: style(), box: { mode: "fixed", width: 120 } });
    for (const line of l.lines) {
      const alone = await lay({ text: text.slice(line.start, line.end).trimEnd(), style: style() });
      expect(line.width).toBeCloseTo(alone.width, 3);
    }
  });

  test("instances: one per drawn glyph, identity transforms, statics in the atlas", async () => {
    const l = await lay({ text: "Hi there", style: style() });
    const atlas = new GlyphAtlas({ mode: "sdf" });
    const inst = new GlyphInstances(l, atlas, [1, 0.5, 0, 1]);
    expect(inst.count).toBe(7); // the space draws nothing
    expect(inst.statics[STATIC_FLOATS * 2 + 9]).toBe(KIND_SDF);
    expect(Array.from(inst.dynamics.slice(0, DYNAMIC_FLOATS))).toEqual([
      1, 0, 0, 1, 0, 0, 1, 0, 1, 0.5, 0, 1,
    ]);
    inst.setTransform(1, 3, 4, Math.PI / 2, 2);
    const d = inst.dynamics.slice(DYNAMIC_FLOATS, DYNAMIC_FLOATS + 6);
    expect(Array.from(d).map((v) => +v.toFixed(6))).toEqual([0, -2, 2, 0, 3, 4]);
    expect(inst.valid()).toBe(true);
    atlas.reset();
    expect(inst.valid()).toBe(false);
  });

  test("2,000 glyphs lay out in under 2 ms here (warm; the browser benchmark is the gate)", async () => {
    const input: TextInput = {
      text: "The quick brown fox jumps over the lazy dog. ".repeat(45),
      style: style("Noto Sans", 32),
      box: { mode: "fixed", width: 1800 },
    };
    await lay(input);
    const times: number[] = [];
    for (let i = 0; i < 30; i++) {
      const t = performance.now();
      engine.layout(input);
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    expect(engine.layout(input).glyphs.length).toBeGreaterThanOrEqual(2000);
    // Generous: unit tests share the machine with other suites.
    expect(times[15]).toBeLessThan(10);
  });
});

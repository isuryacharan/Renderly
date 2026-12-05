// Pack text animations (S4.5) reaching the renderer: `builtin.text` items given as data by key
// (`TextLayouts.setItem`), resolved by key, type and pinned hash; a missing item or another copy
// draws the text unanimated. Measured on a two-line right-to-left text (Noto Sans Arabic, in
// .cache/fonts; skipped without it): typewriter reveals in reading order, slide staggers lines
// top to bottom, wave runs from the first letter read.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  FLICKS_PER_SECOND,
  TextStyle,
  type GraphText,
  type TextAnimationUseValue,
} from "@renderly/core";
import { loadPackFromFiles, packContentHash, fileMapSource } from "@renderly/packs";
import { readFolder } from "../../packs/src/test-fixtures";
import { TextLayouts, textItemsOf, type TextFontData, type TextItemData } from "./text-layouts";
import { FieldAtlases, frameTextFor, glyphStates, textInput } from "./text-scene";
import { IDENTITY, withOverride } from "./timeline";

const REPO = join(import.meta.dirname, "..", "..", "..");
const FONT_DIR = join(REPO, ".cache", "fonts");
const haveFonts = existsSync(join(FONT_DIR, "NotoSansArabic.ttf"));
const font = (family: string, file: string): TextFontData => ({
  key: { family, weight: 400, italic: false },
  files: [{ subset: "", bytes: new Uint8Array(readFileSync(join(FONT_DIR, file))) }],
});
const SIZE = { width: 640, height: 360 };
const S = FLICKS_PER_SECOND;

async function builtinText(): Promise<Record<string, TextItemData>> {
  const files = readFolder(join(REPO, "packs", "builtin", "text"));
  const loaded = await loadPackFromFiles(files, { allowBuiltin: true });
  if (!loaded.ok) throw new Error("builtin.text does not validate");
  return textItemsOf(loaded.pack, await packContentHash(fileMapSource(files)));
}

const ARABIC = "مرحبا بالعالم\nسلام عليكم";

function text(slot: "in" | "out" | "loop", item: string, more: Partial<GraphText> = {}): GraphText {
  const use: TextAnimationUseValue = {
    duration: S,
    pack: "builtin.text",
    item,
    version: "1.0.0",
  };
  return {
    content: ARABIC,
    style: TextStyle.parse({ font: { family: "Noto Sans Arabic" }, size: 160 }),
    runs: [],
    boxMode: "auto",
    width: 1200,
    duration: 4 * S,
    animation: { [slot]: use },
    ...more,
  };
}

/** Each glyph's line, laid-out centre and animation state at clip time `t`. */
async function glyphsAt(layouts: TextLayouts, t: GraphText, time: number) {
  await layouts.ready([{ text: t, time }], SIZE);
  const frame = frameTextFor(t, time, SIZE);
  const input = textInput(frame);
  if (!input) throw new Error("empty text");
  const layout = layouts.layout(input);
  if (typeof layout === "string") throw new Error(`layout ${layout}`);
  const states = glyphStates(layout, frame, layouts.animators);
  return layout.glyphs.map((g, i) => ({
    line: g.line,
    character: g.grapheme,
    x: g.x + g.advance / 2,
    state: states[i] as (typeof states)[number],
  }));
}

describe.skipIf(!haveFonts)("pack text animations", () => {
  const fonts = haveFonts ? [font("Noto Sans Arabic", "NotoSansArabic.ttf")] : [];
  const made = async () => {
    const layouts = new TextLayouts();
    layouts.setFonts(fonts);
    for (const [key, data] of Object.entries(await builtinText())) layouts.setItem(key, data);
    return layouts;
  };

  test("an item given by key animates; one not given, or another copy, draws unanimated", async () => {
    const layouts = await made();
    const t = text("in", "fade-in");
    const half = await glyphsAt(layouts, t, 0.25 * S);
    expect(half.every((g) => g.state.opacity > 0 && g.state.opacity < 1)).toBe(true);
    // Not given: identity states.
    const bare = new TextLayouts();
    bare.setFonts(fonts);
    const none = await glyphsAt(bare, t, 0.25 * S);
    expect(none.every((g) => g.state.opacity === 1)).toBe(true);
    // A pinned copy other than the one given (the project pins another hash).
    const pinned = text("in", "fade-in", {
      packs: [{ id: "builtin.text", version: "1.0.0", hash: "sha256-another" }],
    });
    const other = await glyphsAt(layouts, pinned, 0.25 * S);
    expect(other.every((g) => g.state.opacity === 1)).toBe(true);
    // The wrong type under the key is not used either.
    const wrong = new TextLayouts();
    wrong.setFonts(fonts);
    wrong.setItem("builtin.text/fade-in@1.0.0", { type: "captionStyle", hash: "", def: {} });
    expect(wrong.animators("builtin.text/fade-in@1.0.0", "")).toBeUndefined();
  });

  test("typewriter reveals right to left on the first line first", async () => {
    const layouts = await made();
    const glyphs = await glyphsAt(layouts, text("in", "typewriter-in"), 0.1 * S);
    const shown = glyphs.filter((g) => g.state.opacity > 0);
    const hidden = glyphs.filter((g) => g.state.opacity === 0);
    expect(shown.length).toBeGreaterThan(0);
    expect(hidden.length).toBeGreaterThan(shown.length);
    expect(shown.every((g) => g.line === 0)).toBe(true);
    // The first glyphs read are the rightmost of the first line.
    const left = Math.min(...shown.map((g) => g.x));
    const firstLineHidden = hidden.filter((g) => g.line === 0);
    expect(firstLineHidden.length).toBeGreaterThan(0);
    expect(Math.max(...firstLineHidden.map((g) => g.x))).toBeLessThan(left);
    // Half way, the first line is all there and the second has begun.
    const half = await glyphsAt(layouts, text("in", "typewriter-in"), 0.75 * S);
    expect(half.filter((g) => g.line === 0).every((g) => g.state.opacity === 1)).toBe(true);
    expect(half.filter((g) => g.line === 1).some((g) => g.state.opacity === 1)).toBe(true);
    expect(half.filter((g) => g.line === 1).some((g) => g.state.opacity === 0)).toBe(true);
  });

  test("slide staggers the lines from the top", async () => {
    const layouts = await made();
    const glyphs = await glyphsAt(layouts, text("in", "slide-in"), 0.3 * S);
    const shift = (line: number) =>
      glyphs.filter((g) => g.line === line).map((g) => g.state.matrix[4]);
    const top = shift(0);
    const second = shift(1);
    // Every glyph of a line moves together; the top line is further along (less far left).
    expect(new Set(top.map((v) => v.toFixed(6))).size).toBe(1);
    expect(new Set(second.map((v) => v.toFixed(6))).size).toBe(1);
    expect(top[0] as number).toBeGreaterThan(second[0] as number);
    expect(second[0] as number).toBeLessThan(0);
    // At the end every line is home.
    const end = await glyphsAt(layouts, text("in", "slide-in"), S - 1);
    expect(end.every((g) => Math.abs(g.state.matrix[4]) < 1e-6)).toBe(true);
  });

  test("a wave starts at the first letter read (the rightmost)", async () => {
    const layouts = await made();
    const glyphs = (await glyphsAt(layouts, text("loop", "wave-loop"), 0.15 * S)).filter(
      (g) => g.line === 0,
    );
    const rightmost = glyphs.reduce((a, b) => (b.x > a.x ? b : a));
    const leftmost = glyphs.reduce((a, b) => (b.x < a.x ? b : a));
    expect(rightmost.state.matrix[5]).toBeLessThan(-1);
    expect(leftmost.state.matrix[5]).toBe(0);
    // Lines below wait their turn: the second line has not moved yet.
    const second = (await glyphsAt(layouts, text("loop", "wave-loop"), 0.15 * S)).filter(
      (g) => g.line === 1,
    );
    expect(second.every((g) => g.state.matrix[5] === 0)).toBe(true);
  });

  test("every builtin.text animation is a pure function of time", async () => {
    const items = await builtinText();
    for (const [key, data] of Object.entries(items)) {
      const def = data.def as { id: string; kind: "in" | "out" | "loop" };
      const t = text(def.kind, def.id);
      const time = def.kind === "out" ? 3.4 * S : 0.4 * S;
      // Cold.
      const cold = await made();
      const a = await glyphsAt(cold, t, time);
      // After the frames before it.
      const warm = await made();
      for (let f = 0; f < 12; f++) await glyphsAt(warm, t, time - (12 - f) * (S / 30));
      const b = await glyphsAt(warm, t, time);
      expect(b, key).toEqual(a);
      // And it animates: something differs from the text as set.
      expect(
        a.some(
          (g) =>
            g.state.opacity !== 1 ||
            g.state.blur !== 0 ||
            g.state.matrix.some((v, i) => v !== [1, 0, 0, 1, 0, 0][i]),
        ),
        key,
      ).toBe(true);
    }
  });

  test("the scene draws with the pack item", async () => {
    const layouts = await made();
    const t = text("in", "fade-in");
    await layouts.ready([{ text: t, time: 0.25 * S }], SIZE);
    const scene = layouts.scene(t, 0.25 * S, IDENTITY, SIZE, new FieldAtlases());
    if (!scene || typeof scene === "string") throw new Error("no scene");
    const fill = scene.passes.find((p) => p.kind === "fill");
    expect(fill?.quads.every((q) => q.opacity > 0 && q.opacity < 1)).toBe(true);
  });
});

describe("the hover override for a text animation", () => {
  const graph: GraphText = {
    content: "Hi",
    style: TextStyle.parse({}),
    runs: [],
    boxMode: "auto",
    width: 800,
    duration: 2 * S,
  };
  const draws = [
    { layer: 0, transform: IDENTITY },
    { layer: 1, transform: IDENTITY, text: { text: graph, time: S } },
  ];
  const use: TextAnimationUseValue = {
    duration: S / 2,
    pack: "builtin.text",
    item: "pop-in",
    version: "1.0.0",
  };

  test("replaces the slot and the time on that clip only, inside its span", () => {
    const override = {
      layer: 1,
      start: 0,
      end: 2 * S,
      adjustment: false,
      text: { slot: "in" as const, use, time: S / 5 },
    };
    const out = withOverride(draws, override, S);
    expect(out[0]).toBe(draws[0]);
    expect(out[1]?.text?.time).toBe(S / 5);
    expect(out[1]?.text?.text.animation?.in).toEqual(use);
    expect(graph.animation).toBeUndefined();
    expect(withOverride(draws, override, 3 * S)).toEqual(draws);
  });
});

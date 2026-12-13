// Text scenes (S4.3) with the real Noto fonts in .cache/fonts (skipped when they are missing):
// the layout input, the passes and their order, the CPU picture, fonts given as data.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { TextStyle, type GraphText } from "@renderly/core";
import { referenceComposite, textPicture, testPattern } from "./reference";
import { TextLayouts, type TextFontData } from "./text-layouts";
import {
  applyCase,
  blurShrink,
  FieldAtlases,
  frameTextFor,
  gaussianWeights,
  gradientRamp,
  invert,
  parseColour,
  quadCoverage,
  textInput,
  textView,
  type TextQuad,
  type TextScene,
} from "./text-scene";
import {
  frameDraws,
  IDENTITY,
  textDraws,
  textsChange,
  toTimeline,
  type Cut,
  type Transform,
} from "./timeline";

const FONT_DIR = join(import.meta.dirname, "..", "..", "..", ".cache", "fonts");
const haveFonts = existsSync(join(FONT_DIR, "NotoSans.ttf"));
const font = (family: string, file: string): TextFontData => ({
  key: { family, weight: 400, italic: false },
  files: [{ subset: "", bytes: new Uint8Array(readFileSync(join(FONT_DIR, file))) }],
});
const FONTS = haveFonts
  ? [font("Noto Sans", "NotoSans.ttf"), font("Noto Sans Arabic", "NotoSansArabic.ttf")]
  : [];

const SIZE = { width: 320, height: 180 };
const SECOND = 705_600_000;

function text(content: string, style: unknown = {}, more: Partial<GraphText> = {}): GraphText {
  return {
    content,
    style: TextStyle.parse({ font: { family: "Noto Sans" }, size: 200, ...(style as object) }),
    runs: [],
    boxMode: "auto",
    width: 800,
    duration: 2 * SECOND,
    ...more,
  };
}

async function sceneOf(
  t: GraphText,
  time = 0,
  transform: Transform = IDENTITY,
  fonts = FONTS,
): Promise<{ scene: TextScene; errors: string[] }> {
  const errors: string[] = [];
  const layouts = new TextLayouts(undefined, (_key, message) => errors.push(message));
  layouts.setFonts(fonts);
  await layouts.ready([{ text: t, time }], SIZE);
  const scene = layouts.scene(t, time, transform, SIZE, new FieldAtlases());
  if (!scene || typeof scene === "string") throw new Error(`no scene: ${String(scene)}`);
  return { scene, errors };
}

const alphaSum = (scene: TextScene) =>
  textPicture(scene, SIZE.width, SIZE.height).data.reduce(
    (s, v, i) => (i % 4 === 3 ? s + v : s),
    0,
  );

describe("text scene helpers", () => {
  test("colours and ramps", () => {
    expect(parseColour("#ff000080")).toEqual([1, 0, 0, 128 / 255]);
    const ramp = gradientRamp([
      { at: 0, color: "#000000" },
      { at: 1, color: "#ffffff" },
    ]);
    expect(ramp[0]).toBe(0);
    expect(ramp[255 * 4]).toBeCloseTo(1, 6);
    expect(ramp[128 * 4]).toBeCloseTo(128 / 255, 6);
  });

  test("case keeps the text's length, so offsets stay the content's", () => {
    expect(applyCase("straße", "upper", true)).toBe("STRAßE");
    expect(applyCase("one two", "title", true)).toBe("One Two");
    expect(applyCase("one", "title", false)).toBe("one");
  });

  test("coverage: fill, outside, centre and inside strokes", () => {
    const q = { outer: 0, inner: -1, soft: 1 } as TextQuad;
    expect(quadCoverage(q, 0)).toBe(0.5);
    expect(quadCoverage(q, 2)).toBe(1);
    expect(quadCoverage(q, -2)).toBe(0);
    const outside = { outer: 4, inner: -1, soft: 1 } as TextQuad;
    expect(quadCoverage(outside, -3)).toBe(1);
    const inside = { outer: 0, inner: 3, soft: 1 } as TextQuad;
    expect(quadCoverage(inside, 1.5)).toBe(1);
    expect(quadCoverage(inside, 5)).toBe(0);
  });

  test("blur weights sum to one; wide blurs are drawn smaller", () => {
    const w = gaussianWeights(5);
    expect(w[0]! + 2 * w.slice(1).reduce((s, v) => s + v, 0)).toBeCloseTo(1, 9);
    expect(blurShrink(6)).toBe(1);
    expect(blurShrink(30)).toBe(4);
    expect(blurShrink(1000)).toBe(8);
  });

  test("the view puts the block's centre at the layer's centre, turned and mirrored", () => {
    const m = textView({ width: 100, height: 40 }, IDENTITY, SIZE);
    expect([m[0] * 50 + m[2] * 20 + m[4], m[1] * 50 + m[3] * 20 + m[5]]).toEqual([160, 90]);
    const turned = textView(
      { width: 100, height: 40 },
      { ...IDENTITY, rotation: 90, x: 0.25 },
      SIZE,
    );
    // The block's right end goes down when turned clockwise.
    expect(turned[0] * 100 + turned[2] * 20 + turned[4]).toBeCloseTo(240, 6);
    expect(turned[1] * 100 + turned[3] * 20 + turned[5]).toBeCloseTo(140, 6);
    const back = invert(turned);
    expect(back[0] * 240 + back[2] * 140 + back[4]).toBeCloseTo(100, 6);
  });
});

describe.skipIf(!haveFonts)("text scenes (Noto fonts)", () => {
  test("spans become runs in output pixels, cased; fixed boxes wrap at their width", () => {
    const t = text(
      "hello big world",
      { case: "title", letterSpacing: 0.1 },
      {
        runs: [{ start: 6, end: 9, style: { size: 300, case: "upper" } }],
        boxMode: "fixed",
        width: 600,
      },
    );
    const input = textInput(frameTextFor(t, 0, SIZE));
    expect(input?.text).toBe("Hello BIG World");
    expect(input?.runs?.map((r) => [r.start, r.end, r.style.size])).toEqual([
      [0, 6, 200 * (180 / 1080)],
      [6, 9, 50],
      [9, 15, 200 * (180 / 1080)],
    ]);
    expect(input?.runs?.[0]?.style.letterSpacing).toBeCloseTo(20 / 6, 9);
    expect(input?.box).toEqual({ mode: "fixed", width: 100 });
    expect(input?.lineHeight).toBe(1.2);
  });

  test("passes in order: box, shadow, glow, outside strokes, fill, inside strokes", async () => {
    const { scene } = await sceneOf(
      text("Ab", {
        box: { enabled: true },
        shadow: { enabled: true },
        glow: { enabled: true },
        strokes: [
          { color: "#ff0000", width: 8, position: "outside" },
          { color: "#00ff00", width: 4, position: "inside" },
          { color: "#0000ff", width: 6, position: "outside" },
        ],
      }),
    );
    expect(scene.passes.map((p) => p.kind)).toEqual([
      "box",
      "shadow",
      "glow",
      "stroke",
      "stroke",
      "fill",
      "stroke",
    ]);
    expect(scene.passes[1]!.sigma).toBeGreaterThan(0);
    // The red outside stroke (first) is under the blue one.
    expect(scene.passes[3]!.quads[0]!.color[0]).toBe(1);
    expect(scene.passes[4]!.quads[0]!.color[2]).toBe(1);
  });

  test("the CPU picture: text covers pixels; the same scene draws the same picture", async () => {
    const { scene } = await sceneOf(text("Hi"));
    const a = textPicture(scene, SIZE.width, SIZE.height);
    const b = textPicture(scene, SIZE.width, SIZE.height);
    expect(a.data).toEqual(b.data);
    expect(alphaSum(scene)).toBeGreaterThan(200);
    // Composited over a picture like any layer with a processed picture.
    const layer = {
      image: testPattern(SIZE.width, SIZE.height),
      transform: IDENTITY,
      text: { text: text("Hi"), time: 0, scene },
    };
    const out = referenceComposite(SIZE.width, SIZE.height, [layer]);
    // The middle of the frame is text (white), the corner is not.
    const mid = (90 * SIZE.width + 160) * 4;
    expect(out.data[mid + 3]).toBeGreaterThan(0);
  });

  test("right-to-left text in its own font; missing characters said once", async () => {
    const t = text(
      "abc مرحبا",
      {},
      {
        runs: [{ start: 4, end: 9, style: { font: { family: "Noto Sans Arabic" } } }],
      },
    );
    const { scene, errors } = await sceneOf(t);
    expect(scene.passes.at(-1)!.quads.length).toBeGreaterThanOrEqual(6);
    expect(errors).toEqual([]);
    const missing = await sceneOf(text("日本"));
    expect(missing.errors.length).toBe(1);
  });

  test("a font that was never given: waiting; given empty: another face draws it", async () => {
    const t = text("Hi", { font: { family: "Not Given" } });
    const layouts = new TextLayouts();
    layouts.setFonts(FONTS);
    expect(layouts.scene(t, 0, IDENTITY, SIZE, new FieldAtlases())).toBe("waiting");
    const { scene } = await sceneOf(t, 0, IDENTITY, [
      ...FONTS,
      { key: { family: "Not Given", weight: 400, italic: false }, files: [] },
    ]);
    expect(alphaSum(scene)).toBeGreaterThan(100);
  });

  test("a static text's scene is kept while its placement, size and atlas pages stay (S7.1)", async () => {
    const still = text("Kept");
    const layouts = new TextLayouts();
    layouts.setFonts(FONTS);
    await layouts.ready([{ text: still, time: 0 }], SIZE);
    const atlases = new FieldAtlases();
    const at = (time: number, transform: Transform = IDENTITY, size = SIZE) =>
      layouts.scene(still, time, transform, size, atlases);
    const first = at(0);
    expect(typeof first).toBe("object");
    // Another time, and the same placement as a new object: the same scene.
    expect(at(SECOND / 3, { ...IDENTITY })).toBe(first);
    // Only the clip's opacity changed (a keyed or linked one, S7.6): it is applied at the draw.
    expect(at(0, { ...IDENTITY, opacity: 0.4 })).toBe(first);
    // Moved, another frame size: built anew, and equal to a scene built from scratch.
    const moved = { ...IDENTITY, x: 0.1 };
    const fresh = at(0, moved);
    expect(fresh).not.toBe(first);
    const picture = (scene: unknown) =>
      textPicture(scene as TextScene, SIZE.width, SIZE.height).data;
    expect(picture(fresh)).toEqual(picture((await sceneOf(still, 0, moved)).scene));
    expect(at(0, moved, { width: 640, height: 360 })).not.toBe(fresh);
    // Its atlas pages reset (evicted): built anew.
    const before = at(0);
    for (const atlas of atlases.list) atlas.reset();
    const after = at(0);
    expect(after).not.toBe(before);
    expect(picture(after)).toEqual(picture(before));
    // Animated or keyed texts are built every time.
    const keyed = text("Keyed", {}, { keys: { "style.size": [{ t: 0, v: 100, ease: "linear" }] } });
    await layouts.ready([{ text: keyed, time: 0 }], SIZE);
    const k = layouts.scene(keyed, 0, IDENTITY, SIZE, atlases);
    expect(layouts.scene(keyed, 0, IDENTITY, SIZE, atlases)).not.toBe(k);
  });

  test("animated text: pure in time, and it moves", async () => {
    const animated = text(
      "Move",
      {},
      {
        animation: {
          in: {
            duration: SECOND,
            animators: [
              {
                unit: "character",
                order: "forward",
                seed: 0,
                start: 0,
                end: 1,
                spread: 0.5,
                properties: {
                  position: [
                    { t: 0, v: [0, 1], ease: "linear" },
                    { t: 1, v: [0, 0], ease: "linear" },
                  ],
                  opacity: [
                    { t: 0, v: 0, ease: "linear" },
                    { t: 1, v: 1, ease: "linear" },
                  ],
                },
              },
            ],
          },
        },
      },
    );
    const at = async (time: number) =>
      textPicture((await sceneOf(animated, time)).scene, SIZE.width, SIZE.height).data;
    const half = await at(SECOND / 2);
    await at(0);
    expect(await at(SECOND / 2)).toEqual(half);
    expect(await at(SECOND)).not.toEqual(half);
  });
});

describe("text runs on the timeline", () => {
  const hi = text("Hi");
  const bye = text("Bye");
  const cuts: Cut[] = [
    { source: 0, in: 0, out: 4 * SECOND, start: 0, layer: 0 },
    { source: -1, in: 0, out: 2 * SECOND, start: SECOND, layer: 1, text: hi },
    // Right after the first: never merged with it.
    { source: -1, in: 0, out: SECOND, start: 3 * SECOND, layer: 1, text: bye },
  ];

  test("go on text layers, each clip a run of its own, drawn with its clip time", () => {
    const timeline = toTimeline(cuts);
    expect(timeline.layers.map((l) => l.layer)).toEqual([0]);
    expect(timeline.texts.map((t) => t.runs.length)).toEqual([2]);
    expect(timeline.duration).toBe(4 * SECOND);
    const draws = textDraws(timeline, 1.5 * SECOND);
    expect(draws.map((d) => [d.layer, d.text?.text.content, d.text?.time])).toEqual([
      [1, "Hi", SECOND / 2],
    ]);
    const frame = frameDraws(timeline, [], 3.25 * SECOND);
    expect(frame.map((d) => d.text?.text.content)).toEqual(["Bye"]);
    expect(textDraws(timeline, 0.5 * SECOND)).toEqual([]);
  });

  test("recomposite only when a text appears, goes or animates", () => {
    const timeline = toTimeline(cuts);
    expect(textsChange(timeline, 1.1 * SECOND, 1.2 * SECOND)).toBe(false);
    expect(textsChange(timeline, 0.9 * SECOND, 1.1 * SECOND)).toBe(true);
    const looped: GraphText = {
      ...hi,
      animation: { loop: { duration: SECOND, pack: "p", item: "i", version: "1.0.0" } },
    };
    const moving = toTimeline([{ ...(cuts[1] as Cut), text: looped }]);
    expect(textsChange(moving, 1.1 * SECOND, 1.2 * SECOND)).toBe(true);
  });
});

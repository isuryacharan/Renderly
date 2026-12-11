// Golden frames for text clips (S4.3, S4.5), used by golden-page.ts. The fonts are the Noto files
// in .cache/fonts (scripts/fetch-fonts.mjs), served by the dev server as /__text-fonts/<file>; no
// font source is reached. The GPU lays out and draws each text itself; the CPU reference draws the
// scene this page builds from the same fonts (text-scene.ts), so a case checks the drawing
// (fields, coverage, colours, gradients, blur, compositing), placed by the clip's transform, over
// a clip: one case per style feature, a mixed paragraph (rich runs, two fonts, a right-to-left
// script), turned and blended text, and an animated text at two times. The animated text also gets
// the determinism check (frame N cold equals frame N after frames 0 to N).

import {
  FieldAtlases,
  TextLayouts,
  textItemsOf,
  textMaskDraw,
  toTransform,
  type Image,
  type ReferenceLayer,
  type TextFontData,
  type TextItemData,
  type TransformInput,
} from "@renderly/engine";
import {
  DEFAULT_MASK_VALUES,
  TextStyle,
  type GraphText,
  type MaskValues,
  type TextAnimationSlots,
  type TextAnimationUseValue,
} from "@renderly/core";
import { fileMapSource, loadPackFromFiles, packContentHash } from "@renderly/packs";
import {
  ARABIC as ARABIC_WORDS,
  builtinCaptionStyles,
  captionItems,
  captionText,
  ENGLISH,
  HINDI,
  timedWords,
} from "./golden-captions";
import { zoomNest } from "./golden-compound";

const S = 705_600_000;

// The app's own text animations (builtin.text, S4.5): JSON files only.
const TEXT_PACK = import.meta.glob("../../../packs/builtin/text/**/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** builtin.text's items as the renderer is given them, by key. */
export async function builtinTextItems(): Promise<Record<string, TextItemData>> {
  const files = Object.fromEntries(
    Object.entries(TEXT_PACK).map(([path, text]) => [
      path.replace("../../../packs/builtin/text/", ""),
      text,
    ]),
  );
  const loaded = await loadPackFromFiles(files, { allowBuiltin: true });
  if (!loaded.ok) throw new Error("builtin.text does not validate");
  return textItemsOf(loaded.pack, await packContentHash(fileMapSource(files)));
}

const FILES: Record<string, string> = {
  "Noto Sans": "NotoSans.ttf",
  "Noto Sans Arabic": "NotoSansArabic.ttf",
  "Noto Sans Hebrew": "NotoSansHebrew.ttf",
  "Noto Sans Devanagari": "NotoSansDevanagari.ttf",
};

async function fonts(): Promise<TextFontData[] | null> {
  const list: TextFontData[] = [];
  for (const [family, file] of Object.entries(FILES)) {
    const response = await fetch(`/__text-fonts/${file}`);
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    list.push({ key: { family, weight: 400, italic: false }, files: [{ subset: "", bytes }] });
  }
  return list;
}

/** A text clip's text: Noto Sans, 240 units (40 px at 320×180), white, centred. */
function text(content: string, style: unknown = {}, more: Partial<GraphText> = {}): GraphText {
  return {
    content,
    style: TextStyle.parse({ font: { family: "Noto Sans" }, size: 240, ...(style as object) }),
    runs: [],
    boxMode: "auto",
    width: 1200,
    duration: 2 * S,
    ...more,
  };
}

const ANIMATION: TextAnimationSlots = {
  in: {
    duration: S,
    animators: [
      {
        unit: "character",
        order: "forward",
        seed: 0,
        start: 0,
        end: 1,
        spread: 0.6,
        properties: {
          position: [
            { t: 0, v: [0, 0.8], ease: "easeOut" },
            { t: 1, v: [0, 0], ease: "linear" },
          ],
          rotation: [
            { t: 0, v: -30, ease: "linear" },
            { t: 1, v: 0, ease: "linear" },
          ],
          opacity: [
            { t: 0, v: 0, ease: "linear" },
            { t: 1, v: 1, ease: "linear" },
          ],
          fill: [
            { t: 0, v: "#ff3030ff", ease: "linear" },
            { t: 1, v: "#ff303000", ease: "linear" },
          ],
          blur: [
            { t: 0, v: 0.2, ease: "linear" },
            { t: 1, v: 0, ease: "linear" },
          ],
        },
      },
      {
        unit: "word",
        order: "forward",
        seed: 0,
        start: 0,
        end: 0.5,
        spread: 0,
        properties: {
          box: [
            { t: 0, v: "#2060ffcc", ease: "linear" },
            { t: 1, v: "#2060ff00", ease: "linear" },
          ],
        },
      },
    ],
  },
};

export interface TextGolden {
  fonts: TextFontData[];
  cases: Record<string, { layers: ReferenceLayer[]; reference?: ReferenceLayer[] }>;
  /** Layers for the determinism check at frame `n` of a 30 fps timeline. */
  determinism: Record<string, (n: number) => ReferenceLayer[]>;
  /** builtin.text's items (S4.5), which the cases and the determinism check name. */
  textItems: Record<string, TextItemData>;
  /**
   * Noto Color Emoji, given to the GPU only for the cases named "emoji" (25 MB: every other case
   * would read it again), or null when it is not in .cache/fonts.
   */
  emoji: TextFontData | null;
}

/** A text clip using `item` of builtin.text in its `slot`, `duration` long. */
function packText(
  content: string,
  family: string,
  slot: "in" | "out" | "loop",
  item: string,
  seconds: number,
  style: unknown = {},
  duration = 2 * S,
): GraphText {
  const use: TextAnimationUseValue = {
    duration: Math.round(seconds * S),
    pack: "builtin.text",
    item,
    version: "1.0.0",
  };
  return text(
    content,
    { font: { family }, size: 160, ...(style as object) },
    { animation: { [slot]: use }, duration },
  );
}

/** Two lines of Arabic (read right to left, top line first). */
const ARABIC = "مرحبا بالعالم\nسلام عليكم";

/** The text cases, or null when the fonts are not in .cache/fonts (then they are skipped). */
export async function textGolden(
  base: Image,
  width: number,
  height: number,
): Promise<TextGolden | null> {
  const given = await fonts();
  if (!given) return null;
  const textItems = await builtinTextItems();
  const layouts = new TextLayouts();
  layouts.setFonts(given);
  for (const [key, item] of Object.entries(textItems)) layouts.setItem(key, item);
  // Caption styles (S4.8), given as text items like the editor gives them.
  const styles = builtinCaptionStyles();
  const captionsGiven = captionItems(styles);
  for (const [key, item] of Object.entries(captionsGiven)) layouts.setItem(key, item);
  const size = { width, height };
  const clip: ReferenceLayer = { image: base, transform: toTransform({}) };

  const layer = async (
    t: GraphText,
    time = 0,
    input: TransformInput = {},
  ): Promise<ReferenceLayer> => {
    const transform = toTransform(input);
    await layouts.ready([{ text: t, time }], size);
    const scene = layouts.scene(t, time, transform, size, new FieldAtlases());
    if (typeof scene === "string") throw new Error(`text "${t.content}" is ${scene}`);
    return { image: base, transform, text: { text: t, time, scene } };
  };
  const over = async (t: GraphText, time = 0, input: TransformInput = {}) => ({
    layers: [clip, await layer(t, time, input)],
  });
  // A text mask (version 18): the clip shows through its words, drawn by the text engine.
  const textMasked = async (fields: Partial<MaskValues>, input: TransformInput = {}) => {
    const mask: MaskValues = {
      ...DEFAULT_MASK_VALUES,
      shape: "text",
      font: { family: "Noto Sans", weight: 400, italic: false },
      ...fields,
    };
    const transform = toTransform({ ...input, mask });
    const placed = textMaskDraw(mask, transform, [1, 1], size);
    if (!placed) throw new Error("no text mask");
    await layouts.ready([{ text: placed.text, time: 0 }], size);
    const scene = layouts.scene(placed.text, 0, placed.transform, size, new FieldAtlases());
    if (typeof scene === "string") throw new Error(`text mask is ${scene}`);
    return { layers: [{ image: base, transform, maskScene: scene }] };
  };

  const gradient = (kind: "linear" | "radial", angle = 0) => ({
    fill: {
      kind,
      angle,
      stops: [
        { at: 0, color: "#ffd23c" },
        { at: 0.5, color: "#ff4f8b" },
        { at: 1, color: "#4060ffc0" },
      ],
    },
  });

  const animated = text("Hello there", { size: 200 }, { animation: ANIMATION });
  // A text inside a compound under an 800% zoom (S7.2): drawn at its final size, sharp, as the
  // same text placed directly at twice its size.
  const nestedText = async (): Promise<ReferenceLayer> => {
    const t = text("Zoom", { size: 60, fill: { color: "#ffcc33" } });
    const transform = { ...toTransform({ x: 0.1, scale: 0.25 }), nest: zoomNest(width, height) };
    await layouts.ready([{ text: t, time: 0 }], size);
    const scene = layouts.scene(t, 0, transform, size, new FieldAtlases());
    if (typeof scene === "string") throw new Error(`nested text is ${scene}`);
    return { image: base, transform, text: { text: t, time: 0, scene } };
  };
  const zoomed = text("Zoom", { size: 60, fill: { color: "#ffcc33" } });
  const cases: Record<string, { layers: ReferenceLayer[]; reference?: ReferenceLayer[] }> = {
    "compound: text under an 800% zoom, as the same text un-nested": {
      layers: [clip, await nestedText()],
      reference: [clip, await layer(zoomed, 0, { x: 0.1, scale: 2 })],
    },
    "text: solid fill": await over(text("Text", { fill: { color: "#ffcc33" } })),
    "text: linear gradient": await over(text("Gradient", gradient("linear", 30))),
    "text: radial gradient": await over(text("Radial", gradient("radial"))),
    "text: one stroke": await over(
      text("Stroke", { strokes: [{ color: "#101010", width: 12, position: "outside" }] }),
    ),
    "text: three strokes": await over(
      text("Three", {
        fill: { color: "#ffffff" },
        strokes: [
          { color: "#ff3b30", width: 30, position: "outside" },
          { color: "#ffd60a", width: 14, position: "center" },
          { color: "#0a84ff", width: 8, position: "inside" },
        ],
      }),
    ),
    "text: shadow": await over(
      text("Shadow", { shadow: { enabled: true, color: "#000000d0", offset: [16, 20], blur: 24 } }),
    ),
    "text: glow": await over(
      text("Glow", {
        fill: { color: "#fff6d0" },
        glow: { enabled: true, color: "#ffb000", radius: 60, strength: 0.9 },
      }),
    ),
    "text: box with radius": await over(
      text("Boxed\nlines", {
        box: { enabled: true, color: "#202020c0", padding: [40, 20], radius: 36 },
      }),
    ),
    "text: box per line": await over(
      text("Each line\nboxed", {
        size: 180,
        box: { enabled: true, color: "#e0306080", padding: [24, 6], radius: 12, extent: "line" },
      }),
    ),
    "text: letter spacing": await over(text("SPACED", { size: 180, letterSpacing: 0.4 })),
    "text: line spacing": await over(text("one\ntwo\nthree", { size: 150, lineSpacing: 0.8 })),
    "text: align left": await over(text("a longer line\nshort", { size: 150, align: "left" })),
    "text: align right": await over(text("a longer line\nshort", { size: 150, align: "right" })),
    "text: wrapped fixed box": await over(
      text("Words wrap inside a fixed width box", { size: 140 }, { boxMode: "fixed", width: 1000 }),
    ),
    "text: mixed paragraph": await over(
      text(
        "Big bold, then مرحبا بالعالم and שלום too",
        { size: 130, strokes: [{ color: "#000000", width: 6, position: "outside" }] },
        {
          boxMode: "fixed",
          width: 1600,
          runs: [
            { start: 0, end: 8, style: { size: 220, fill: { color: "#ffd23c" } } },
            {
              start: 15,
              end: 28,
              style: {
                font: { family: "Noto Sans Arabic" },
                fill: { color: "#7ce38b" },
                box: { enabled: true, color: "#00000080", padding: [8, 4], radius: 6 },
              },
            },
            { start: 33, end: 37, style: { font: { family: "Noto Sans Hebrew" }, case: "upper" } },
          ],
        },
      ),
    ),
    "text: turned, scaled, multiplied": await over(
      text("Placed", {
        fill: { color: "#40c0ff" },
        strokes: [{ color: "#ffffff", width: 10, position: "outside" }],
      }),
      0,
      { x: 0.1, y: -0.08, scale: 1.4, rotation: -18, opacity: 0.85, blend: "multiply" },
    ),
    "text: mirrored and anchored": await over(text("Mirror"), 0, {
      flipX: true,
      anchorX: 0.1,
      anchorY: -0.1,
      rotation: 40,
    }),
    "text: animated at 0.3 s": await over(animated, 0.3 * S),
    "text: animated at 0.7 s": await over(animated, 0.7 * S),
    "mask: text": await textMasked({ text: "MASK", height: 0.5 }),
    "mask: text, moved and turned on a turned clip": await textMasked(
      { text: "Words", x: 0.1, y: -0.1, height: 0.35, rotation: 15 },
      { x: -0.05, scale: 0.9, rotation: -10 },
    ),
    "mask: text inverted on a mirrored clip": await textMasked(
      { text: "Hole", height: 0.45, invert: true },
      { flipX: true, scale: 0.8 },
    ),
  };

  const frame = (n: number) => Math.round((n * S) / 30);
  const determinism: Record<string, (n: number) => ReferenceLayer[]> = {
    "text: animated in": (n: number) => [
      clip,
      {
        image: base,
        transform: toTransform({}),
        text: { text: animated, time: frame(n), scene: null },
      },
    ],
  };
  // Every builtin.text animation (S4.5) on two lines, frame 12 (0.4 s): an out animation on a
  // 0.8 s clip, so its out slot runs through the frame.
  const textLayer = (t: GraphText, time: number): ReferenceLayer[] => [
    clip,
    { image: base, transform: toTransform({}), text: { text: t, time, scene: null } },
  ];
  for (const item of Object.values(textItems)) {
    const def = item.def as { id: string; kind: "in" | "out" | "loop"; duration?: number };
    const seconds = def.duration ?? (def.kind === "loop" ? 1 : 0.5);
    const t = packText(
      "Hello there\nsecond line",
      "Noto Sans",
      def.kind,
      def.id,
      seconds,
      { size: 120 },
      def.kind === "out" ? Math.round(0.8 * S) : 2 * S,
    );
    Object.assign(determinism, {
      [`builtin.text: ${def.id}`]: (n: number) => textLayer(t, frame(n)),
    });
  }
  // Caption styles (S4.8): every built-in style at two times, Arabic and Hindi captions, and
  // each in the determinism check over words a few frames long (frame 12 falls inside a word,
  // not on a page start, where some styles have not appeared yet).
  const english = timedWords(ENGLISH, 0.3, 0.25, [3]);
  for (const [id, style] of Object.entries(styles)) {
    const t = captionText(english, style);
    cases[`caption: ${id} at 0.35 s`] = await over(t, 0.35 * S);
    cases[`caption: ${id} at 0.8 s`] = await over(t, 0.8 * S);
    const moving = captionText(timedWords(ENGLISH, 0.07, 0.065, [2]), style);
    determinism[`caption: ${id}`] = (n: number) => textLayer(moving, frame(n));
  }
  const karaoke = styles["karaoke"];
  const pop = styles["word-pop"];
  if (karaoke && pop) {
    cases["caption: Arabic karaoke at 0.4 s"] = await over(
      captionText(timedWords(ARABIC_WORDS, 0.3, 0.25), karaoke),
      0.4 * S,
    );
    cases["caption: Hindi word pop at 0.7 s"] = await over(
      captionText(timedWords(HINDI, 0.3, 0.25, [2]), pop),
      0.7 * S,
    );
    const arabic = captionText(timedWords(ARABIC_WORDS, 0.09, 0.085), karaoke);
    const hindi = captionText(timedWords(HINDI, 0.09, 0.085), pop);
    determinism["caption: Arabic karaoke"] = (n: number) => textLayer(arabic, frame(n));
    determinism["caption: Hindi word pop"] = (n: number) => textLayer(hindi, frame(n));
  }
  // Right to left on two lines: typewriter, slide and wave against the CPU reference (the order
  // itself is measured in packages/engine/src/text-items.test.ts and the timeline scenario).
  Object.assign(cases, {
    "text: typewriter, Arabic, two lines, 10%": await over(
      packText(ARABIC, "Noto Sans Arabic", "in", "typewriter-in", 1),
      0.1 * S,
    ),
    "text: slide in, Arabic, two lines, 30%": await over(
      packText(ARABIC, "Noto Sans Arabic", "in", "slide-in", 1),
      0.3 * S,
    ),
    "text: wave, Arabic, two lines": await over(
      packText(ARABIC, "Noto Sans Arabic", "loop", "wave-loop", 1),
      0.15 * S,
    ),
    "text: blur in, Hebrew": await over(
      packText("שלום עולם\nשורה שנייה", "Noto Sans Hebrew", "in", "blur-in", 1),
      0.35 * S,
    ),
  });
  // Colour glyphs (S4.5): emoji among Latin words, drawn by the browser from Noto Color Emoji on
  // both sides; also turned, faded and scaled by an animation, which colour glyphs follow.
  const emoji = await emojiFont();
  if (emoji) {
    const withEmoji = new TextLayouts();
    withEmoji.setFonts([...given, emoji]);
    for (const [key, item] of Object.entries({ ...textItems, ...captionsGiven }))
      withEmoji.setItem(key, item);
    const emojiLayer = async (t: GraphText, time: number, input: TransformInput = {}) => {
      const transform = toTransform(input);
      await withEmoji.ready([{ text: t, time }], size);
      const scene = withEmoji.scene(t, time, transform, size, new FieldAtlases());
      if (typeof scene === "string") throw new Error(`text "${t.content}" is ${scene}`);
      if (!scene?.passes.some((p) => p.kind === "colour" && p.quads.length > 0))
        throw new Error("the emoji case draws no colour glyph");
      return { layers: [clip, { image: base, transform, text: { text: t, time, scene } }] };
    };
    Object.assign(cases, {
      "text: emoji": await emojiLayer(
        text("Hi \u{1F600}\u{1F389}\n\u{1F680} go", { size: 200 }),
        0,
      ),
      "text: emoji, turned and popping in": await emojiLayer(
        packText("\u{1F308} Rainbow \u{2764}\u{FE0F}", "Noto Sans", "in", "pop-in", 1),
        0.2 * S,
        { rotation: 12, scale: 1.1 },
      ),
    });
  }
  return { fonts: given, cases, determinism, textItems: { ...textItems, ...captionsGiven }, emoji };
}

async function emojiFont(): Promise<TextFontData | null> {
  const response = await fetch("/__text-fonts/NotoColorEmoji.ttf");
  if (!response.ok) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    key: { family: "Noto Color Emoji", weight: 400, italic: false },
    files: [{ subset: "", bytes }],
  };
}

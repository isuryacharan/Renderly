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
  toTransform,
  type Image,
  type ReferenceLayer,
  type TextFontData,
  type TransformInput,
} from "@renderly/engine";
import { TextStyle, type GraphText, type TextAnimationSlots } from "@renderly/core";
import {
  ARABIC,
  builtinCaptionStyles,
  captionText,
  ENGLISH,
  HINDI,
  timedWords,
} from "./golden-captions";

const S = 705_600_000;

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
  cases: Record<string, { layers: ReferenceLayer[] }>;
  /** Layers for the determinism check at frame `n` of a 30 fps timeline. */
  determinism: Record<string, (n: number) => ReferenceLayer[]>;
}

/** The text cases, or null when the fonts are not in .cache/fonts (then they are skipped). */
export async function textGolden(
  base: Image,
  width: number,
  height: number,
): Promise<TextGolden | null> {
  const given = await fonts();
  if (!given) return null;
  const layouts = new TextLayouts();
  layouts.setFonts(given);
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
  const cases: Record<string, { layers: ReferenceLayer[] }> = {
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
  };

  const frame = (n: number) => Math.round((n * S) / 30);
  const on = (t: GraphText) => (n: number) => [
    clip,
    {
      image: base,
      transform: toTransform({}),
      text: { text: t, time: frame(n), scene: null },
    },
  ];
  const determinism: Record<string, (n: number) => ReferenceLayer[]> = {
    "text: animated in": on(animated),
  };

  // Caption styles (S4.8): every built-in style at two times, Arabic and Hindi captions, and
  // each in the determinism check over words a few frames long (frame 12 falls inside a word,
  // not on a page start, where some styles have not appeared yet).
  const styles = builtinCaptionStyles();
  const english = timedWords(ENGLISH, 0.3, 0.25, [3]);
  for (const [id, style] of Object.entries(styles)) {
    const t = captionText(english, style);
    cases[`caption: ${id} at 0.35 s`] = await over(t, 0.35 * S);
    cases[`caption: ${id} at 0.8 s`] = await over(t, 0.8 * S);
    determinism[`caption: ${id}`] = on(captionText(timedWords(ENGLISH, 0.07, 0.065, [2]), style));
  }
  const karaoke = styles["karaoke"];
  const pop = styles["word-pop"];
  if (karaoke && pop) {
    cases["caption: Arabic karaoke at 0.4 s"] = await over(
      captionText(timedWords(ARABIC, 0.3, 0.25), karaoke),
      0.4 * S,
    );
    cases["caption: Hindi word pop at 0.7 s"] = await over(
      captionText(timedWords(HINDI, 0.3, 0.25, [2]), pop),
      0.7 * S,
    );
    determinism["caption: Arabic karaoke"] = on(
      captionText(timedWords(ARABIC, 0.09, 0.085), karaoke),
    );
    determinism["caption: Hindi word pop"] = on(captionText(timedWords(HINDI, 0.09, 0.085), pop));
  }
  return { fonts: given, cases, determinism };
}

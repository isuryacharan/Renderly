// Golden-frame cases (`pnpm test:golden`): each renders test pictures through the compositor on
// this machine's GPU and compares them with the CPU reference. New cases go in CASES; later
// slices add masks.

import "@renderly/ui/fonts.css";
import "@renderly/ui/styles.css";
import "./spike.css";
import {
  ADJUST_POSITIVE,
  ADJUST_SIGNED,
  BLEND_MODES,
  NO_GRADE_VALUES,
  type AdjustField,
  type BackgroundSettings,
} from "@renderly/core";
import {
  compare,
  referenceComposite,
  renderGolden,
  runTransformAt,
  testPattern,
  toTransform,
  type Image,
  type LutData,
  type ReferenceLayer,
} from "@renderly/engine";

const WIDTH = 320;
const HEIGHT = 180;

interface Case {
  /** Layers bottom first. */
  layers: ReferenceLayer[];
  background?: BackgroundSettings;
}

const base = testPattern(WIDTH, HEIGHT);
const overlay = testPattern(WIDTH, HEIGHT, true);

/**
 * A picture fitted into the frame with bars above and below, as the uploader leaves a wider clip:
 * the test pattern squeezed into the middle `share` of the rows, transparent outside.
 */
function letterboxed(share: number): Image {
  const picture = testPattern(WIDTH, Math.round(HEIGHT * share));
  const data = new Float32Array(WIDTH * HEIGHT * 4);
  const top = Math.round((HEIGHT - picture.height) / 2);
  data.set(picture.data, top * WIDTH * 4);
  return { width: WIDTH, height: HEIGHT, data };
}

/** A smaller, turned, part-transparent layer over the base, combined by `mode`. */
const blendCase = (mode: (typeof BLEND_MODES)[number]): Case => ({
  layers: [
    { image: base, transform: toTransform({}) },
    {
      image: overlay,
      transform: toTransform({
        x: 0.08,
        y: -0.05,
        scaleX: 0.8,
        scaleY: 0.75,
        rotation: 12,
        flipX: true,
        opacity: 0.9,
        blend: mode,
      }),
    },
  ],
});
const blendCases = Object.fromEntries(
  BLEND_MODES.filter((mode) => mode !== "normal").map((mode) => [
    `blend: ${mode}`,
    blendCase(mode),
  ]),
);

const S = 705_600_000;

/** One `adjust` field at `value` on a full-frame clip (grain on frame 7). */
const gradeCase = (field: AdjustField, value: number): Case => ({
  layers: [
    {
      image: base,
      transform: toTransform({ grade: { ...NO_GRADE_VALUES, [field]: value } }),
      seed: 7,
    },
  ],
});
const gradeCases = Object.fromEntries([
  ...ADJUST_SIGNED.flatMap((field) => [
    [`adjust: ${field} -1`, gradeCase(field, -1)],
    [`adjust: ${field} +1`, gradeCase(field, 1)],
  ]),
  ...ADJUST_POSITIVE.flatMap((field) => [
    [`adjust: ${field} 0.5`, gradeCase(field, 0.5)],
    [`adjust: ${field} 1`, gradeCase(field, 1)],
  ]),
]);

/** A 17-point LUT that pushes shadows to teal and highlights to orange. */
const tealOrange: LutData = (() => {
  const size = 17;
  const data = new Float32Array(size ** 3 * 3);
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        const [R, G, B] = [r, g, b].map((v) => v / (size - 1)) as [number, number, number];
        const luma = 0.2126 * R + 0.7152 * G + 0.0722 * B;
        const o = ((b * size + g) * size + r) * 3;
        data[o] = Math.min(1, R * (0.85 + 0.3 * luma));
        data[o + 1] = Math.min(1, G * 0.95 + 0.03);
        data[o + 2] = Math.min(1, B * (1.15 - 0.35 * luma) + 0.05 * (1 - luma));
      }
  return { size, data };
})();
const LUT_ID = "tea1or4n9e000000";

/**
 * An animated clip as the engine plays it: position, scale and rotation keyed with eased and auto
 * spans, evaluated by the engine's own `runTransformAt` 1.3 s into a 3 s clip.
 */
const animated = runTransformAt(
  {
    source: 0,
    in: 0,
    out: 3 * S,
    start: 0,
    end: 3 * S,
    layer: 1,
    transform: toTransform({ opacity: 0.85 }),
    keys: {
      position: [
        { t: 0, v: [-0.3, 0.2], ease: "bezier" },
        { t: 2 * S, v: [0.2, -0.1], ease: "auto" },
        { t: 3 * S, v: [0.25, 0], ease: "auto" },
      ],
      scale: [
        { t: 0, v: [0.3, 0.3], ease: "linear" },
        { t: 3 * S, v: [0.7, 0.6], ease: "linear" },
      ],
      rotation: [
        { t: 0, v: -20, ease: "auto" },
        { t: S, v: 10, ease: "auto" },
        { t: 3 * S, v: 45, ease: "auto" },
      ],
    },
  },
  1.3 * S,
);

const CASES: Record<string, Case> = {
  "transform: identity": { layers: [{ image: base, transform: toTransform({}) }] },
  "transform: moved, scaled per axis, anchored": {
    layers: [
      {
        image: base,
        transform: toTransform({
          x: 0.15,
          y: -0.1,
          scaleX: 0.6,
          scaleY: 0.45,
          anchorX: 0.2,
          anchorY: -0.15,
        }),
      },
    ],
  },
  "transform: rotated, flipped, 70% over a base layer": {
    layers: [
      { image: base, transform: toTransform({}) },
      {
        image: overlay,
        transform: toTransform({
          x: -0.1,
          y: 0.05,
          scaleX: 0.55,
          scaleY: 0.5,
          rotation: 30,
          flipX: true,
          opacity: 0.7,
        }),
      },
    ],
  },
  "keyframes: position, scale and rotation eased, 1.3 s into the clip": {
    layers: [
      { image: base, transform: toTransform({}) },
      { image: overlay, transform: animated },
    ],
  },
  ...blendCases,
  ...gradeCases,
  "lut: teal and orange at 60%": {
    layers: [
      { image: base, transform: toTransform({ lut: LUT_ID, lutIntensity: 0.6 }), lut: tealOrange },
    ],
  },
  "colour: LUT and a full grade on a turned, letterboxed layer": {
    layers: [
      { image: base, transform: toTransform({}) },
      {
        image: letterboxed(0.6),
        box: [1, 0.6],
        lut: tealOrange,
        seed: 3,
        transform: toTransform({
          scale: 0.7,
          rotation: 10,
          lut: LUT_ID,
          lutIntensity: 0.5,
          grade: {
            ...NO_GRADE_VALUES,
            temperature: 0.4,
            exposure: 0.2,
            contrast: 0.5,
            saturation: 0.3,
            vignette: 0.6,
            sharpen: 0.4,
            grain: 0.3,
          },
        }),
      },
    ],
  },
  "adjustment layer: grades only the layers below it, at 80%": {
    layers: [
      { image: base, transform: toTransform({}) },
      { image: overlay, transform: toTransform({ x: -0.25, scale: 0.4 }) },
      {
        image: base,
        adjustment: true,
        seed: 5,
        transform: toTransform({
          opacity: 0.8,
          grade: { ...NO_GRADE_VALUES, saturation: -1, contrast: 0.6, vignette: 0.8, grain: 0.4 },
        }),
      },
      // Above the adjustment layer: not graded. (0.36, not 0.35: edges on pixel centres would
      // make the first and last rows a coin flip between GPU and CPU rounding.)
      { image: overlay, transform: toTransform({ x: 0.3, scale: 0.36 }) },
    ],
  },
  "blend: two blended layers in a row": {
    layers: [
      { image: base, transform: toTransform({}) },
      { image: overlay, transform: toTransform({ scale: 0.7, blend: "screen" }) },
      {
        image: overlay,
        transform: toTransform({ x: 0.2, scale: 0.5, rotation: -20, blend: "difference" }),
      },
    ],
  },
  "crop: edges cut, then moved and turned": {
    layers: [
      { image: base, transform: toTransform({}) },
      {
        image: overlay,
        transform: toTransform({
          x: -0.1,
          scale: 0.7,
          rotation: 15,
          cropLeft: 0.1,
          cropTop: 0.2,
          cropRight: 0.25,
          cropBottom: 0.05,
        }),
      },
    ],
  },
  "crop: within a letterboxed picture": {
    layers: [
      {
        image: letterboxed(0.6),
        transform: toTransform({ cropTop: 0.25, cropLeft: 0.1 }),
        box: [1, 0.6],
      },
    ],
    background: { kind: "color", color: "#2a6f97", blur: 0.5 },
  },
  "background: colour behind a smaller clip": {
    layers: [{ image: base, transform: toTransform({ scale: 0.6, rotation: 8 }) }],
    background: { kind: "color", color: "#d4a017", blur: 0.5 },
  },
  "background: the bottom picture blurred to fill the frame": {
    layers: [
      { image: letterboxed(0.5), transform: toTransform({}), box: [1, 0.5] },
      { image: overlay, transform: toTransform({ x: 0.3, scale: 0.3 }) },
    ],
    background: { kind: "blur", color: "#000000", blur: 0.6 },
  },
};

/** 8-bit RGBA, rows top first, as a PNG data URL (for failure reports). */
function png(rgba: Uint8ClampedArray): string {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  canvas
    .getContext("2d")
    ?.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, WIDTH, HEIGHT), 0, 0);
  return canvas.toDataURL("image/png");
}

function run(name: string, tolerance: number, images = false) {
  const test = CASES[name];
  if (!test) throw new Error(`No case ${name}`);
  const gpu = renderGolden(
    document.createElement("canvas"),
    WIDTH,
    HEIGHT,
    test.layers,
    test.background,
  );
  const reference = referenceComposite(WIDTH, HEIGHT, test.layers, test.background);
  const difference = compare(gpu, reference, tolerance);
  const result: Record<string, unknown> = { name, ...difference };
  if (images) {
    const top = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
    const ref = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
    const diff = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
    for (let y = 0; y < HEIGHT; y++)
      for (let x = 0; x < WIDTH; x++) {
        const g = ((HEIGHT - 1 - y) * WIDTH + x) * 4;
        const o = (y * WIDTH + x) * 4;
        let worst = 0;
        for (let c = 0; c < 4; c++) {
          top[o + c] = gpu[g + c] ?? 0;
          ref[o + c] = Math.round(Math.min(1, Math.max(0, reference.data[o + c] ?? 0)) * 255);
          worst = Math.max(worst, Math.abs((top[o + c] ?? 0) - (ref[o + c] ?? 0)));
        }
        diff.set([Math.min(255, worst * 16), 0, 0, 255], o);
      }
    Object.assign(result, { gpu: png(top), reference: png(ref), difference: png(diff) });
  }
  const item = document.createElement("li");
  item.textContent = `${name}: max ${difference.max}, outliers ${(difference.outliers * 100).toFixed(2)}%`;
  document.getElementById("results")?.append(item);
  return result;
}

Object.assign(window, {
  golden: { cases: () => Object.keys(CASES), run },
  pageReadyAt: performance.now(),
});

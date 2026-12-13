// Golden-frame cases (`pnpm test:golden`): each renders test pictures through the compositor on
// this machine's GPU and compares them with the CPU reference. New cases go in CASES.

import "@renderly/ui/fonts.css";
import "@renderly/ui/styles.css";
import "./spike.css";
import {
  ADJUST_POSITIVE,
  ADJUST_SIGNED,
  BLEND_MODES,
  DEFAULT_MASK_VALUES,
  HSL_BANDS,
  NO_GRADE_VALUES,
  WHEELS,
  type AdjustField,
  type CurveSet,
  type GradeValues,
  type HslBand,
  type HslValues,
  type Wheel,
  type WheelValues,
  type BackgroundSettings,
  type KeyValues,
  type MaskValues,
  type ParentLink,
} from "@renderly/core";
import {
  betweenTest,
  personTest,
  compare,
  compareScopes,
  referenceComposite,
  renderGolden,
  renderGoldenFrames,
  renderGoldenReady,
  runTransformAt,
  scopeTestPictures,
  smearTest,
  testPattern,
  toTransform,
  type BackgroundImageData,
  type EffectItemData,
  type Image,
  type LutData,
  type ReferenceEffect,
  type ReferenceLayer,
  type MediaImageData,
  type StickerData,
  type TextFontData,
  type TextItemData,
  StillRenderer,
} from "@renderly/engine";
import {
  determinismCases,
  effectCases,
  loadPacks,
  referenceEffect,
  type EffectPacks,
} from "./golden-effects";
import { loadTransitions, transitionCases, transitionChecks } from "./golden-transitions";
import { builtinCases, builtinDeterminism, builtinReference, loadBuiltin } from "./golden-builtin";
import { imageGolden } from "./golden-images";
import { generatorGolden, loadGenerators } from "./golden-generators";
import { stickerGolden } from "./golden-stickers";
import { textGolden } from "./golden-text";
import { linkDeterminism, motionCases, motionDeterminism } from "./golden-motion";
import { compoundCases } from "./golden-compound";
import { cameraGolden } from "./golden-camera";
import { shapeGolden } from "./golden-shapes";

const WIDTH = 320;
const HEIGHT = 180;

interface Case {
  /** Layers bottom first. */
  layers: ReferenceLayer[];
  background?: BackgroundSettings;
  /** A picture background's file (given to the GPU) and its pixels (for the reference). */
  backgroundImage?: { data: BackgroundImageData; image: Image };
  /** What the reference draws instead of `layers` (compounds against the same layers un-nested). */
  reference?: ReferenceLayer[];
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

// --- colour depth (S6.1-S6.3) ---

/**
 * Every hue across, lightness down (0.12 at the top to 0.88 at the bottom), at the most chroma
 * that lightness holds, with a grey strip along the bottom: for HSL bands, whose edges are hues.
 */
const hueSweep: Image = (() => {
  const data = new Float32Array(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++) {
      const hue = ((x + 0.5) / WIDTH) * 360;
      const l = 0.12 + 0.76 * ((y + 0.5) / HEIGHT);
      const grey = y >= HEIGHT - 12;
      const c = grey ? 0 : 0.92 * 2 * Math.min(l, 1 - l);
      const h = hue / 60;
      const k = c * (1 - Math.abs((h % 2) - 1));
      const sector = Math.min(5, Math.floor(h));
      const rgb = [
        [c, k, 0],
        [k, c, 0],
        [0, c, k],
        [0, k, c],
        [k, 0, c],
        [c, 0, k],
      ][sector] as number[];
      const m = grey ? (x + 0.5) / WIDTH : l - c / 2;
      const o = (y * WIDTH + x) * 4;
      data[o] = (rgb[0] ?? 0) + m;
      data[o + 1] = (rgb[1] ?? 0) + m;
      data[o + 2] = (rgb[2] ?? 0) + m;
      data[o + 3] = 1;
    }
  return { width: WIDTH, height: HEIGHT, data };
})();

const IDENTITY_CURVE: [number, number][] = [
  [0, 0],
  [1, 1],
];
const curves = (set: Partial<CurveSet>): CurveSet => ({
  luma: IDENTITY_CURVE,
  red: IDENTITY_CURVE,
  green: IDENTITY_CURVE,
  blue: IDENTITY_CURVE,
  ...set,
});
const bands = (set: Partial<HslValues>): HslValues =>
  ({
    ...Object.fromEntries(HSL_BANDS.map((b) => [b, [0, 0, 0]])),
    ...set,
  }) as HslValues;
const wheels = (set: Partial<WheelValues>): WheelValues =>
  ({
    ...Object.fromEntries(WHEELS.map((w) => [w, [0, 0, 0]])),
    ...set,
  }) as WheelValues;
const depthCase = (image: Image, grade: Partial<GradeValues>): Case => ({
  layers: [{ image, transform: toTransform({ grade: { ...NO_GRADE_VALUES, ...grade } }) }],
});

const S_CURVE: [number, number][] = [
  [0, 0],
  [0.25, 0.15],
  [0.5, 0.5],
  [0.75, 0.88],
  [1, 1],
];
const curveCases: Record<string, Case> = {
  "curves: luma S-curve": depthCase(base, { curves: curves({ luma: S_CURVE }) }),
  "curves: red lifted and capped": depthCase(base, {
    curves: curves({
      red: [
        [0, 0.12],
        [0.6, 0.7],
        [1, 0.9],
      ],
    }),
  }),
  "curves: green bent down in the middle": depthCase(base, {
    curves: curves({
      green: [
        [0, 0],
        [0.45, 0.3],
        [1, 1],
      ],
    }),
  }),
  "curves: blue inverted": depthCase(base, {
    curves: curves({
      blue: [
        [0, 1],
        [1, 0],
      ],
    }),
  }),
  "curves: all four, many points, on a hue sweep": depthCase(hueSweep, {
    curves: curves({
      luma: [
        [0, 0.05],
        [0.2, 0.1],
        [0.4, 0.45],
        [0.6, 0.5],
        [0.8, 0.92],
        [1, 0.97],
      ],
      red: S_CURVE,
      green: [
        [0, 0],
        [0.3, 0.4],
        [1, 1],
      ],
      blue: [
        [0, 0.2],
        [0.5, 0.4],
        [1, 0.85],
      ],
    }),
  }),
};

const hslCases: Record<string, Case> = Object.fromEntries(
  HSL_BANDS.map((band: HslBand, i) => [
    `hsl: ${band} band turned, saturated and lightened`,
    depthCase(hueSweep, {
      hsl: bands({ [band]: [i % 2 ? -1 : 1, i % 3 === 0 ? -0.8 : 0.9, i % 2 ? 0.7 : -0.7] }),
    }),
  ]),
);
hslCases["hsl: every band at once"] = depthCase(hueSweep, {
  hsl: bands({
    red: [0.4, 0.5, 0.2],
    orange: [-0.3, 0.2, 0.4],
    yellow: [0.6, -0.5, -0.3],
    green: [-1, 1, 0.5],
    aqua: [0.2, -1, -0.6],
    blue: [0.8, 0.6, 1],
    purple: [-0.5, -0.3, 0.3],
    magenta: [1, 0.4, -1],
  }),
});

const wheelCases: Record<string, Case> = Object.fromEntries(
  WHEELS.map((wheel: Wheel, i) => {
    const t = (i * 95 + 20) * (Math.PI / 180);
    return [
      `wheels: ${wheel} pushed towards a hue with luminance`,
      depthCase(base, { wheels: wheels({ [wheel]: [0.7 * Math.cos(t), 0.7 * Math.sin(t), 0.4] }) }),
    ];
  }),
);
wheelCases["wheels: all four at once, darker luminance"] = depthCase(hueSweep, {
  wheels: wheels({
    lift: [-0.3, 0.4, -0.2],
    gamma: [0.5, -0.2, 0.3],
    gain: [0.1, 0.6, -0.4],
    offset: [-0.4, -0.3, 0.1],
  }),
});

const depthCases: Record<string, Case> = {
  ...curveCases,
  ...hslCases,
  ...wheelCases,
  "colour depth: wheels, curves and HSL with a full grade on a turned, letterboxed layer": {
    layers: [
      { image: base, transform: toTransform({}) },
      {
        image: letterboxed(0.6),
        box: [1, 0.6],
        seed: 3,
        transform: toTransform({
          scale: 0.7,
          rotation: 10,
          grade: {
            ...NO_GRADE_VALUES,
            temperature: -0.3,
            exposure: 0.1,
            contrast: 0.4,
            saturation: 0.2,
            vignette: 0.5,
            sharpen: 0.3,
            grain: 0.2,
            wheels: wheels({ lift: [0.2, -0.3, 0.1], gain: [-0.2, 0.3, 0.1] }),
            curves: curves({ luma: S_CURVE }),
            hsl: bands({ blue: [0.5, 0.5, -0.3], orange: [0, 0.4, 0.2] }),
          },
        }),
      },
    ],
  },
  "colour depth: an adjustment layer with curves, HSL and wheels at 70%": {
    layers: [
      { image: hueSweep, transform: toTransform({}) },
      {
        image: base,
        adjustment: true,
        transform: toTransform({
          opacity: 0.7,
          grade: {
            ...NO_GRADE_VALUES,
            curves: curves({ luma: S_CURVE, blue: S_CURVE }),
            hsl: bands({ green: [-0.6, -0.8, 0.4], red: [0.3, 0.6, 0] }),
            wheels: wheels({ gamma: [0.3, 0.3, -0.3] }),
          },
        }),
      },
    ],
  },
};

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

/**
 * A clip on a curved motion path (S5.4): position keys with spatial tangents and auto-orient on,
 * evaluated by the engine's own `runTransformAt` 1.3 s into a 3 s clip, so the place and the turn
 * come from the arc-length path and its direction on a 16:9 frame.
 */
const onPath = runTransformAt(
  {
    source: 0,
    in: 0,
    out: 3 * S,
    start: 0,
    end: 3 * S,
    layer: 1,
    transform: { ...toTransform({ scaleX: 0.3, scaleY: 0.3, rotation: 10 }), orient: 16 / 9 },
    keys: {
      position: [
        { t: 0, v: [-0.3, 0.25], ease: "linear", pathOut: [0.05, -0.45] },
        { t: 2 * S, v: [0.15, -0.2], ease: "bezier", pathIn: [-0.2, -0.05], pathOut: [0.2, 0.05] },
        { t: 3 * S, v: [0.3, 0.2], ease: "linear", pathIn: [0, -0.2] },
      ],
    },
  },
  1.3 * S,
);

/** A parent link (S7.3) over [0, 3 s) unless given: its own transform and placement keys. */
const link = (
  transform: Parameters<typeof toTransform>[0],
  keys?: ParentLink["keys"],
  start = 0,
  last = 3 * S,
): ParentLink => ({
  clip: "golden",
  transform: toTransform(transform),
  ...(keys ? { keys } : {}),
  start,
  last,
});

/** A child of a three-deep chain (S7.3), 1.3 s in: each parent turned, scaled per axis, flipped. */
const chained = runTransformAt(
  {
    source: 0,
    in: 0,
    out: 3 * S,
    start: 0,
    end: 3 * S,
    layer: 1,
    transform: toTransform({ x: 0.12, scaleX: 0.5, scaleY: 0.6, rotation: 15, anchorX: 0.1 }),
    parents: [
      link({ x: -0.05, y: 0.04, scaleX: 1.1, scaleY: 0.9, rotation: -25, flipY: true }),
      link(
        { scaleX: 0.9, scaleY: 1.2, flipX: true },
        {
          rotation: [
            { t: 0, v: 0, ease: "linear" },
            { t: 3 * S, v: 30, ease: "linear" },
          ],
        },
      ),
      link({ x: 0.05, y: -0.03, scaleX: 0.95, scaleY: 0.85, rotation: 8 }),
    ],
  },
  1.3 * S,
);

/**
 * A child at 2.5 s of a parent that ended at 1 s (S7.3): the parent's placement at its last frame,
 * its keys going on to where they would be at 2.5 s if it were read there.
 */
const outlived = runTransformAt(
  {
    source: 0,
    in: 0,
    out: 3 * S,
    start: 0,
    end: 3 * S,
    layer: 1,
    transform: toTransform({ x: 0.2, scale: 0.45 }),
    parents: [
      link(
        {},
        {
          rotation: [
            { t: 0, v: 0, ease: "linear" },
            { t: 2 * S, v: 120, ease: "linear" },
          ],
          position: [
            { t: 0, v: [0, 0], ease: "linear" },
            { t: 2 * S, v: [-0.3, 0.2], ease: "linear" },
          ],
        },
        0,
        S - S / 30,
      ),
    ],
  },
  2.5 * S,
);

/**
 * Track mattes and several masks (S7.5, decision 0042): the negative pattern over the base,
 * matted by a turned, smaller source; masks combined in order, with and without a matte.
 */
function matteCases(): Record<string, Case> {
  const clipped = toTransform({ x: 0.03, scaleX: 0.9, scaleY: 0.85, rotation: -6 });
  // The part-transparent pattern (a soft disc on a 35% field), turned: its alpha is the matte.
  const soft: ReferenceLayer = {
    image: overlay,
    transform: toTransform({ x: -0.05, y: 0.04, scaleX: 0.8, scaleY: 0.7, rotation: 14 }),
  };
  // The opaque pattern, smaller and turned: its brightness is the matte.
  const bright: ReferenceLayer = {
    image: base,
    transform: toTransform({ x: 0.08, scale: 0.75, rotation: -20, flipX: true }),
  };
  const matted = (
    source: ReferenceLayer,
    channel: "alpha" | "luma",
    invert = false,
    transform = clipped,
  ): Case => ({
    layers: [
      { image: base, transform: toTransform({}) },
      { image: negative, transform, matte: { source, channel, invert } },
    ],
  });
  const three = [
    { id: "", mode: "add" as const, values: mask("ellipse", { width: 0.7, height: 0.6, x: -0.1 }) },
    {
      id: "",
      mode: "subtract" as const,
      values: mask("rectangle", { width: 0.25, height: 0.9, rotation: 20, feather: 0.04 }),
    },
    {
      id: "",
      mode: "intersect" as const,
      values: mask("circle", { width: 0.75, x: 0.05, feather: 0.1 }),
    },
  ];
  return {
    "matte: alpha of a turned, part-transparent source": matted(soft, "alpha"),
    "matte: luma of a turned, mirrored source": matted(bright, "luma"),
    "matte: inverted luma": matted(bright, "luma", true),
    "matte: an offline source leaves the clip unmatted": {
      layers: [
        { image: base, transform: toTransform({}) },
        {
          image: negative,
          transform: clipped,
          matte: { source: bright, channel: "luma", invert: false, offline: true },
        },
      ],
    },
    "matte: a source matted itself (two deep)": matted(
      { ...bright, matte: { source: soft, channel: "alpha", invert: false } },
      "luma",
    ),
    "masks: add, subtract and intersect": {
      layers: [
        { image: base, transform: toTransform({}) },
        { image: negative, transform: { ...clipped, masks: three } },
      ],
    },
    "masks: add, subtract and intersect, with a luma matte": matted(bright, "luma", false, {
      ...clipped,
      masks: three,
    }),
  };
}

/** A mask with every field given (the rest at their defaults). */
const mask = (shape: MaskValues["shape"], fields: Partial<MaskValues> = {}): MaskValues => ({
  ...DEFAULT_MASK_VALUES,
  shape,
  ...fields,
});

/** The test pattern in negative, so a masked layer stands out from the base under it. */
const negative: Image = {
  ...base,
  data: base.data.map((v, i) => (i % 4 === 3 ? v : 1 - v)),
};

/** The negative pattern, turned and smaller, over the base, with `m` on it. */
const maskCase = (m: MaskValues): Case => ({
  layers: [
    { image: base, transform: toTransform({}) },
    {
      image: negative,
      transform: toTransform({ x: 0.04, scaleX: 0.85, scaleY: 0.8, rotation: -8, mask: m }),
    },
  ],
});

/**
 * A synthetic green screen: an uneven green background (lit more on the left, darker at the
 * bottom), and a subject with soft edges: an orange disc with a blue band across it, green spill
 * creeping into its rim, and a thin dark stroke (hair) through the background.
 */
const greenScreen: Image = (() => {
  const data = new Float32Array(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++) {
      const u = (x + 0.5) / WIDTH;
      const v = (y + 0.5) / HEIGHT;
      const background = [0.12 + 0.06 * (1 - u), 0.72 - 0.12 * v, 0.22 + 0.05 * u];
      const d = Math.hypot((u - 0.55) * (WIDTH / HEIGHT), v - 0.5);
      const s = Math.min(1, Math.max(0, (0.32 - d) / 0.05));
      const band = Math.min(1, Math.max(0, (0.06 - Math.abs(v - 0.45)) / 0.03));
      const subject = [0.88 - 0.55 * band, 0.5 + 0.15 * v - 0.2 * band, 0.32 + 0.5 * band];
      // Green spill on the rim of the subject.
      subject[1] = (subject[1] ?? 0) + 0.18 * (1 - s) * s * 4;
      const hair = Math.min(1, Math.max(0, (0.012 - Math.abs(u - 0.2 - 0.1 * v)) / 0.008));
      const o = (y * WIDTH + x) * 4;
      for (let c = 0; c < 3; c++) {
        const keyed = (background[c] ?? 0) * (1 - s) + (subject[c] ?? 0) * s;
        data[o + c] = keyed * (1 - hair) + 0.1 * hair;
      }
      data[o + 3] = 1;
    }
  return { width: WIDTH, height: HEIGHT, data };
})();

/** A grey card behind a two-tone subject: a key with no chroma, so luma decides. */
const greyScreen: Image = (() => {
  const data = new Float32Array(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++) {
      const u = (x + 0.5) / WIDTH;
      const v = (y + 0.5) / HEIGHT;
      const s = Math.min(1, Math.max(0, (0.18 - Math.abs(u - 0.5)) / 0.04));
      const subject = v < 0.5 ? [0.92, 0.9, 0.88] : [0.12, 0.1, 0.14];
      const o = (y * WIDTH + x) * 4;
      for (let c = 0; c < 3; c++) data[o + c] = 0.5 * (1 - s) + (subject[c] ?? 0) * s;
      data[o + 3] = 1;
    }
  return { width: WIDTH, height: HEIGHT, data };
})();

const key = (fields: Partial<KeyValues> = {}): KeyValues => ({
  color: "#18aa3a",
  tolerance: 0.2,
  softness: 0.15,
  spill: 0.6,
  smoothing: 0,
  ...fields,
});

const maskCases: Record<string, Case> = {
  "mask: rectangle with rounded corners": maskCase(
    mask("rectangle", { width: 0.6, height: 0.5, radius: 0.4 }),
  ),
  "mask: rectangle, moved, turned and feathered": maskCase(
    mask("rectangle", { x: 0.1, y: -0.05, width: 0.5, height: 0.35, rotation: 25, feather: 0.12 }),
  ),
  "mask: ellipse": maskCase(mask("ellipse", { width: 0.7, height: 0.45, x: -0.05 })),
  "mask: ellipse, inverted, feathered and expanded": maskCase(
    mask("ellipse", { width: 0.4, height: 0.5, feather: 0.2, expand: 0.05, invert: true }),
  ),
  "mask: linear, turned 30° and feathered": maskCase(
    mask("linear", { y: 0.1, rotation: 30, feather: 0.25 }),
  ),
  "mask: mirror band, turned and shrunk": maskCase(
    mask("mirror", { height: 0.4, rotation: -20, feather: 0.05, expand: -0.03 }),
  ),
  "mask: mirror band inverted": maskCase(mask("mirror", { height: 0.3, invert: true })),
  "mask: ellipse within a letterboxed picture, graded": {
    layers: [
      { image: base, transform: toTransform({}) },
      {
        image: letterboxed(0.6),
        box: [1, 0.6],
        transform: toTransform({
          scale: 0.8,
          rotation: 12,
          grade: { ...NO_GRADE_VALUES, saturation: -0.6, contrast: 0.4 },
          mask: mask("ellipse", { width: 0.9, height: 0.9, feather: 0.1 }),
        }),
      },
    ],
  },
  "mask: circle, moved, feathered and turned (turning changes nothing)": maskCase(
    mask("circle", { x: 0.12, y: -0.08, width: 0.6, height: 0.2, rotation: 40, feather: 0.06 }),
  ),
  // Version 18: star, heart and polygon shapes, the mask's stroke and its shadow.
  "mask: star": maskCase(mask("star", { width: 0.6, height: 0.8 })),
  "mask: star of seven thin points, moved, turned and feathered": maskCase(
    mask("star", {
      points: 7,
      inner: 0.3,
      x: -0.08,
      y: 0.05,
      width: 0.7,
      height: 0.7,
      rotation: 20,
      feather: 0.05,
    }),
  ),
  "mask: heart": maskCase(mask("heart", { width: 0.55, height: 0.7 })),
  "mask: heart, inverted and expanded": maskCase(
    mask("heart", {
      width: 0.5,
      height: 0.6,
      expand: 0.03,
      invert: true,
      rotation: -15,
      feather: 0.01,
    }),
  ),
  "mask: hexagon": maskCase(mask("polygon", { points: 6, width: 0.6, height: 0.8, feather: 0.01 })),
  "mask: triangle, turned and feathered": maskCase(
    mask("polygon", { points: 3, width: 0.7, height: 0.7, rotation: 30, feather: 0.08 }),
  ),
  "mask: stroke on a rounded rectangle": maskCase(
    mask("rectangle", {
      width: 0.6,
      height: 0.5,
      radius: 0.3,
      strokeWidth: 0.04,
      strokeColor: "#ffd23c",
    }),
  ),
  "mask: stroke and shadow on a star": maskCase(
    mask("star", {
      width: 0.6,
      height: 0.8,
      strokeWidth: 0.03,
      strokeColor: "#ffffff",
      shadowOpacity: 0.8,
      shadowColor: "#2040ff",
      shadowX: 0.06,
      shadowY: 0.04,
      shadowBlur: 0.05,
    }),
  ),
  "mask: soft shadow under a heart": maskCase(
    mask("heart", {
      width: 0.5,
      height: 0.6,
      shadowOpacity: 0.6,
      shadowX: -0.05,
      shadowY: 0.08,
      shadowBlur: 0.1,
    }),
  ),
  "mask: stroke and shadow reaching past a cropped picture": {
    layers: [
      { image: base, transform: toTransform({}) },
      {
        image: negative,
        transform: toTransform({
          scale: 0.7,
          rotation: 8,
          cropLeft: 0.1,
          cropBottom: 0.15,
          mask: mask("rectangle", {
            width: 1.1,
            height: 0.9,
            strokeWidth: 0.05,
            strokeColor: "#ff2020",
            shadowOpacity: 1,
            shadowX: 0.08,
            shadowY: 0.08,
            // Soft over a few pixels, as on a software GPU a one-pixel edge along a turned line
            // rounds differently from the reference.
            shadowBlur: 0.03,
            feather: 0.01,
          }),
        }),
      },
    ],
  },
  "mask: circle within a letterboxed picture, inverted and expanded": {
    layers: [
      { image: base, transform: toTransform({}) },
      {
        image: letterboxed(0.6),
        box: [1, 0.6],
        transform: toTransform({
          scale: 0.8,
          rotation: -10,
          mask: mask("circle", { width: 0.8, expand: 0.04, invert: true }),
        }),
      },
    ],
  },
  "mask: keyframed position and size, 1.3 s into the clip": {
    layers: [
      { image: base, transform: toTransform({}) },
      {
        image: negative,
        transform: runTransformAt(
          {
            source: 0,
            in: 0,
            out: 3 * S,
            start: 0,
            end: 3 * S,
            layer: 1,
            transform: toTransform({ mask: mask("rectangle", { radius: 0.3, feather: 0.05 }) }),
            keys: {
              maskPosition: [
                { t: 0, v: [-0.3, -0.2], ease: "bezier" },
                { t: 3 * S, v: [0.3, 0.2], ease: "auto" },
              ],
              maskSize: [
                { t: 0, v: [0.2, 0.2], ease: "linear" },
                { t: 3 * S, v: [0.6, 0.4], ease: "linear" },
              ],
              maskRotation: [
                { t: 0, v: 0, ease: "linear" },
                { t: 3 * S, v: 60, ease: "linear" },
              ],
            },
          },
          1.3 * S,
        ),
      },
    ],
  },
};

const keyCases: Record<string, Case> = {
  "chroma key: green screen over a base layer": {
    layers: [
      { image: base, transform: toTransform({}) },
      { image: greenScreen, transform: toTransform({ key: key() }) },
    ],
  },
  "chroma key: smoothed matte, no spill suppression, turned": {
    layers: [
      { image: base, transform: toTransform({}) },
      {
        image: greenScreen,
        transform: toTransform({
          scale: 0.85,
          rotation: 7,
          key: key({ smoothing: 0.6, spill: 0, softness: 0.25 }),
        }),
      },
    ],
  },
  "chroma key: keyed, graded and masked, in that order": {
    layers: [
      { image: base, transform: toTransform({}) },
      {
        image: greenScreen,
        transform: toTransform({
          key: key({ spill: 1 }),
          grade: { ...NO_GRADE_VALUES, exposure: 0.3, saturation: 0.4 },
          mask: mask("rectangle", { width: 0.7, height: 0.8, feather: 0.08 }),
        }),
      },
    ],
  },
  "chroma key: a grey key falls back to luma": {
    layers: [
      { image: base, transform: toTransform({}) },
      {
        image: greyScreen,
        transform: toTransform({ key: key({ color: "#808080", tolerance: 0.1, spill: 1 }) }),
      },
    ],
  },
};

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
  "parents: a three-deep chain, turned, scaled per axis and flipped": {
    layers: [
      { image: base, transform: toTransform({}) },
      { image: overlay, transform: chained },
    ],
  },
  "parents: a child outliving its parent keeps the parent's last placement": {
    layers: [
      { image: base, transform: toTransform({}) },
      { image: overlay, transform: outlived },
    ],
  },
  ...matteCases(),
  "motion path: a curved path with auto-orient, 1.3 s into the clip": {
    layers: [
      { image: base, transform: toTransform({}) },
      { image: overlay, transform: onPath },
    ],
  },
  ...blendCases,
  ...gradeCases,
  ...depthCases,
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
  ...maskCases,
  ...keyCases,
};

/**
 * A picture background (version 18): a portrait picture (so covering the frame cuts its top and
 * bottom), opaque, as PNG bytes for the GPU and as 0-1 straight RGBA for the reference.
 */
async function backgroundCases(): Promise<Record<string, Case>> {
  const width = 90;
  const height = 160;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const checker = (Math.floor(x / 10) + Math.floor(y / 10)) % 2;
      pixels.set(
        [
          Math.round((x / (width - 1)) * 255),
          checker ? 200 : 40,
          Math.round((y / (height - 1)) * 255),
          255,
        ],
        (y * width + x) * 4,
      );
    }
  const canvas = new OffscreenCanvas(width, height);
  canvas
    .getContext("2d")
    ?.putImageData(new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  const data: BackgroundImageData = {
    file: "images/golden.png",
    bytes: new Uint8Array(await blob.arrayBuffer()),
    mime: "image/png",
  };
  const image: Image = { width, height, data: Float32Array.from(pixels, (v) => v / 255) };
  const background: BackgroundSettings = {
    kind: "image",
    color: "#000000",
    blur: 0.5,
    image: { file: data.file, name: "golden.png" },
  };
  return {
    "background: a picture covering the frame": {
      layers: [{ image: overlay, transform: toTransform({ scale: 0.5, rotation: 10 }) }],
      background,
      backgroundImage: { data, image },
    },
    "background: a picture behind a masked clip": {
      layers: [
        {
          image: negative,
          transform: toTransform({ mask: mask("heart", { width: 0.4, height: 0.7 }) }),
        },
      ],
      background,
      backgroundImage: { data, image },
    },
  };
}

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

/** Pack effects (S3.2), loaded before the page says it is ready, and the app's own (S3.4). */
let packs: EffectPacks | null = null;
/** builtin.transitions (S3.3). */
let transitions: EffectItemData[] = [];
let builtin: EffectItemData[] = [];
/** builtin.generators (S12.1). */
let generators: EffectItemData[] = [];
let effect: ReferenceEffect | undefined;
/** Stickers (S3.10) and their determinism cases. */
let stickers: StickerData[] = [];
/** Images as media (decision 0064), by key. */
let mediaImages: Record<string, MediaImageData> = {};
let stickerDeterminism: Record<string, (n: number) => ReferenceLayer[]> = {};
/** Text clips (S4.3): the fonts they use (none when .cache/fonts is missing). */
let textFonts: TextFontData[] = [];
/** Noto Color Emoji, given only to the cases named "emoji". */
let emojiFont: TextFontData | null = null;
/** Text-related pack items (builtin.text, S4.5) the text cases name. */
let textItems: Record<string, TextItemData> = {};
/** Effects the compositor reported it cannot run, by key: the readable message. */
const effectErrors: Record<string, string> = {};
const gpuOptions = (emoji = false) => ({
  effects: [...(packs?.items ?? []), ...transitions, ...builtin, ...generators],
  stickers,
  images: mediaImages,
  fonts: emoji && emojiFont ? [...textFonts, emojiFont] : textFonts,
  textItems,
  onEffectError: (key: string, message: string) => (effectErrors[key] = message),
});

async function run(name: string, tolerance: number, images = false) {
  const test = CASES[name];
  if (!test) throw new Error(`No case ${name}`);
  const canvas = document.createElement("canvas");
  // Stickers are decoded first (asynchronously), as export waits for them.
  const options = {
    ...gpuOptions(name.includes("emoji")),
    backgroundImages: test.backgroundImage ? [test.backgroundImage.data] : [],
  };
  const gpu =
    test.layers.some((l) => l.sticker || l.text || l.maskScene) || test.backgroundImage
      ? ((
          await renderGoldenReady(canvas, WIDTH, HEIGHT, [test.layers], test.background, options)
        )[0] as Uint8Array)
      : renderGolden(canvas, WIDTH, HEIGHT, test.layers, test.background, options);
  const reference = referenceComposite(
    WIDTH,
    HEIGHT,
    test.reference ?? test.layers,
    test.background,
    effect,
    undefined,
    test.backgroundImage?.image,
  );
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

/** The largest difference between two pictures, and how many bytes differ. */
const worst = (a: Uint8Array | undefined, b: Uint8Array | undefined) => {
  let max = 0;
  let count = 0;
  for (let i = 0; i < (a?.length ?? 0); i++) {
    const d = Math.abs((a?.[i] ?? 0) - (b?.[i] ?? 0));
    if (d > 0) count++;
    max = Math.max(max, d);
  }
  return { max, count };
};

const same = (a: Uint8Array | undefined, b: Uint8Array | undefined) =>
  a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * The determinism check (AGENTS rule 4) for every built-in item and both packs: frame N rendered
 * cold equals frame N after rendering frames 0 to N in turn, byte for byte. Also says whether the
 * frames differ from each other (the item animates) and from the clip without effects. `only`
 * keeps to the cases whose name contains it.
 */
async function determinism(frames = 12, only = "") {
  const wanted = <T>(cases: Record<string, T>) =>
    Object.entries(cases).filter(([name]) => name.includes(only));
  if (!packs) throw new Error("packs are not loaded");
  const results = [];
  // Stickers: the animated picture and the Lottie (S3.10), decoded first.
  for (const [name, at] of wanted(stickerDeterminism)) {
    const canvas = () => document.createElement("canvas");
    const [cold] = await renderGoldenReady(
      canvas(),
      WIDTH,
      HEIGHT,
      [at(frames)],
      undefined,
      gpuOptions(),
    );
    const played = await renderGoldenReady(
      canvas(),
      WIDTH,
      HEIGHT,
      Array.from({ length: frames + 1 }, (_, n) => at(n)),
      undefined,
      gpuOptions(),
    );
    const plain = renderGolden(canvas(), WIDTH, HEIGHT, at(frames).slice(0, 1));
    results.push({
      name,
      identical: same(cold, played[frames]),
      worst: worst(cold, played[frames]),
      animates: !same(played[0], played[frames]),
      changesPicture: !same(cold, plain),
    });
  }
  // With a text to look for, only the cases made with the page's own pictures.
  if (only) return results;
  // Motion blur (S5.6): a blurred clip's frame, cold and after playing, and without its samples.
  // Property links (S7.6) the same way: a wiggle holds no state either.
  const movingClips = { ...motionDeterminism(base, overlay), ...linkDeterminism(base, overlay) };
  for (const [name, blur] of wanted(movingClips)) {
    const canvas = () => document.createElement("canvas");
    const cold = renderGolden(canvas(), WIDTH, HEIGHT, blur.frame(frames));
    const played = renderGoldenFrames(
      canvas(),
      WIDTH,
      HEIGHT,
      Array.from({ length: frames + 1 }, (_, n) => blur.frame(n)),
    );
    const plain = renderGolden(canvas(), WIDTH, HEIGHT, blur.unblurred(frames));
    results.push({
      name,
      identical: same(cold, played[frames]),
      worst: worst(cold, played[frames]),
      animates: !same(played[0], played[frames]),
      changesPicture: !same(cold, plain),
    });
  }
  const cases = { ...determinismCases(packs, base, overlay), ...builtinDeterminism(builtin, base) };
  for (const [name, at] of wanted(cases)) {
    const canvas = () => document.createElement("canvas");
    const cold = renderGolden(canvas(), WIDTH, HEIGHT, at(frames), undefined, gpuOptions());
    const played = renderGoldenFrames(
      canvas(),
      WIDTH,
      HEIGHT,
      Array.from({ length: frames + 1 }, (_, n) => at(n)),
      undefined,
      gpuOptions(),
    );
    const plain = renderGolden(
      canvas(),
      WIDTH,
      HEIGHT,
      // Without its effects and its colour (builtin.color).
      at(frames).map((l) => ({
        ...l,
        transform: { ...l.transform, effects: [], grade: NO_GRADE_VALUES, lut: "" },
      })),
    );
    results.push({
      name,
      identical: same(cold, played[frames]),
      animates: !same(played[0], played[frames]),
      changesPicture: !same(cold, plain),
    });
  }
  return results;
}

/**
 * Compounds' intermediates (S7.2): reserved in the memory budget while an isolated compound is
 * drawn, given back once no compound needs them, and past the ceiling the compound's layers are
 * drawn inlined without its group stages and counted.
 */
function compoundBudget() {
  const still = new StillRenderer(document.createElement("canvas"), WIDTH, HEIGHT);
  try {
    const budget = (
      still.compositor as unknown as { budget: { used: number; setCeiling(bytes: number): void } }
    ).budget;
    const isolated = CASES["compound: opacity 0.5 over two overlapping layers, isolated"]?.layers;
    if (!isolated) throw new Error("no isolated compound case");
    // Without a compound, but with as many layers (their targets stay): only the compound differs.
    const flat = isolated.flatMap((l) => l.group?.layers ?? [l]);
    still.render(flat);
    const before = budget.used;
    still.render(isolated);
    const during = budget.used;
    const after = (still.render(flat), budget.used);
    budget.setCeiling(budget.used);
    const refusedBefore = still.compositor.refusedGroups;
    const pixels = still.render(isolated);
    let lit = 0;
    for (let i = 0; i < pixels.length; i += 4) if ((pixels[i] ?? 0) > 0) lit++;
    return {
      reserved: during - before,
      target: WIDTH * HEIGHT * 8,
      released: before - after === 0,
      refused: still.compositor.refusedGroups - refusedBefore,
      lit,
    };
  } finally {
    still.dispose();
  }
}

void Promise.all([
  loadPacks(),
  loadTransitions(),
  loadBuiltin(),
  loadGenerators(),
  stickerGolden(base, WIDTH, HEIGHT),
  imageGolden(base, WIDTH, HEIGHT),
  textGolden(base, WIDTH, HEIGHT),
  backgroundCases(),
])
  .then(
    async ([loaded, builtinTransitions, own, made, stickerSet, imageSet, textSet, backgrounds]) => {
      Object.assign(CASES, backgrounds);
      stickers = stickerSet.stickers;
      // Text cases need the Noto fonts in .cache/fonts; without them they are left out (and said).
      stickerDeterminism = {
        ...stickerSet.determinism,
        ...imageSet.determinism,
        ...(textSet?.determinism ?? {}),
      };
      mediaImages = imageSet.images;
      textFonts = textSet?.fonts ?? [];
      emojiFont = textSet?.emoji ?? null;
      textItems = textSet?.textItems ?? {};
      if (textSet) Object.assign(CASES, textSet.cases);
      else
        document.getElementById("results")?.append("Text cases skipped: no fonts in .cache/fonts");
      Object.assign(CASES, stickerSet.cases, imageSet.cases);
      packs = loaded;
      transitions = builtinTransitions;
      builtin = own;
      generators = made;
      const generated = generatorGolden(made, base, WIDTH, HEIGHT);
      Object.assign(CASES, generated.cases);
      Object.assign(stickerDeterminism, generated.determinism);
      Object.assign(CASES, transitionCases(base, negative, letterboxed(0.6)));
      const packEffect = referenceEffect(loaded);
      effect = (use, picture, clipTime, layerScale) =>
        builtinReference(own, use, picture) ?? packEffect(use, picture, clipTime, layerScale);
      Object.assign(CASES, effectCases(loaded, base, overlay, negative));
      Object.assign(CASES, builtinCases(own, base, overlay));
      Object.assign(CASES, motionCases(base, overlay, negative));
      Object.assign(CASES, compoundCases(base, overlay, negative, WIDTH, HEIGHT));
      const cameras = await cameraGolden(
        { base, overlay, negative },
        loaded,
        textFonts,
        textItems,
        WIDTH,
        HEIGHT,
      );
      Object.assign(CASES, cameras.cases);
      const shapes = shapeGolden({ base, overlay, negative }, loaded);
      Object.assign(CASES, shapes.cases);
      stickerDeterminism = {
        ...stickerDeterminism,
        ...cameras.determinism,
        ...shapes.determinism,
      };
      Object.assign(window, {
        golden: {
          cases: () => Object.keys(CASES),
          run,
          determinism,
          transitionCount: () => transitions.length,
          // A slice of the transitions, so the runner can spread them over pages.
          transitions: (from = 0, to = transitions.length) =>
            transitionChecks(
              transitions.slice(from, to),
              base,
              negative,
              letterboxed(0.6),
              WIDTH,
              HEIGHT,
              gpuOptions(),
            ),
          effectErrors: () => ({ ...effectErrors }),
          // Scopes (S6.4): GPU counts of known pictures against the CPU reference.
          scopes: () => compareScopes(document.createElement("canvas"), scopeTestPictures()),
          // Frames made between two others and the footage blur (S9.5), against the scenes they are
          // of: PSNR in dB (decision 0052).
          // The cut-out and the person mask of effects (S11.1, S11.2) against a drawn person.
          person: () => personTest(new OffscreenCanvas(16, 16)),
          retime: () => {
            const canvas = () => new OffscreenCanvas(16, 16);
            const scenes = ["pan", "crossing", "turn", "zoom", "fast", "cut", "still"] as const;
            return scenes.map((scene) => {
              const { result, blendError } = betweenTest(canvas(), scene, 640, 360);
              const { blurred, sharp } = smearTest(canvas(), scene, 180, 640, 360);
              return { scene, ...result, blendError, blurred, sharp };
            });
          },
          textCases: () => textSet !== null,
          keys: () => ({ broken: `${loaded.broken.pack}/${loaded.broken.item.id}@1.0.0` }),
          compoundBudget,
        },
        pageReadyAt: performance.now(),
      });
    },
  )
  .catch((error: unknown) => {
    document.getElementById("results")?.append(String(error));
    Object.assign(window, { goldenError: String(error), pageReadyAt: performance.now() });
  });

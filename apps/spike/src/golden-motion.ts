// Motion blur golden frames (S5.6, decision 0039): clips whose keys move them, drawn through the
// engine's own `runDraw` (the placements of the frame's samples) and compared with the CPU
// reference, which averages the same placements in double precision.

import {
  flicksPerFrame,
  parseProperty,
  type Drive,
  type DriveSource,
  type MaskValues,
  DEFAULT_MASK_VALUES,
  NO_GRADE_VALUES,
} from "@renderly/core";
import {
  runDraw,
  toTransform,
  type Image,
  type ReferenceLayer,
  type Run,
  type TransformInput,
} from "@renderly/engine";

const S = 705_600_000;
const FRAME = flicksPerFrame([30, 1]);

/** A 2 s clip whose keys move it, with motion blur on; `extra` sets the rest of its transform. */
function moving(
  keys: Run["keys"],
  shutter: number,
  samples: number,
  extra: TransformInput = {},
): Run {
  return {
    source: 0,
    in: 0,
    out: 2 * S,
    start: 0,
    end: 2 * S,
    layer: 1,
    transform: toTransform(extra),
    ...(keys ? { keys } : {}),
    motionBlur: { frame: FRAME, shutter, samples },
  };
}

/** The clip's layer at frame `n` (30 fps), as the engine draws it: placements and all. */
function at(run: Run, image: Image, n: number, scale = 1): ReferenceLayer {
  const draw = runDraw(1, run, n * FRAME, scale);
  return {
    image,
    transform: draw.transform,
    ...(draw.seed !== undefined ? { seed: draw.seed } : {}),
    ...(draw.motion ? { motion: draw.motion } : {}),
  };
}

/** A fast slide across the frame in half a second, small enough to leave the base around it. */
const slide = (shutter: number, samples: number, extra: TransformInput = {}) =>
  moving(
    {
      position: [
        { t: 0, v: [-0.4, 0.05], ease: "linear" },
        { t: S / 2, v: [0.4, -0.05], ease: "linear" },
      ],
    },
    shutter,
    samples,
    { scaleX: 0.4, scaleY: 0.4, ...extra },
  );

/** Turning, growing and moving on eased keys: every placement field changes in the frame. */
const spin = (shutter: number, samples: number, extra: TransformInput = {}) =>
  moving(
    {
      position: [
        { t: 0, v: [-0.2, 0.1], ease: "bezier" },
        { t: 2 * S, v: [0.2, -0.1], ease: "auto" },
      ],
      scale: [
        { t: 0, v: [0.3, 0.3], ease: "linear" },
        { t: 2 * S, v: [0.8, 0.7], ease: "linear" },
      ],
      rotation: [
        { t: 0, v: -90, ease: "auto" },
        { t: S, v: 45, ease: "auto" },
        { t: 2 * S, v: 120, ease: "auto" },
      ],
    },
    shutter,
    samples,
    extra,
  );

/**
 * The M5 exit (phase 1): a clip following a curved motion path (S5.4) whose ease overshoots (its
 * first key's out handle carries progress to 1.9, as a drag in the graph editor's speed graph
 * does: S5.3), turning with the path (auto-orient), with motion blur on (S5.6). Half a second in,
 * the ease has carried it past its end key, where the path runs straight on.
 */
const exitRun = (): Run => ({
  ...moving(
    {
      position: [
        {
          t: 0,
          v: [-0.35, 0.2],
          ease: "bezier",
          out: [Math.round(0.3 * S), 1.9],
          pathOut: [0.1, -0.4],
        },
        {
          t: S,
          v: [0.25, -0.1],
          ease: "linear",
          in: [-Math.round(0.3 * S), 0],
          pathIn: [-0.2, -0.1],
        },
      ],
    },
    270,
    12,
    { scaleX: 0.3, scaleY: 0.3 },
  ),
  transform: { ...toTransform({ scaleX: 0.3, scaleY: 0.3 }), orient: 16 / 9 },
});

/** An expression over `links`, as core hands it to the engine (decision 0044). */
function drive(source: string, links: Record<string, DriveSource> = {}): Drive {
  const binding = { clip: "", component: "", path: "", delay: 0 };
  const parsed = parseProperty({
    source,
    links: Object.fromEntries(Object.keys(links).map((name) => [name, binding])),
  });
  if (!parsed.ok) throw new Error(parsed.error.message);
  return { tree: parsed.node, links, frame: FRAME, offset: 0, seed: 7 };
}

/**
 * Property links (S7.6): a position that wiggles about its own value, a turn read half a second
 * late from another clip's eased keys, and a scale that breathes.
 */
const linkedRun = (): Run => {
  const turn = [
    { t: 0, v: -60, ease: "auto" as const },
    { t: S, v: 80, ease: "auto" as const },
  ];
  const breathe = drive("value + 0.15 * sin(time * 5)");
  const blurred = moving(
    {
      position: [
        {
          t: 0,
          v: [0.05, 0],
          ease: "linear",
          drive: [drive("value + wiggle(3, 0.3)"), drive("wiggle(2, 0.2)")],
        },
      ],
      rotation: [
        {
          t: 0,
          v: 0,
          ease: "linear",
          drive: [
            drive("a * 0.5 + 10", {
              a: { keys: turn, value: 0, shift: -S / 2, from: 0, to: 2 * S },
            }),
          ],
        },
      ],
      scale: [{ t: 0, v: [0.4, 0.4], ease: "linear", drive: [breathe, breathe] }],
    },
    180,
    8,
  );
  const { motionBlur: _blur, ...sharp } = blurred;
  void _blur;
  return sharp;
};

const mask = (shape: MaskValues["shape"], fields: Partial<MaskValues> = {}): MaskValues => ({
  ...DEFAULT_MASK_VALUES,
  shape,
  ...fields,
});

/** The blur cases, over `base`, moving `overlay` (part-transparent) or `negative`. */
export function motionCases(
  base: Image,
  overlay: Image,
  negative: Image,
): Record<string, { layers: ReferenceLayer[] }> {
  const under: ReferenceLayer = { image: base, transform: toTransform({}) };
  return {
    "motion blur: a fast slide, 180°, 8 samples": {
      layers: [under, at(slide(180, 8), overlay, 7)],
    },
    "motion blur: a fast slide, 360°, 16 samples": {
      layers: [under, at(slide(360, 16), negative, 7)],
    },
    "motion blur: a fast slide, 2 samples": {
      layers: [under, at(slide(180, 2), negative, 7)],
    },
    "motion blur: turning and growing on eased keys, 270°, 12 samples": {
      layers: [under, at(spin(270, 12), overlay, 21)],
    },
    "motion blur: graded, keyed out on an ellipse mask, multiply at 80%": {
      layers: [
        under,
        at(
          spin(180, 8, {
            opacity: 0.8,
            blend: "multiply",
            grade: { ...NO_GRADE_VALUES, saturation: -0.6, contrast: 0.4 },
            mask: mask("ellipse", { width: 0.8, height: 0.7, feather: 0.05 }),
          }),
          negative,
          21,
        ),
      ],
    },
    "motion blur: a star mask with stroke and shadow (the full mask program)": {
      layers: [
        under,
        at(
          slide(180, 8, {
            mask: mask("star", {
              width: 0.9,
              height: 0.9,
              strokeWidth: 0.03,
              strokeColor: "#ffcc00",
              shadowOpacity: 0.6,
              shadowX: 0.05,
              shadowY: 0.05,
              shadowBlur: 0.02,
            }),
          }),
          negative,
          7,
        ),
      ],
    },
    "motion blur: at half preview quality (4 of 8 samples)": {
      layers: [under, at(slide(180, 8), overlay, 7, 0.5)],
    },
    "motion blur: past the last key, still (one sample)": {
      layers: [under, at(slide(180, 8), overlay, 30)],
    },
    "links: a wiggled position, a delayed turn and a breathing scale": {
      layers: [under, at(linkedRun(), overlay, 25)],
    },
    "M5 exit: a curved path, an overshooting ease and auto-orient, blurred (270°, 12 samples)": {
      layers: [under, at(exitRun(), overlay, 16)],
    },
  };
}

/**
 * Frames of a blurred clip, for the determinism check: frame N rendered cold equals frame N after
 * frames 0 to N in turn. `unblurred` is the same frame without its samples.
 */
export function motionDeterminism(base: Image, overlay: Image) {
  const under: ReferenceLayer = { image: base, transform: toTransform({}) };
  const of = (run: Run) => ({
    frame: (n: number): ReferenceLayer[] => [under, at(run, overlay, n)],
    unblurred: (n: number): ReferenceLayer[] => {
      const plain: ReferenceLayer = { ...at(run, overlay, n) };
      delete plain.motion;
      return [under, plain];
    },
  });
  return { "motion blur": of(spin(270, 12)), "M5 exit": of(exitRun()) };
}

/**
 * Property links: frames of the driven clip, and of the same clip without its expressions (what
 * the picture must differ from).
 */
export function linkDeterminism(base: Image, overlay: Image) {
  const under: ReferenceLayer = { image: base, transform: toTransform({}) };
  const { keys: _keys, ...plain } = linkedRun();
  void _keys;
  return {
    "property links": {
      frame: (n: number): ReferenceLayer[] => [under, at(linkedRun(), overlay, n)],
      unblurred: (n: number): ReferenceLayer[] => [under, at(plain, overlay, n)],
    },
  };
}

// The evaluator: what a sequence shows. Pure functions of the project, with no GPU objects, so
// they run in workers and tests, and preview and export read the same answer.
//
// - `evaluateSequence` lowers a sequence to layers of clips over media: what the engine plays.
// - `frameAt` is the frame graph at one time: which media, at which source time, on which layer,
//   with which transform. Its `hash` is stable: two times that show the same thing hash the same.
//
// Scope so far: video, effect and text tracks (text clips carry their text for the renderer, which
// lays it out), no compound clips.
// Hidden tracks and disabled clips draw nothing. Layer 0 is the bottom video track. Clips at a
// speed other than 1, constant or curved, carry their timing (timemap.ts), and their source time
// is read through it; freeze frames (speed 0) show `in` throughout.

import {
  ADJUST_FIELDS,
  ADJUST_POSITIVE,
  type AdjustField,
  type BlendMode,
  type CutoutBackground,
  type EffectParamValue,
  type MaskMode,
  type MaskShape,
  MASK_TEXT_FONT,
} from "./components";
import {
  behaviourOf,
  isDriven,
  isHexColour,
  keyToColour,
  progressAt,
  valueAt,
  type Key,
} from "./keyframes";
import {
  clampBand,
  clampWheel,
  depthValues,
  HSL_BANDS,
  WHEELS,
  type DepthValues,
  type HslBand,
  type Wheel,
} from "./colour-depth";
import { drivenSequence } from "./links";
import { pathDirection } from "./motion-path";
import {
  clipEnd,
  clipTiming,
  imageOf,
  isImage,
  isShape,
  sequenceDuration,
  sourceDuration,
  sourceSpan,
} from "./timeline";
import { retimeOf, reversedFrom, type Retime } from "./reverse";
import { sourceOffset, type ClipTiming } from "./timemap";
import { FLICKS_PER_SECOND, flicksPerFrame } from "./time";
import {
  trackTransitions,
  transitionClock,
  type TransitionUse,
  type TransitionWindow,
} from "./transitions";
import type { BackgroundSettings, Clip, MotionBlurSettings, Project, Sequence } from "./schema";
import {
  captionFrameAt,
  captionGraphOf,
  captionStyleOfGraph,
  captionTextStyle,
  type CaptionStyleResolver,
  type GraphCaption,
} from "./caption-frame";
import {
  baseStyleAt,
  counterText,
  resolveSpans,
  type CounterFormat,
  type TextComponent,
  type TextSpan,
} from "./text";
import {
  activeTextAnimations,
  type ActiveTextAnimation,
  type FrameCaption,
  type TextAnimationSlots,
} from "./text-animation";
import { shapeAt, type GraphShape, type ShapeComponent } from "./shape";
import type { ShapeTree } from "./shape-schema";
import type { TEXT_ALIGNS } from "./text-schema";
import type { Rate } from "./time";
import { clockAt, MAX_NESTING, nestAt, type ChainLink, type Clock, type Nest } from "./compound";
import { thenLine, thenStep, whenClock } from "./clock";
import {
  remapKeys,
  remapOf,
  remapPieces,
  remapStep,
  REVERSE_SLACK,
  turnedLead,
  type RemapComponent,
  type RemapPiece,
} from "./remap";
import {
  cameraMoves,
  cameraOf,
  camerasOver,
  filmsAt,
  viewfinderOf,
  type CameraLink,
} from "./camera";

/** How a picture of another shape fills the frame at scale 1 (the transform's `fit`). */
export type Fit = "fit" | "fill" | "stretch";

/**
 * How a layer is drawn: the transform component flattened (the anchor's place as a fraction of
 * the frame from its centre, x right and y down; scale per axis, 1 fits; rotation in degrees
 * clockwise about the anchor; the anchor as a fraction of the layer from its centre; mirroring;
 * opacity; how it fits the frame), then the crop component (each edge as a fraction of the fitted
 * picture) and the blend component's mode; the chroma key and the mask (S2.7), when on.
 */
export interface LayerTransform {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  anchorX: number;
  anchorY: number;
  flipX: boolean;
  flipY: boolean;
  opacity: number;
  fit: Fit;
  cropLeft: number;
  cropTop: number;
  cropRight: number;
  cropBottom: number;
  blend: BlendMode;
  /** The `adjust` component's values (all 0: no change). */
  grade: GradeValues;
  /** The project LUT the clip uses ("" for none), and how much of it. */
  lut: string;
  lutIntensity: number;
  /** The `chromaKey` component when it is on: applied to the source picture, before the grade. */
  key: KeyValues | null;
  /**
   * The `cutout` component when it is on (version 35, S11.1): applied to the source picture,
   * before the key. Absent when it is off, and on clips without media.
   */
  cutout?: CutoutValues;
  /** The `mask` component when it has a shape: applied after the grade, before the blend. */
  mask: MaskValues | null;
  /**
   * Several masks (version 28, S7.5): present instead of `mask` when the clip has more than one
   * mask with a shape. Coverage starts at 0 and each combines in order (`MaskUse.mode`; the first
   * one's is ignored); text masks and the plain shapes only, without stroke or shadow.
   */
  masks?: MaskUse[];
  /**
   * The clip's enabled pack effects (version 9), in the clip's order. The engine runs them in
   * slot order, keeping this order within a slot.
   */
  effects: EffectUse[];
  /**
   * Auto-orient (S5.4): present when the transform turns with its motion path, holding the
   * frame's aspect (width over height) so the path's direction is measured on screen. Keys add
   * that direction to `rotation`; without position keys nothing changes.
   */
  orient?: number;
  /**
   * The clip's parents (S7.3, decision 0042), nearest first, each placed at its own (clamped) time
   * and with no parents of its own: core `layerMatrix` composes them after the clip's own
   * placement. Absent: placed in the frame.
   */
  parents?: readonly Placement[];
  /**
   * Inlined from a compound clip (S7.2, decision 0041): the chain of outer placements at this
   * time and the clip planes of the enclosing compounds. Every drawing path places the layer
   * through core `placedMatrix`, which multiplies it in.
   */
  nest?: Nest;
}

/**
 * Auto-orient's turn at clip time `t` (S5.4): the direction of the position's motion on screen,
 * in degrees clockwise (y runs down), or 0 when the transform does not orient or nothing moves.
 * A pair keyed whole follows its path's direction; one keyed per axis takes the axes' velocity
 * over a thousandth of a second, centred on `t`.
 */
function orientation(transform: LayerTransform, keys: TransformKeys, t: number): number {
  const aspect = transform.orient;
  if (aspect === undefined) return 0;
  let d: readonly number[] | null = null;
  const whole = keys.position;
  const h = FLICKS_PER_SECOND / 2000;
  const first = whole?.[0];
  const last = whole?.[whole.length - 1];
  const outside =
    whole && first && last
      ? t < first.t
        ? behaviourOf(whole).before
        : t > last.t
          ? behaviourOf(whole).after
          : "hold"
      : "hold";
  if (whole && (isDriven(whole) || (whole.length > 1 && outside !== "hold"))) {
    // A driven position (S7.6) moves as its expression says; past the keys a looping, ping-ponging
    // or continuing one (S5.2) keeps moving. Its direction is the motion's own, measured over a
    // thousandth of a second like the axes below.
    const a = valueAt(whole, t - h) as number[];
    const b = valueAt(whole, t + h) as number[];
    d = [(b[0] ?? 0) - (a[0] ?? 0), (b[1] ?? 0) - (a[1] ?? 0)];
  } else if (whole && whole.length > 1) {
    const { i, p } = progressAt(whole, t);
    d = pathDirection(whole, i, p);
  } else if (keys.positionX || keys.positionY) {
    const axis = (list: Key[] | undefined) =>
      list && (list.length > 1 || isDriven(list))
        ? (valueAt(list, t + h) as number) - (valueAt(list, t - h) as number)
        : 0;
    d = [axis(keys.positionX), axis(keys.positionY)];
  }
  if (!d || (d[0] === 0 && d[1] === 0)) return 0;
  return (Math.atan2(d[1] as number, (d[0] as number) * aspect) * 180) / Math.PI;
}

/** One pack effect on a clip, as the engine runs it. */
export interface EffectUse {
  /** The effect component's id on its clip. */
  id: string;
  pack: string;
  item: string;
  version: string;
  /** The pack's content hash from the project's `packs` ("" for the app's own packs). */
  hash: string;
  /** Stored values by parameter key (the item's default for any left out). */
  params: Record<string, EffectParamValue>;
  /** Keyframes of numeric parameters, in clip time; evaluated away by `transformAt`. */
  keys?: Record<string, Key[]>;
  /** Fixed for this use of the item: from the clip's and the effect's ids (`u_seed`). */
  seed: number;
  /** The sequence's frame rate: effects count frames (`u_frame`) and step time by it. */
  rate: Rate;
}

/** `pack/item@version`: how an effect names its item. */
export const effectItemKey = (e: { pack: string; item: string; version: string }) =>
  `${e.pack}/${e.item}@${e.version}`;

/** True when a transform's effects have keyframes to evaluate. */
export const hasEffectKeys = (transform: LayerTransform) =>
  transform.effects.some((e) => e.keys !== undefined);

/** A chroma key (the `chromaKey` component's fields; components.ts says what each does). */
export interface KeyValues {
  color: string;
  tolerance: number;
  softness: number;
  spill: number;
  smoothing: number;
}

/** A cut-out (the `cutout` component's fields; components.ts says what each does). */
export interface CutoutValues {
  background: CutoutBackground;
  color: string;
  blur: number;
  edge: number;
  outlineWidth: number;
  outlineColor: string;
}

/**
 * A mask (the `mask` component's fields): its centre `x`, `y` as a fraction of the fitted picture
 * from its centre; `width`, `height` a fraction of the picture; the rest as in components.ts.
 */
export interface MaskValues {
  shape: Exclude<MaskShape, "none">;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  feather: number;
  expand: number;
  radius: number;
  invert: boolean;
  /** A star's points or a polygon's sides (version 18). */
  points: number;
  /** A star's inner corners as a share of its outer ones. */
  inner: number;
  /** A text mask's words and font. */
  text: string;
  font: { family: string; weight: number; italic: boolean };
  /** The stroke along the edge: width as a share of the picture's shorter side, 0 for none. */
  strokeWidth: number;
  strokeColor: string;
  /** The shadow of what the mask keeps: opacity (0 for none), colour, offset and softness. */
  shadowOpacity: number;
  shadowColor: string;
  shadowX: number;
  shadowY: number;
  shadowBlur: number;
}

/** One of a clip's several masks (S7.5): its id, how it combines, its values and own keys. */
export interface MaskUse {
  id: string;
  mode: MaskMode;
  values: MaskValues;
  /** Keys by the mask component's field names (`position`, `size`, …), in clip time. */
  keys?: Record<string, Key[]>;
}

/** A mask's values with every field at the component's default but its shape. */
export const DEFAULT_MASK_VALUES: Omit<MaskValues, "shape"> = {
  x: 0,
  y: 0,
  width: 0.5,
  height: 0.5,
  rotation: 0,
  feather: 0,
  expand: 0,
  radius: 0,
  invert: false,
  points: 5,
  inner: 0.5,
  text: "TEXT",
  font: { ...MASK_TEXT_FONT },
  strokeWidth: 0,
  strokeColor: "#ffffff",
  shadowOpacity: 0,
  shadowColor: "#000000",
  shadowX: 0,
  shadowY: 0,
  shadowBlur: 0,
};

/**
 * The grade of a layer: the `adjust` values, and (version 21) the curves, HSL bands and colour
 * wheels when they change anything (left out otherwise, so older pictures hash as before).
 */
export type GradeValues = Record<AdjustField, number> & DepthValues;

export const NO_GRADE_VALUES: GradeValues = Object.fromEntries(
  ADJUST_FIELDS.map((f) => [f, 0]),
) as unknown as GradeValues;

export const IDENTITY_TRANSFORM: LayerTransform = {
  x: 0,
  y: 0,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  anchorX: 0,
  anchorY: 0,
  flipX: false,
  flipY: false,
  opacity: 1,
  fit: "fit",
  cropLeft: 0,
  cropTop: 0,
  cropRight: 0,
  cropBottom: 0,
  blend: "normal",
  grade: NO_GRADE_VALUES,
  lut: "",
  lutIntensity: 1,
  key: null,
  mask: null,
  effects: [],
};

/** Animated fields: keyframes per field, in clip time (the crop's edges as cropLeft and so on). */
export type TransformKeys = Partial<
  Record<
    | AdjustField
    | "lutIntensity"
    | "position"
    | "positionX"
    | "positionY"
    | "scale"
    | "scaleX"
    | "scaleY"
    | "anchorX"
    | "anchorY"
    | "rotation"
    | "anchor"
    | "opacity"
    | "cropLeft"
    | "cropTop"
    | "cropRight"
    | "cropBottom"
    | "keyTolerance"
    | "keySoftness"
    | "keySpill"
    | "keySmoothing"
    | "cutoutBlur"
    | "cutoutEdge"
    | "cutoutOutlineWidth"
    | "maskPosition"
    | "maskSize"
    | "maskRotation"
    | "maskFeather"
    | "maskExpand"
    | "maskRadius"
    | "maskInner"
    | "maskStrokeWidth"
    | "maskShadowOpacity"
    | "maskShadowOffset"
    | "maskShadowBlur"
    | `hsl.${HslBand}`
    | `wheels.${Wheel}`,
    Key[]
  >
>;

export interface GraphClip {
  clip: string;
  media: string;
  /**
   * Source time at the clip's start, and where its source span ends. For a freeze frame only `in`
   * is shown, and `out - in` is just its length on the timeline.
   */
  in: number;
  out: number;
  start: number;
  /** Length on the timeline. */
  duration: number;
  /** How time runs when the speed is not 1 (and the clip is not a freeze frame). */
  timing?: ClipTiming;
  /**
   * The clip plays its media backwards (S9.5): `in`, `out` and every source time of this clip are
   * reversed source time, `reverse - real source time` (reverse.ts).
   */
  reverse?: number;
  /** How pictures between source frames are made, and the footage blur (S9.5), when not plain. */
  retime?: Retime;
  /** A freeze frame (speed 0): shows source time `in` throughout. */
  freeze?: true;
  /**
   * A sticker clip (version 12): `media` is "" and this is its item, `pack/item@version`. Its
   * source time (`in` onwards) is the sticker's own time.
   */
  sticker?: string;
  /**
   * The media is an image (version 33): nothing to decode frame by frame; the clip shows it at
   * source time `in` onwards, an animated one looping.
   */
  image?: true;
  /**
   * A generator clip (version 36): `media` is "" and this is the item that makes its picture, its
   * parameters' keys in clip time. Its source time is the generator's own time.
   */
  generator?: EffectUse;
  /** An adjustment layer's clip: no media (`media` is ""); its transform carries the grade. */
  adjustment?: true;
  /** A text clip (version 13): no media (`media` is ""); its text, resolved per frame. */
  text?: GraphText;
  /** A shape clip (version 37): no media (`media` is ""); its tree and keys. */
  shape?: GraphShape;
  /** The transform without animation (and where nothing is keyed). */
  transform: LayerTransform;
  /** Keyframes of the transform's fields, when it is animated. */
  keys?: TransformKeys;
  /** The clip's parent chain (S7.3), nearest first: `withParents` places it at each time. */
  parents?: ParentLink[];
  /**
   * The cameras on the tracks above it in its own sequence (S7.4, camera.ts), lowest first; those
   * above an enclosing compound are on its chain link. Shared by every clip of a track.
   */
  cameras?: readonly CameraLink[];
  /** The clip's track matte (S7.5): its source clip and that clip's span on the timeline. */
  matte?: GraphMatte;
  /** Another clip's matte source (S7.5): decoded and drawn into that matte, never composited. */
  matteSource?: true;
  /**
   * What a matte names this clip by when it is not `clip` (S7.5 in S7.2): an inlined clip's id
   * under its compound path, so two uses of one nested sequence keep their mattes apart.
   */
  ref?: string;
  /**
   * Motion blur is on and the clip has keys that move it (version 24, decision 0039): it is drawn
   * at the sequence's sub-frame placements (`motionPlacements`), averaged.
   */
  motionBlur?: true;
  /**
   * Where the clip's own time starts, when this piece of it plays elsewhere (a transition reads
   * a clip before its start or past its end): its keys and effects count clip time from here.
   */
  origin?: number;
  /**
   * Inlined from a compound clip (S7.2): the compound clips it is drawn through, innermost first
   * (compound.ts). Its `start` and `duration` are then its window on the played timeline, cut to
   * every compound's span.
   */
  chain?: ChainLink[];
  /**
   * The clip's own time at a timeline time, when it is not `t − start` (inlined from a compound):
   * keys, effects and texts read it, and the source time is `base` plus the clip's own map of it.
   */
  clock?: Clock;
  /** With `clock`: the source time at the clip's own time 0 (the stored clip's `in`). */
  base?: number;
  /**
   * The source time at a timeline time, said outright (S9.6, decision 0056): the clip, or a
   * compound clip it is in, is remapped. It then stands for `timing` and `base`, and never runs
   * backwards over this clip: a remapped clip is one graph clip for every stretch that runs one
   * way, and a stretch that plays its media backwards counts in reversed source time (`reverse`).
   */
  source?: Clock;
}

/** A track matte as the graph keeps it (S7.5, decision 0042). */
export interface GraphMatte {
  source: string;
  channel: "alpha" | "luma";
  invert: boolean;
  /** The source clip's span on the timeline: outside it the matte is empty. */
  start: number;
  end: number;
}

/**
 * A transition on a layer (S3.3, transitions.ts): during [start, end) the layer shows the
 * transition from the outgoing clip into the incoming one. `pieces` are what the transition reads
 * that the layer itself does not show: the incoming clip before the cut, from its head handle (or
 * its first frame held), and for an at-cut transition the outgoing clip after the cut, past its
 * end (or its last frame held). The engine plays them on a layer of their own.
 */
export interface GraphTransition extends TransitionWindow {
  use: TransitionUse;
  pieces: GraphClip[];
}

const zeroBands = () =>
  Object.fromEntries(HSL_BANDS.map((b) => [b, [0, 0, 0]])) as NonNullable<DepthValues["hsl"]>;
const zeroWheels = () =>
  Object.fromEntries(WHEELS.map((w) => [w, [0, 0, 0]])) as NonNullable<DepthValues["wheels"]>;

/** A transform at clip time `t`: each keyed field from its keys, the rest as set. */
export function transformAt(
  transform: LayerTransform,
  keys: TransformKeys | undefined,
  t: number,
): LayerTransform {
  const masksMove = transform.masks?.some((use) => use.keys !== undefined) ?? false;
  if (!keys && !masksMove) return hasEffectKeys(transform) ? effectsAt(transform, t) : transform;
  keys ??= {};
  const at = (field: keyof TransformKeys): number | number[] | undefined => {
    const list = keys[field];
    return list && list.length > 0 ? valueAt(list, t) : undefined;
  };
  const placement = placementAt(transform, keys, t);
  const opacity = at("opacity");
  let grade = transform.grade;
  for (const field of ADJUST_FIELDS) {
    const value = at(field);
    if (typeof value !== "number") continue;
    const low = (ADJUST_POSITIVE as readonly string[]).includes(field) ? 0 : -1;
    grade = { ...grade, [field]: Math.min(1, Math.max(low, value)) };
  }
  for (const band of HSL_BANDS) {
    const value = at(`hsl.${band}`);
    if (!Array.isArray(value)) continue;
    const hsl = grade.hsl ?? zeroBands();
    grade = { ...grade, hsl: { ...hsl, [band]: clampBand(value) } };
  }
  for (const name of WHEELS) {
    const value = at(`wheels.${name}`);
    if (!Array.isArray(value)) continue;
    const wheels = grade.wheels ?? zeroWheels();
    grade = { ...grade, wheels: { ...wheels, [name]: clampWheel(value) } };
  }
  const lutIntensity = at("lutIntensity");
  const edge = (field: keyof TransformKeys, fallback: number, low = 0, high = 1) => {
    const value = at(field);
    return typeof value === "number" ? Math.min(high, Math.max(low, value)) : fallback;
  };
  const key = transform.key && {
    ...transform.key,
    tolerance: edge("keyTolerance", transform.key.tolerance),
    softness: edge("keySoftness", transform.key.softness),
    spill: edge("keySpill", transform.key.spill),
    smoothing: edge("keySmoothing", transform.key.smoothing),
  };
  const cutout = transform.cutout && {
    ...transform.cutout,
    blur: edge("cutoutBlur", transform.cutout.blur),
    edge: edge("cutoutEdge", transform.cutout.edge, -1, 1),
    outlineWidth: edge("cutoutOutlineWidth", transform.cutout.outlineWidth, 0, 0.05),
  };
  const maskName = new Map<string, keyof TransformKeys>(MASK_KEYS);
  const mask =
    transform.mask &&
    animateMask(transform.mask, (field) => at(maskName.get(field) as keyof TransformKeys));
  const masks = transform.masks?.map((use) =>
    use.keys
      ? {
          ...use,
          values: animateMask(use.values, (field) => {
            const list = use.keys?.[field];
            return list && list.length > 0 ? valueAt(list, t) : undefined;
          }),
        }
      : use,
  );
  return {
    ...transform,
    ...placement,
    opacity: typeof opacity === "number" ? Math.min(1, Math.max(0, opacity)) : transform.opacity,
    cropLeft: edge("cropLeft", transform.cropLeft),
    cropTop: edge("cropTop", transform.cropTop),
    cropRight: edge("cropRight", transform.cropRight),
    cropBottom: edge("cropBottom", transform.cropBottom),
    grade,
    lutIntensity:
      typeof lutIntensity === "number"
        ? Math.min(1, Math.max(0, lutIntensity))
        : transform.lutIntensity,
    key,
    ...(cutout ? { cutout } : {}),
    mask,
    ...(masks ? { masks } : {}),
    effects: hasEffectKeys(transform) ? effectsAt(transform, t).effects : transform.effects,
  };
}

/** The fields that place a layer in the frame (core `layerMatrix` reads these). */
export type Placement = Pick<
  LayerTransform,
  "x" | "y" | "scaleX" | "scaleY" | "rotation" | "anchorX" | "anchorY" | "flipX" | "flipY"
> & {
  parents?: readonly Placement[];
  /** A motion blur sample's own outer placement, when a camera moves within it (S7.4). */
  nest?: Nest;
};

/**
 * One parent of a clip (S7.3, decision 0042) as the graph keeps it: its own placement and keys,
 * and the times it covers, so a child reads it at its nearest covered time.
 */
export interface ParentLink {
  clip: string;
  transform: LayerTransform;
  /** The placement keys only (motion), in the parent's clip time. */
  keys?: TransformKeys;
  /** The parent's start, and the start of its last frame: a child reads it clamped to these. */
  start: number;
  last: number;
}

/**
 * The parents' placements at timeline time `t`, nearest first. Each is read at its child's time
 * clamped to its own span, so a grandparent sees the parent's clamped time (decision 0042: a
 * parent's world matrix is its whole chain at the clamped time).
 */
export function parentPlacements(links: readonly ParentLink[], t: number): Placement[] {
  let at = t;
  return links.map((link) => {
    at = Math.min(link.last, Math.max(link.start, at));
    return placementAt(link.transform, link.keys, at - link.start);
  });
}

/** `transform` with its parents at timeline time `t` (unchanged without parents). */
export function withParents(
  transform: LayerTransform,
  links: readonly ParentLink[] | undefined,
  t: number,
): LayerTransform {
  return links && links.length > 0
    ? { ...transform, parents: parentPlacements(links, t) }
    : transform;
}

/** The keyed fields that move a layer: what motion blur follows (decision 0039). */
export const PLACEMENT_KEYS = [
  "position",
  "positionX",
  "positionY",
  "scale",
  "scaleX",
  "scaleY",
  "rotation",
  "anchor",
  "anchorX",
  "anchorY",
] as const;

/** Where a layer sits at clip time `t`: its placement fields with their keys evaluated. */
export function placementAt(
  transform: LayerTransform,
  keys: TransformKeys | undefined,
  t: number,
): Placement {
  const at = (field: keyof TransformKeys): number | number[] | undefined => {
    const list = keys?.[field];
    return list && list.length > 0 ? valueAt(list, t) : undefined;
  };
  const pair = (value: number | number[] | undefined, fallback: [number, number]) =>
    Array.isArray(value) ? [value[0] ?? fallback[0], value[1] ?? fallback[1]] : fallback;
  // A separated pair (S5.3) has a key list per axis; an axis without one keeps its value.
  const axis = (field: keyof TransformKeys, value: number) => {
    const v = at(field);
    return typeof v === "number" ? v : value;
  };
  const position = pair(at("position"), [
    axis("positionX", transform.x),
    axis("positionY", transform.y),
  ]);
  const scale = pair(at("scale"), [
    axis("scaleX", transform.scaleX),
    axis("scaleY", transform.scaleY),
  ]);
  const anchor = pair(at("anchor"), [
    axis("anchorX", transform.anchorX),
    axis("anchorY", transform.anchorY),
  ]);
  const rotation = at("rotation");
  return {
    x: position[0] ?? transform.x,
    y: position[1] ?? transform.y,
    scaleX: Math.max(1e-6, scale[0] ?? transform.scaleX),
    scaleY: Math.max(1e-6, scale[1] ?? transform.scaleY),
    anchorX: anchor[0] ?? transform.anchorX,
    anchorY: anchor[1] ?? transform.anchorY,
    // Auto-orient (S5.4) turns the layer with its motion, so motion blur's samples turn too.
    rotation:
      (typeof rotation === "number" ? rotation : transform.rotation) +
      orientation(transform, keys ?? {}, t),
    flipX: transform.flipX,
    flipY: transform.flipY,
  };
}

/** The transform with its effects' keyed parameters at clip time `t` (and their keys gone). */
function effectsAt(transform: LayerTransform, t: number): LayerTransform {
  return {
    ...transform,
    effects: transform.effects.map((effect) => effectUseAt(effect, t)),
  };
}

/** One effect (or generator) with its keyed parameters at clip time `t`, and their keys gone. */
export function effectUseAt(effect: EffectUse, t: number): EffectUse {
  if (!effect.keys) return effect;
  const { keys, ...rest } = effect;
  const params = { ...effect.params };
  for (const [field, list] of Object.entries(keys))
    if (list.length > 0) {
      const value = valueAt(list, t);
      // A colour's keys hold its components: back to "#rrggbb" (S3.4).
      params[field] = (
        isHexColour(effect.params[field]) && Array.isArray(value) ? keyToColour(value) : value
      ) as EffectParamValue;
    }
  return { ...rest, params };
}

/**
 * A text clip's text as the graph keeps it (the `text` and `textAnimation` components): `frameAt`
 * resolves it at each time into a `FrameText`.
 */
export interface GraphText {
  content: string;
  style: TextComponent["style"];
  runs: TextComponent["runs"];
  boxMode: TextComponent["boxMode"];
  width: number;
  /** Keys of style values, by path ("style.size"), in clip time. */
  keys?: Record<string, Key[]>;
  /** The in, out and loop animations, when the clip has any. */
  animation?: TextAnimationSlots;
  /** The clip's length: where an out animation ends. */
  duration: number;
  /** Pinned packs of the animations' items: id, version, content hash. */
  packs?: { id: string; version: string; hash: string }[];
  /**
   * A caption clip (S4.8): its words, timing and caption style. `content` is then "" and `style`
   * the base text style; `frameTextAt` shows the page on screen at each time.
   */
  caption?: GraphCaption;
  /** A counter (version 30, S7.6): the number shown instead of `content`, and its keys. */
  counter?: CounterFormat & { value: number; keys?: Key[] };
}

/**
 * Everything the renderer needs to draw a text clip at one time, besides the clip's transform
 * (on the `FrameLayer`): lay out `content` with the `spans`' styles, place it, then animate its
 * glyphs with `textGlyphStates(units, animations, resolve)`.
 */
export interface FrameText {
  content: string;
  /** Styles in order, covering the content, keyed values applied (text.ts `resolveSpans`). */
  spans: TextSpan[];
  /** Line layout, from the text's own style at this time. */
  align: (typeof TEXT_ALIGNS)[number];
  lineSpacing: number;
  /** "auto": as wide as the longest line; "fixed": lines wrap within `width` style units. */
  boxMode: "auto" | "fixed";
  width: number;
  /** The text's own background box at this time (runs may add boxes of their own). */
  box: TextComponent["style"]["box"];
  /** Frame pixels per style unit: the frame's shorter side / 1080. */
  unit: number;
  /** The animations running now, with their progress (text-animation.ts). */
  animations: ActiveTextAnimation[];
  /** A caption page (S4.8): its words' times and ranges, the word animators and placement. */
  caption?: FrameCaption;
}

/**
 * A text graph clip resolved at clip time `t` on a frame `width` by `height`. A caption clip's
 * style item is found by `captionStyle` (the renderer's items); without it, the default style.
 */
export function frameTextAt(
  text: GraphText,
  t: number,
  width: number,
  height: number,
  captionStyle?: CaptionStyleResolver,
): FrameText {
  if (text.caption) {
    const style = captionStyleOfGraph(text.caption, captionStyle);
    const base = captionTextStyle(text.caption, text.style, style);
    const page = captionFrameAt(text.caption, style, base, t);
    return {
      content: page?.content ?? "",
      spans: page?.spans ?? [],
      align: base.align,
      lineSpacing: base.lineSpacing,
      boxMode: "auto",
      width: text.width,
      box: base.box,
      unit: Math.min(width, height) / 1080,
      animations: page?.animations ?? [],
      ...(page ? { caption: page.caption } : {}),
    };
  }
  const base = baseStyleAt(text, t);
  const { counter } = text;
  let content = text.content;
  if (counter) {
    const keyed = counter.keys?.length ? valueAt(counter.keys, t) : counter.value;
    const value = typeof keyed === "number" ? keyed : counter.value;
    content = counterText(Math.min(1e15, Math.max(-1e15, value)), counter);
  }
  return {
    content,
    // A counter is one run of the text's own style: runs are ranges of the content it replaces.
    spans: resolveSpans(counter ? { ...text, content, runs: [] } : text, t),
    align: base.align,
    lineSpacing: base.lineSpacing,
    boxMode: text.boxMode,
    width: text.width,
    box: base.box,
    unit: Math.min(width, height) / 1080,
    animations: activeTextAnimations(text.animation, t, text.duration, text.packs),
  };
}

export interface GraphLayer {
  track: string;
  /**
   * "video" layers draw their clips' media; "adjustment" layers (effect tracks) grade everything
   * below them where their clips are, mixed in by the clip's opacity; "text" layers (text tracks)
   * draw their clips' text.
   */
  kind: "video" | "adjustment" | "text";
  muted: boolean;
  /** Sorted by start, never overlapping. */
  clips: GraphClip[];
  /** Transitions on this layer's cuts, in order (video layers only). */
  transitions?: GraphTransition[];
  /**
   * A track holding compound clips is several layers (S7.2): this one's place among them, 0 at
   * the bottom. Its clips may then be of any kind (video, sticker, text, adjustment).
   */
  sublayer?: number;
}

export interface SequenceGraph {
  sequence: string;
  width: number;
  height: number;
  fps: Rate;
  background: BackgroundSettings;
  /** The shutter and the export sample count of clips with motion blur on (version 24). */
  motionBlur: MotionBlurSettings;
  /** Bottom first. Only tracks that draw something. */
  layers: GraphLayer[];
  /** The sequence's length, including tracks that draw nothing (audio). */
  duration: number;
  /** Clips left out because this version cannot play them yet, with the reason. */
  skipped: { clip: string; reason: "compound" | "unavailable" }[];
}

export interface EvaluateOptions {
  /** False for media that cannot be read now (offline, or no decoder): its clips draw nothing. */
  available?: (media: string) => boolean;
}

interface TransformComponent {
  keys?: Record<string, Key[]>;
  position?: [number, number];
  scale?: [number, number];
  rotation?: number;
  anchor?: [number, number];
  flipX?: boolean;
  flipY?: boolean;
  opacity?: number;
  fit?: Fit;
  separated?: ("position" | "scale" | "anchor")[];
  autoOrient?: boolean;
  motionBlur?: boolean;
}

interface CropComponent {
  keys?: Record<string, Key[]>;
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
}

interface KeyComponent extends Partial<KeyValues> {
  enabled?: boolean;
}

interface CutoutComponent extends Partial<CutoutValues> {
  enabled?: boolean;
}

interface MaskComponent {
  id?: string;
  mode?: MaskMode;
  keys?: Record<string, Key[]>;
  shape?: MaskShape;
  position?: [number, number];
  size?: [number, number];
  rotation?: number;
  feather?: number;
  expand?: number;
  radius?: number;
  invert?: boolean;
  points?: number;
  inner?: number;
  text?: string;
  fontFamily?: string;
  fontWeight?: number;
  fontItalic?: boolean;
  strokeWidth?: number;
  strokeColor?: string;
  shadowOpacity?: number;
  shadowColor?: string;
  shadowOffset?: [number, number];
  shadowBlur?: number;
}

function componentOf<T>(clip: Clip, type: string): T | undefined {
  return (clip.components as { type: string }[]).find((x) => x.type === type) as T | undefined;
}

interface EffectComponent {
  type: "effect";
  id: string;
  pack: string;
  item: string;
  version: string;
  enabled?: boolean;
  params?: Record<string, EffectParamValue>;
  keys?: Record<string, Key[]>;
}

/** A generator clip's item as the engine runs it (S12.1), its seed the one the clip keeps. */
function generatorOf(clip: Clip, project: Project, rate: Rate): EffectUse | undefined {
  const g = componentOf<EffectComponent & { seed?: number }>(clip, "generator");
  if (!g) return undefined;
  const ref = project.packs.find((p) => p.id === g.pack && p.version === g.version);
  return {
    id: g.id,
    pack: g.pack,
    item: g.item,
    version: g.version,
    hash: ref?.hash ?? "",
    params: { ...g.params },
    ...(g.keys && Object.keys(g.keys).length > 0 ? { keys: g.keys } : {}),
    seed: g.seed ?? 0,
    rate: [rate[0], rate[1]],
  };
}

/** A clip's enabled effects, with what the engine needs to run them. */
function effectsOf(clip: Clip, project: Project, rate: Rate): EffectUse[] {
  const effects: EffectUse[] = [];
  for (const c of clip.components as { type: string }[]) {
    if (c.type !== "effect") continue;
    const e = c as EffectComponent;
    if (e.enabled === false) continue;
    const ref = project.packs.find((p) => p.id === e.pack && p.version === e.version);
    const keys = e.keys && Object.keys(e.keys).length > 0 ? e.keys : undefined;
    effects.push({
      id: e.id,
      pack: e.pack,
      item: e.item,
      version: e.version,
      hash: ref?.hash ?? "",
      params: { ...e.params },
      ...(keys ? { keys } : {}),
      seed: parseInt(stableHash([clip.id, e.id]).slice(0, 8), 16) >>> 0,
      rate: [rate[0], rate[1]],
    });
  }
  return effects;
}

/**
 * A piece a transition reads beyond what the layer shows (see GraphTransition): `clip` played over
 * [from, to) of the timeline, which lies before its start or after its end. Read from its source
 * when it plays at speed 1 and the source has the frames; otherwise its edge frame is held.
 */
function piece(
  project: Project,
  sequence: Sequence,
  clip: Clip,
  own: GraphClip,
  from: number,
  to: number,
): GraphClip {
  const before = to <= clip.start;
  const length = to - from;
  const loop = imageOf(project, clip)?.animation?.loop;
  // A remapped clip (S9.6) holds its edge frame, like any clip at another speed.
  const mapped = own.source !== undefined || remapOf(clip) !== undefined;
  const plain = own.timing === undefined && !own.freeze && clip.speed === 1 && !mapped;
  const asked = before ? clip.in - (clip.start - from) : own.out + (from - clipEnd(clip));
  // An animated image loops: before its time 0 it shows the loop before (version 33).
  const sourceIn = loop && asked < 0 ? asked + Math.ceil(-asked / loop) * loop : asked;
  const fits = plain && sourceIn >= 0 && sourceIn + length <= sourceDuration(project, clip);
  // The edge frame: the clip's first, or the one showing on its last frame of the timeline.
  const first = mapped ? sourceTimeOf(own, clip.start) : clip.in;
  const edge = before ? first : sourceTimeOf(own, clipEnd(clip) - flicksPerFrame(sequence.fps));
  return {
    clip: clip.id,
    media: own.media,
    ...(own.image ? { image: true as const } : {}),
    in: fits ? sourceIn : edge,
    out: fits ? sourceIn + length : edge + length,
    start: from,
    duration: length,
    ...(fits ? {} : { freeze: true as const }),
    ...(own.reverse !== undefined ? { reverse: own.reverse } : {}),
    ...(fits && own.retime ? { retime: own.retime } : {}),
    transform: own.transform,
    ...(own.keys ? { keys: own.keys } : {}),
    ...(own.parents ? { parents: own.parents } : {}),
    ...(own.cameras ? { cameras: own.cameras } : {}),
    ...(own.motionBlur ? { motionBlur: true as const } : {}),
    origin: clip.start,
  };
}

/** A track's transitions as graph transitions, between clips that are both on the layer. */
function transitionsOf(
  project: Project,
  sequence: Sequence,
  track: Sequence["tracks"][number],
  clips: readonly GraphClip[],
): GraphTransition[] {
  const out: GraphTransition[] = [];
  for (const window of trackTransitions(sequence, track)) {
    const a = track.clips.find((c) => c.id === window.from) as Clip;
    const b = track.clips.find((c) => c.id === window.to) as Clip;
    // A remapped clip is several graph clips: the last stretch of one, the first of the other.
    const ownA = clips.filter((c) => c.clip === a.id).pop();
    const ownB = clips.find((c) => c.clip === b.id);
    if (!ownA || !ownB) continue;
    const t = window.transition;
    const ref = project.packs.find((p) => p.id === t.pack && p.version === t.version);
    const pieces: GraphClip[] = [];
    if (window.start < window.at)
      pieces.push(piece(project, sequence, b, ownB, window.start, window.at));
    if (window.at < window.end)
      pieces.push(piece(project, sequence, a, ownA, window.at, window.end));
    out.push({
      from: window.from,
      to: window.to,
      start: window.start,
      at: window.at,
      end: window.end,
      use: {
        pack: t.pack,
        item: t.item,
        version: t.version,
        hash: ref?.hash ?? "",
        params: { ...t.params },
        easing: t.easing,
        overlap: t.overlap,
        seed: parseInt(stableHash([a.id, "transitionOut"]).slice(0, 8), 16) >>> 0,
        rate: [sequence.fps[0], sequence.fps[1]],
      },
      pieces,
    });
  }
  return out;
}

/** A text clip's text for the graph, or undefined when the clip has no `text` component. */
function textOf(clip: Clip, project: Project): GraphText | undefined {
  const caption = captionGraphOf(clip, project.packs);
  if (caption)
    return {
      content: "",
      style: caption.style,
      runs: [],
      boxMode: "auto",
      width: 960,
      duration: clip.duration,
      caption: caption.caption,
    };
  const text = componentOf<TextComponent>(clip, "text");
  if (!text) return undefined;
  const counter = componentOf<
    CounterFormat & { value: number; keys?: Record<string, Key[]> } & Record<string, unknown>
  >(clip, "counter");
  const counting = counter?.keys?.["value"];
  const animation = componentOf<TextAnimationSlots>(clip, "textAnimation");
  const slots: TextAnimationSlots = {};
  for (const slot of ["in", "out", "loop"] as const) {
    const use = animation?.[slot];
    if (use) slots[slot] = use;
  }
  const keys = Object.fromEntries(
    Object.entries(text.keys ?? {}).filter(
      ([path, list]) => path.startsWith("style.") && list.length > 0,
    ),
  );
  const pinned = Object.values(slots)
    .filter((use) => use.pack !== undefined)
    .map((use) => project.packs.find((p) => p.id === use.pack && p.version === use.version))
    .filter((p) => p !== undefined);
  return {
    content: text.content,
    style: text.style,
    runs: text.runs,
    boxMode: text.boxMode,
    width: text.width,
    ...(Object.keys(keys).length > 0 ? { keys } : {}),
    ...(Object.keys(slots).length > 0 ? { animation: slots } : {}),
    duration: clip.duration,
    ...(pinned.length > 0 ? { packs: pinned.map((p) => ({ ...p })) } : {}),
    ...(counter
      ? {
          counter: {
            value: counter.value,
            decimals: counter.decimals,
            prefix: counter.prefix,
            suffix: counter.suffix,
            grouping: counter.grouping,
            ...(counting?.length ? { keys: counting } : {}),
          },
        }
      : {}),
  };
}

/** A mask component's values, or null when it has no shape. */
function maskValuesOf(mask: MaskComponent | undefined): MaskValues | null {
  return mask?.shape && mask.shape !== "none"
    ? {
        shape: mask.shape,
        x: mask.position?.[0] ?? 0,
        y: mask.position?.[1] ?? 0,
        width: mask.size?.[0] ?? 0.5,
        height: mask.size?.[1] ?? 0.5,
        rotation: mask.rotation ?? 0,
        feather: mask.feather ?? 0,
        expand: mask.expand ?? 0,
        radius: mask.radius ?? 0,
        invert: mask.invert ?? false,
        points: mask.points ?? 5,
        inner: mask.inner ?? 0.5,
        text: mask.text ?? "TEXT",
        font: {
          family: mask.fontFamily ?? MASK_TEXT_FONT.family,
          weight: mask.fontWeight ?? MASK_TEXT_FONT.weight,
          italic: mask.fontItalic ?? MASK_TEXT_FONT.italic,
        },
        strokeWidth: mask.strokeWidth ?? 0,
        strokeColor: mask.strokeColor ?? "#ffffff",
        shadowOpacity: mask.shadowOpacity ?? 0,
        shadowColor: mask.shadowColor ?? "#000000",
        shadowX: mask.shadowOffset?.[0] ?? 0,
        shadowY: mask.shadowOffset?.[1] ?? 0,
        shadowBlur: mask.shadowBlur ?? 0,
      }
    : null;
}

/**
 * A clip's masks (S7.5): the first mask component as before, or, when the clip has several masks
 * with a shape (or its one shaped mask is not its first), all of them in order as `multi`, each
 * with its own keys (component field names). The first mask path is what every clip had before
 * version 28, so its pictures are unchanged.
 */
function masksOf(clip: Clip): { first: MaskComponent | undefined; multi: MaskUse[] | null } {
  const all = (clip.components as { type: string }[]).filter(
    (c) => c.type === "mask",
  ) as MaskComponent[];
  const first = all[0];
  const shaped = all.filter((m) => m.shape !== undefined && m.shape !== "none");
  if (shaped.length === 0 || (shaped.length === 1 && shaped[0] === first))
    return { first, multi: null };
  return {
    first,
    multi: shaped.map((m) => {
      const keys = Object.fromEntries(
        Object.entries(m.keys ?? {}).filter(([, list]) => list.length > 0),
      );
      return {
        id: m.id ?? "",
        mode: m.mode ?? "add",
        values: maskValuesOf(m) as MaskValues,
        ...(Object.keys(keys).length > 0 ? { keys } : {}),
      };
    }),
  };
}

/** The keyframable mask fields (component names), as `MASK_ANIMATABLE` lists them. */
type MaskField = (typeof MASK_KEYS)[number][0];

/** `mask` with its keyed fields at their values: `read` gives a field's value at the time. */
function animateMask(
  mask: MaskValues,
  read: (field: MaskField) => number | number[] | undefined,
): MaskValues {
  const pair = (value: number | number[] | undefined, fallback: [number, number]) =>
    Array.isArray(value) ? [value[0] ?? fallback[0], value[1] ?? fallback[1]] : fallback;
  const edge = (field: MaskField, fallback: number, low = 0, high = 1) => {
    const value = read(field);
    return typeof value === "number" ? Math.min(high, Math.max(low, value)) : fallback;
  };
  const at2 = pair(read("position"), [mask.x, mask.y]);
  const size = pair(read("size"), [mask.width, mask.height]);
  const turn = read("rotation");
  const out: MaskValues = {
    ...mask,
    x: at2[0] ?? mask.x,
    y: at2[1] ?? mask.y,
    width: Math.max(0, size[0] ?? mask.width),
    height: Math.max(0, size[1] ?? mask.height),
    rotation: typeof turn === "number" ? turn : mask.rotation,
    feather: edge("feather", mask.feather),
    expand: edge("expand", mask.expand, -1, 1),
    radius: edge("radius", mask.radius),
    inner: edge("inner", mask.inner, 0.05, 1),
    strokeWidth: edge("strokeWidth", mask.strokeWidth),
    shadowOpacity: edge("shadowOpacity", mask.shadowOpacity),
    shadowBlur: edge("shadowBlur", mask.shadowBlur),
  };
  const offset = read("shadowOffset");
  if (Array.isArray(offset)) {
    const clampOffset = (v: number | undefined, fallback: number) =>
      Math.min(1, Math.max(-1, v ?? fallback));
    out.shadowX = clampOffset(offset[0], mask.shadowX);
    out.shadowY = clampOffset(offset[1], mask.shadowY);
  }
  return out;
}

/** `aspect` is the frame's width over its height (for auto-orient). */
function transformOf(clip: Clip, effects: EffectUse[], aspect: number): LayerTransform {
  const c = componentOf<TransformComponent>(clip, "transform");
  const crop = componentOf<CropComponent>(clip, "crop");
  const blend = componentOf<{ mode?: BlendMode }>(clip, "blend")?.mode ?? "normal";
  const adjust = componentOf<Partial<GradeValues>>(clip, "adjust");
  const lut = componentOf<{ lut?: string; intensity?: number }>(clip, "lut");
  const key = componentOf<KeyComponent>(clip, "chromaKey");
  const cutout = componentOf<CutoutComponent>(clip, "cutout");
  const masks = masksOf(clip);
  return {
    x: c?.position?.[0] ?? 0,
    y: c?.position?.[1] ?? 0,
    scaleX: c?.scale?.[0] ?? 1,
    scaleY: c?.scale?.[1] ?? 1,
    rotation: c?.rotation ?? 0,
    anchorX: c?.anchor?.[0] ?? 0,
    anchorY: c?.anchor?.[1] ?? 0,
    flipX: c?.flipX ?? false,
    flipY: c?.flipY ?? false,
    opacity: c?.opacity ?? 1,
    fit: c?.fit ?? "fit",
    cropLeft: crop?.left ?? 0,
    cropTop: crop?.top ?? 0,
    cropRight: crop?.right ?? 0,
    cropBottom: crop?.bottom ?? 0,
    blend,
    grade: {
      ...(Object.fromEntries(
        ADJUST_FIELDS.map((f) => [f, adjust?.[f] ?? 0]),
      ) as unknown as GradeValues),
      ...depthValues({
        curves: componentOf<NonNullable<Parameters<typeof depthValues>[0]["curves"]>>(
          clip,
          "curves",
        ),
        hsl: componentOf<NonNullable<Parameters<typeof depthValues>[0]["hsl"]>>(clip, "hsl"),
        wheels: componentOf<NonNullable<Parameters<typeof depthValues>[0]["wheels"]>>(
          clip,
          "wheels",
        ),
      }),
    },
    lut: lut?.lut ?? "",
    lutIntensity: lut?.intensity ?? 1,
    key: key?.enabled
      ? {
          color: key.color ?? "#00b140",
          tolerance: key.tolerance ?? 0.25,
          softness: key.softness ?? 0.1,
          spill: key.spill ?? 0.5,
          smoothing: key.smoothing ?? 0,
        }
      : null,
    ...(cutout?.enabled && clip.media
      ? {
          cutout: {
            background: cutout.background ?? "none",
            color: cutout.color ?? "#ffffff",
            blur: cutout.blur ?? 0.5,
            edge: cutout.edge ?? 0,
            outlineWidth: cutout.outlineWidth ?? 0,
            outlineColor: cutout.outlineColor ?? "#ffffff",
          },
        }
      : {}),
    mask: masks.multi ? null : maskValuesOf(masks.first),
    ...(masks.multi ? { masks: masks.multi } : {}),
    effects,
    ...(c?.autoOrient ? { orient: aspect } : {}),
  };
}

const ANIMATABLE = ["position", "scale", "rotation", "anchor", "opacity"] as const;
const CROP_EDGES = [
  ["left", "cropLeft"],
  ["top", "cropTop"],
  ["right", "cropRight"],
  ["bottom", "cropBottom"],
] as const;

const KEY_KEYS = [
  ["tolerance", "keyTolerance"],
  ["softness", "keySoftness"],
  ["spill", "keySpill"],
  ["smoothing", "keySmoothing"],
] as const;
const CUTOUT_KEYS = [
  ["blur", "cutoutBlur"],
  ["edge", "cutoutEdge"],
  ["outlineWidth", "cutoutOutlineWidth"],
] as const;
const MASK_KEYS = [
  ["position", "maskPosition"],
  ["size", "maskSize"],
  ["rotation", "maskRotation"],
  ["feather", "maskFeather"],
  ["expand", "maskExpand"],
  ["radius", "maskRadius"],
  ["inner", "maskInner"],
  ["strokeWidth", "maskStrokeWidth"],
  ["shadowOpacity", "maskShadowOpacity"],
  ["shadowOffset", "maskShadowOffset"],
  ["shadowBlur", "maskShadowBlur"],
] as const;

/** The keyframes of the transform, crop, colour, key and mask, when any field is animated. */
function keysOf(clip: Clip): TransformKeys | undefined {
  const keys: TransformKeys = {};
  const transform = componentOf<TransformComponent>(clip, "transform")?.keys;
  const separated = componentOf<TransformComponent>(clip, "transform")?.separated ?? [];
  for (const field of ANIMATABLE) {
    if ((separated as readonly string[]).includes(field)) continue;
    const list = transform?.[field];
    if (list && list.length > 0) keys[field] = list;
  }
  // Separated pairs (S5.3): one key list per axis.
  for (const pair of separated)
    for (const [axis, suffix] of [
      ["x", "X"],
      ["y", "Y"],
    ] as const) {
      const list = transform?.[`${pair}.${axis}`];
      if (list && list.length > 0) keys[`${pair}${suffix}` as keyof TransformKeys] = list;
    }
  const crop = componentOf<CropComponent>(clip, "crop")?.keys;
  for (const [field, name] of CROP_EDGES) {
    const list = crop?.[field];
    if (list && list.length > 0) keys[name] = list;
  }
  const adjust = componentOf<{ keys?: Record<string, Key[]> }>(clip, "adjust")?.keys;
  for (const field of ADJUST_FIELDS) {
    const list = adjust?.[field];
    if (list && list.length > 0) keys[field] = list;
  }
  const hsl = componentOf<{ keys?: Record<string, Key[]> }>(clip, "hsl")?.keys;
  for (const band of HSL_BANDS) {
    const list = hsl?.[band];
    if (list && list.length > 0) keys[`hsl.${band}`] = list;
  }
  const wheels = componentOf<{ keys?: Record<string, Key[]> }>(clip, "wheels")?.keys;
  for (const name of WHEELS) {
    const list = wheels?.[name];
    if (list && list.length > 0) keys[`wheels.${name}`] = list;
  }
  const intensity = componentOf<{ keys?: Record<string, Key[]> }>(clip, "lut")?.keys?.["intensity"];
  if (intensity && intensity.length > 0) keys.lutIntensity = intensity;
  const multi = masksOf(clip).multi !== null;
  for (const [type, fields] of [
    ["chromaKey", KEY_KEYS],
    ["cutout", CUTOUT_KEYS],
    ["mask", MASK_KEYS],
  ] as const) {
    // Several masks keep their keys with them (`LayerTransform.masks`).
    if (type === "mask" && multi) continue;
    const own = componentOf<{ keys?: Record<string, Key[]> }>(clip, type)?.keys;
    for (const [field, name] of fields) {
      const list = own?.[field];
      if (list && list.length > 0) keys[name] = list;
    }
  }
  return Object.keys(keys).length > 0 ? keys : undefined;
}

const moves = (keys: TransformKeys | undefined) =>
  PLACEMENT_KEYS.some((field) => (keys?.[field]?.length ?? 0) > 0);

/**
 * True when a clip's motion blur is on and something moves it: its own keys, a parent's or a
 * camera's (text clips have no switch: 0039).
 */
function blurs(
  clip: Clip,
  keys: TransformKeys | undefined,
  parents: ParentLink[] | undefined,
  cameras: readonly CameraLink[],
): boolean {
  return (
    componentOf<TransformComponent>(clip, "transform")?.motionBlur === true &&
    (moves(keys) || (parents ?? []).some((link) => moves(link.keys)) || cameras.some(cameraMoves))
  );
}

/** The component that places a clip: its transform, or a camera's viewfinder (S7.4). */
export const placesClip = (type: unknown) => type === "transform" || type === "camera";

/** The parent a clip's transform (or camera) names (S7.3), if any. */
export const parentOf = (clip: { components: readonly unknown[] }): string | undefined =>
  (clip.components as { type: string; parent?: string }[]).find(
    (c) => placesClip(c.type) && c.parent !== undefined,
  )?.parent;

/** Every clip of a sequence by id. */
export function clipsById(sequence: Pick<Sequence, "tracks">): Map<string, Clip> {
  const byId = new Map<string, Clip>();
  for (const track of sequence.tracks) for (const c of track.clips) byId.set(c.id, c as Clip);
  return byId;
}

/** A clip's track matte as the graph keeps it, when its source is a clip of the sequence. */
function matteOf(clip: Clip, byId: ReadonlyMap<string, Clip>): GraphMatte | undefined {
  const matte = componentOf<{ source?: string; channel?: "alpha" | "luma"; invert?: boolean }>(
    clip,
    "matte",
  );
  const source = matte?.source !== undefined ? byId.get(matte.source) : undefined;
  if (!matte || !source) return undefined;
  return {
    source: source.id,
    channel: matte.channel ?? "alpha",
    invert: matte.invert ?? false,
    start: source.start,
    end: source.start + source.duration,
  };
}

/** The deepest a parent chain may go (decision 0042). */
export const MAX_PARENT_DEPTH = 16;

/**
 * A clip's parent chain, nearest first, as links the graph keeps (S7.3). Stops at a missing clip,
 * a cycle or MAX_PARENT_DEPTH (a stored project has none of these).
 */
export function parentLinks(
  sequence: Pick<Sequence, "tracks" | "width" | "height" | "fps">,
  clip: Clip,
  byId: ReadonlyMap<string, Clip> = clipsById(drivenSequence(sequence)),
): ParentLink[] | undefined {
  if (parentOf(clip) === undefined) return undefined;
  const frame = flicksPerFrame(sequence.fps);
  const links: ParentLink[] = [];
  const seen = new Set([clip.id]);
  for (let id = parentOf(clip); id !== undefined;) {
    const parent = byId.get(id);
    if (!parent || seen.has(id) || links.length >= MAX_PARENT_DEPTH) break;
    seen.add(id);
    // A camera as a parent places its children by its viewfinder (S7.4).
    const camera = cameraOf(parent);
    const viewfinder = camera && viewfinderOf(camera);
    const all = viewfinder ? viewfinder.keys : keysOf(parent);
    const keys = all
      ? (Object.fromEntries(
          PLACEMENT_KEYS.filter((f) => all[f]).map((f) => [f, all[f]]),
        ) as TransformKeys)
      : undefined;
    links.push({
      clip: parent.id,
      transform: viewfinder?.transform ?? transformOf(parent, [], sequence.width / sequence.height),
      ...(keys && Object.keys(keys).length > 0 ? { keys } : {}),
      start: parent.start,
      last: Math.max(parent.start, parent.start + parent.duration - frame),
    });
    id = parentOf(parent);
  }
  return links.length > 0 ? links : undefined;
}

/** `links` with their times counted from `start` (a clip running on its own clock reads them so). */
const linksFrom = (links: ParentLink[], start: number): ParentLink[] =>
  links.map((l) => ({ ...l, start: l.start - start, last: l.last - start }));

/**
 * The cameras filming each track of a sequence (S7.4), by the track's place: those on the tracks
 * above it, lowest first; undefined where none is. A hidden track's and a disabled clip's film
 * nothing.
 */
export function camerasByTrack(
  sequence: Pick<Sequence, "tracks" | "width" | "height" | "fps">,
  ctx: Pick<LowerContext, "clock" | "window" | "direction"> = PLAYED,
  byId: ReadonlyMap<string, Clip> = clipsById(sequence),
): (readonly CameraLink[] | undefined)[] {
  const out: (readonly CameraLink[] | undefined)[] = [];
  let above: CameraLink[] = [];
  for (let i = sequence.tracks.length - 1; i >= 0; i--) {
    const track = sequence.tracks[i] as Sequence["tracks"][number];
    // Captions are placed in the frame by their style: they stay on screen (decision 0043).
    out[i] = above.length > 0 && track.captions !== true ? above : undefined;
    if (track.kind !== "effect" || track.hidden) continue;
    const own: CameraLink[] = [];
    for (const clip of track.clips as Clip[]) {
      const camera = clip.enabled ? cameraOf(clip) : undefined;
      const span = camera && windowOf(ctx, clip.start, clipEnd(clip));
      if (!camera || !span) continue;
      const parents = parentLinks(sequence, clip, byId);
      own.push({
        clip: clip.id,
        ...viewfinderOf(camera),
        ...(parents ? { parents: linksFrom(parents, clip.start) } : {}),
        clock: clockFrom(ctx, clip.start),
        start: span[0],
        end: span[1],
        frame: [sequence.width, sequence.height],
        ...(camera.motionBlur ? { motionBlur: true as const } : {}),
      });
    }
    if (own.length > 0) above = [...own, ...above];
  }
  return out;
}

/**
 * The nulls (S7.3) covering timeline time `t`, placed: their own keys there, their parents' and
 * the cameras above them. They draw nothing; the viewer shows a handle at each.
 */
export function nullsAt(
  stored: Pick<Sequence, "tracks" | "width" | "height" | "fps">,
  t: number,
): { clip: string; track: string; transform: LayerTransform }[] {
  const sequence = drivenSequence(stored);
  const byId = clipsById(sequence);
  const out: { clip: string; track: string; transform: LayerTransform }[] = [];
  const cameras = camerasByTrack(sequence, PLAYED, byId);
  for (const [i, track] of sequence.tracks.entries()) {
    if (track.kind !== "effect") continue;
    for (const clip of track.clips as Clip[]) {
      if (!componentOf(clip, "null") || t < clip.start || t >= clip.start + clip.duration) continue;
      const own = transformAt(
        transformOf(clip, [], sequence.width / sequence.height),
        keysOf(clip),
        t - clip.start,
      );
      out.push({
        clip: clip.id,
        track: track.id,
        transform: withNest(
          withParents(own, parentLinks(sequence, clip, byId), t),
          undefined,
          t,
          cameras[i],
        ),
      });
    }
  }
  return out;
}

/** Where a sequence being lowered sits in the played one (S7.2): its compound chain and time. */
interface LowerContext {
  /** Links of the enclosing compounds, innermost first (empty for the played sequence). */
  chain: ChainLink[];
  /** This sequence's timeline time at a timeline time of the played sequence. */
  clock: Clock;
  /** The span of the played timeline this sequence shows in: every enclosing compound's. */
  window: readonly [number, number];
  /** Compound ids from the played sequence down (the path), and the sequences entered. */
  path: string;
  seen: ReadonlySet<string>;
  /** The played sequence's frame rate: what effects count frames by. */
  rate: Rate;
  /** Which way this sequence's time runs over the window (S9.6): -1 in a backwards stretch. */
  direction: 1 | -1;
}

const PLAYED: Omit<LowerContext, "rate"> = {
  chain: [],
  clock: { from: 0, at: 0, rate: 1 },
  window: [-Infinity, Infinity],
  path: "",
  seen: new Set(),
  direction: 1,
};

/**
 * The span of the played timeline where a clip of a nested sequence, over [start, end) of that
 * sequence's own timeline, shows, cut to the context's window; null when it does not show.
 */
function windowOf(
  ctx: Pick<LowerContext, "clock" | "window" | "direction">,
  start: number,
  end: number,
): [number, number] | null {
  const { from, at, rate } = ctx.clock;
  const [lo, hi] = ctx.window;
  if (rate === 0) return start <= at && at < end && lo < hi ? [lo, hi] : null;
  if (ctx.clock.map) {
    // A remapped compound (S9.6): the context covers one stretch, which runs one way.
    const turned = ctx.direction < 0;
    const x = whenClock(ctx.clock, lo, hi, turned ? end : start, ctx.direction);
    const y = whenClock(ctx.clock, lo, hi, turned ? start : end, ctx.direction);
    return x < y ? [x, y] : null;
  }
  const a = Math.max(lo, from + Math.round((start - at) / rate));
  const b = Math.min(hi, from + Math.round((end - at) / rate));
  return a < b ? [a, b] : null;
}

/** A clock giving a nested clip's own time (it starts at `start` of its sequence's timeline). */
const clockFrom = (ctx: Pick<LowerContext, "clock">, start: number): Clock =>
  thenLine(ctx.clock, 1, -start);

export function evaluateSequence(
  project: Project,
  sequenceId: string,
  options: EvaluateOptions = {},
): SequenceGraph {
  const sequence = project.sequences.find((s) => s.id === sequenceId);
  if (!sequence) throw new RangeError(`No sequence ${sequenceId}`);
  const skipped: SequenceGraph["skipped"] = [];
  const layers = lowerSequence(project, sequence as Sequence, options, skipped, {
    ...PLAYED,
    seen: new Set([sequence.id]),
    rate: sequence.fps,
  });
  return {
    sequence: sequence.id,
    width: sequence.width,
    height: sequence.height,
    fps: sequence.fps,
    background: { ...sequence.background },
    motionBlur: { ...sequence.motionBlur },
    layers,
    duration: sequenceDuration(sequence as Sequence),
    skipped,
  };
}

/** A nested clip's own clip, as a graph clip on the played timeline (its window, its clock). */
function nested(own: GraphClip, ctx: LowerContext, clip: Clip): GraphClip | null {
  if (ctx.chain.length === 0) return own;
  const span = windowOf(ctx, clip.start, clipEnd(clip));
  if (!span) return null;
  const clock = clockFrom(ctx, clip.start);
  const [a, b] = span;
  const out: GraphClip = {
    ...own,
    start: a,
    duration: b - a,
    chain: ctx.chain,
    clock,
    base: own.in,
  };
  // A text, an adjustment layer: no source. A freeze frame, or a compound frozen: one source time.
  if (own.text || own.shape || own.adjustment) return { ...out, in: 0, out: b - a };
  const sourceAt = (t: number) => sourceTimeOf(out, t);
  if (own.freeze || ctx.clock.rate === 0) {
    const s = own.freeze ? own.in : sourceAt(a);
    const still: GraphClip = { ...out, in: s, out: s + (b - a), freeze: true };
    delete still.timing;
    delete still.retime;
    return still;
  }
  const first = sourceAt(a);
  const last = Math.max(first + 1, Math.min(own.out, sourceAt(b)));
  return { ...out, in: first, out: last };
}

/** The stretches a clip is lowered in: a remapped one's own, else its whole length. */
function stretchesOf(clip: Clip, length: number): { remap?: RemapComponent; pieces: RemapPiece[] } {
  const remap = remapOf(clip);
  return remap
    ? { remap, pieces: remapPieces(remapKeys(remap), clip.duration, length) }
    : { pieces: [{ from: 0, to: clip.duration, direction: 1 }] };
}

/**
 * A clip of media (or a sticker) whose source time is remapped, its own or a compound's around it
 * (S9.6, decision 0056): a graph clip for every stretch that runs one way. A stretch that plays
 * the file against the way it is read is read in reversed source time (a reversed clip's in real
 * time), led by what shows the same frames (`turnedLead`).
 */
function stretches(own: GraphClip, ctx: LowerContext, clip: Clip, project: Project): GraphClip[] {
  const media = project.media.find((m) => m.id === clip.media);
  const length = media?.duration ?? Infinity;
  const { remap, pieces } = stretchesOf(clip, length);
  const clock = clockFrom(ctx, clip.start);
  const source = remap
    ? thenStep(clock, remapStep(remap, length))
    : own.timing
      ? thenStep(clock, { timing: own.timing, at: clip.in, rate: 1 })
      : thenLine(clock, 1, clip.in);
  const frame = media?.video ? flicksPerFrame(media.video.fps) : 0;
  const out: GraphClip[] = [];
  for (const { from, to, direction } of pieces) {
    const span = windowOf(ctx, clip.start + from, clip.start + to);
    if (!span) continue;
    const [a, b] = span;
    const one: GraphClip = {
      ...own,
      start: a,
      duration: b - a,
      clock,
      // Its effects that hold frames count them from the clip's start, not the stretch's.
      ...(ctx.chain.length > 0 ? { chain: ctx.chain } : { origin: clip.start }),
    };
    delete one.timing;
    if (direction === 0 || ctx.clock.rate === 0 || own.freeze) {
      const s = own.freeze ? own.in : clockAt(source, a);
      delete one.retime;
      out.push({ ...one, in: s, out: s + (b - a), freeze: true });
      continue;
    }
    if (direction * ctx.direction > 0 || !media) {
      const first = clockAt(source, a);
      const last = clockAt(source, b - 1);
      out.push({ ...one, source, in: first, out: Math.max(first, last) + 1 });
      continue;
    }
    const turned = thenLine(source, -1, length - turnedLead(own.retime?.interpolation, frame));
    const first = clockAt(turned, a);
    if (own.reverse === undefined) one.reverse = length;
    else delete one.reverse;
    out.push({
      ...one,
      source: turned,
      in: first,
      // Past the last moment by the slack of reading backwards, so its frame is read.
      out: clockAt(turned, b - 1) + 1 + (own.reverse === undefined ? 3 * REVERSE_SLACK : 0),
    });
  }
  return out;
}

/** A sequence's drawing layers, bottom first (see `evaluateSequence`). */
function lowerSequence(
  project: Project,
  stored: Sequence,
  options: EvaluateOptions,
  skipped: SequenceGraph["skipped"],
  ctx: LowerContext,
): GraphLayer[] {
  // Expressions and links (S7.6) become data on the key lists: nothing below knows of them.
  const sequence = drivenSequence(stored);
  const available = options.available ?? (() => true);
  const layers: GraphLayer[] = [];
  const aspect = sequence.width / sequence.height;
  // Parents and matte sources (S7.3, S7.5) are clips of this sequence (decision 0042).
  const byId = clipsById(sequence);
  const sources = new Set<string>();
  for (const track of sequence.tracks)
    for (const clip of track.clips) {
      const source = componentOf<{ source?: string }>(clip as Clip, "matte")?.source;
      if (source !== undefined) sources.add(source);
    }
  const inside = ctx.chain.length > 0;
  // Inside a compound a matte names its source under the compound's path (`GraphClip.ref`).
  const qualified = (id: string) => (inside ? `${ctx.path}/${id}` : id);
  const refsOf = (clip: Clip) => {
    const parents = parentLinks(sequence, clip, byId);
    const matte = matteOf(clip, byId);
    // An inlined clip's links count from its own start: it runs on its own clock (`parentTimeOf`).
    const links = parents && inside ? linksFrom(parents, clip.start) : parents;
    let graphMatte = matte;
    if (matte && inside) {
      // The source's span, on the played timeline (empty where the compound does not show it).
      const span = windowOf(ctx, matte.start, matte.end) ?? [0, 0];
      graphMatte = { ...matte, source: qualified(matte.source), start: span[0], end: span[1] };
    }
    return {
      ...(links ? { parents: links } : {}),
      ...(graphMatte ? { matte: graphMatte } : {}),
      ...(sources.has(clip.id) ? { matteSource: true as const } : {}),
      ...(sources.has(clip.id) && inside ? { ref: qualified(clip.id) } : {}),
    };
  };
  const filmed = camerasByTrack(sequence, ctx, byId);
  for (const [index, track] of sequence.tracks.entries()) {
    if (track.kind === "audio" || track.hidden) continue;
    const clips: GraphClip[] = [];
    // The cameras above this track (S7.4), and those above every enclosing compound.
    const cameras = filmed[index];
    const seen = camerasOver({ cameras, chain: ctx.chain });
    // Layers of the compound clips on this track, by compound (S7.2).
    const inlined: GraphLayer[][] = [];
    const push = (own: GraphClip, clip: Clip) => {
      if (!own.text && !own.adjustment && (ctx.clock.map || remapOf(clip))) {
        clips.push(...stretches(own, ctx, clip, project));
        return;
      }
      const placed = nested(own, ctx, clip);
      if (placed) clips.push(placed);
    };
    for (const clip of track.clips) {
      if (!clip.enabled) continue;
      if (track.kind === "text") {
        const text = textOf(clip, project);
        if (!text) continue;
        const keys = keysOf(clip);
        push(
          {
            clip: clip.id,
            media: "",
            in: 0,
            out: clip.duration,
            start: clip.start,
            duration: clip.duration,
            text,
            transform: transformOf(clip, effectsOf(clip, project, ctx.rate), aspect),
            ...(keys ? { keys } : {}),
            ...refsOf(clip),
            ...(cameras ? { cameras } : {}),
          },
          clip,
        );
        continue;
      }
      // A null draws nothing (S7.3): it only places the clips parented to it. A camera (S7.4) is
      // in the matrices of what it films.
      if (track.kind === "effect" && (componentOf(clip, "null") || cameraOf(clip))) continue;
      if (track.kind === "effect") {
        const keys = keysOf(clip);
        push(
          {
            clip: clip.id,
            media: "",
            in: 0,
            out: clip.duration,
            start: clip.start,
            duration: clip.duration,
            adjustment: true,
            transform: transformOf(clip, effectsOf(clip, project, ctx.rate), aspect),
            ...(keys ? { keys } : {}),
          },
          clip,
        );
        continue;
      }
      const shape = componentOf<ShapeComponent>(clip, "shape");
      if (shape && isShape(clip)) {
        const keys = keysOf(clip);
        const refs = refsOf(clip);
        const graphShape: GraphShape = {
          root: shape.root,
          nodes: shape.nodes,
          ...(shape.keys && Object.keys(shape.keys).length > 0 ? { keys: shape.keys } : {}),
        };
        push(
          {
            clip: clip.id,
            media: "",
            in: 0,
            out: clip.duration,
            start: clip.start,
            duration: clip.duration,
            shape: graphShape,
            transform: transformOf(clip, effectsOf(clip, project, ctx.rate), aspect),
            ...(keys ? { keys } : {}),
            ...refs,
            ...(cameras ? { cameras } : {}),
            ...(blurs(clip, keys, refs.parents, seen) ? { motionBlur: true as const } : {}),
          },
          clip,
        );
        continue;
      }
      const sticker = clip.sticker ? effectItemKey(clip.sticker) : undefined;
      const generator = generatorOf(clip, project, ctx.rate);
      if (clip.media === undefined && sticker === undefined && !generator) {
        const refs = { ...refsOf(clip), ...(cameras ? { cameras } : {}) };
        inlined.push(...compoundLayers(project, sequence, clip, options, skipped, ctx, refs));
        continue;
      }
      if (clip.media !== undefined && !available(clip.media)) {
        skipped.push({ clip: clip.id, reason: "unavailable" });
        continue;
      }
      const keys = keysOf(clip);
      const timing = clipTiming(clip);
      const timed =
        clip.speed > 0 && !timing.map && (timing.curve || timing.span !== clip.duration);
      const refs = refsOf(clip);
      const reverse = reversedFrom(project, clip);
      const image = isImage(project.media.find((m) => m.id === clip.media));
      const retime =
        clip.media !== undefined && !image && clip.speed > 0 ? retimeOf(clip) : undefined;
      push(
        {
          clip: clip.id,
          media: clip.media ?? "",
          ...(sticker ? { sticker } : {}),
          ...(image ? { image: true as const } : {}),
          ...(generator ? { generator } : {}),
          in: clip.in,
          out: clip.in + (clip.speed === 0 ? clip.duration : sourceSpan(clip)),
          start: clip.start,
          duration: clip.duration,
          ...(timed ? { timing } : {}),
          ...(reverse !== undefined ? { reverse } : {}),
          ...(retime ? { retime } : {}),
          transform: transformOf(clip, effectsOf(clip, project, ctx.rate), aspect),
          ...(clip.speed === 0 ? { freeze: true as const } : {}),
          ...(keys ? { keys } : {}),
          ...refs,
          ...(cameras ? { cameras } : {}),
          ...(blurs(clip, keys, refs.parents, seen) ? { motionBlur: true as const } : {}),
        },
        clip,
      );
    }
    // Transitions inside a compound are kept where it plays at speed 1 (their times shift); in a
    // remapped one (S9.6) the clips meet with a cut.
    const transitions =
      track.kind === "video" && (ctx.chain.length === 0 || (ctx.clock.rate === 1 && !ctx.clock.map))
        ? shiftTransitions(transitionsOf(project, sequence, track, clips), ctx)
        : [];
    const kind = track.kind === "effect" ? "adjustment" : track.kind === "text" ? "text" : "video";
    if (inlined.length === 0) {
      layers.push({
        track: track.id,
        kind,
        muted: track.muted,
        clips,
        ...(transitions.length > 0 ? { transitions } : {}),
      });
      continue;
    }
    // A track holding compounds is as many layers as its deepest compound needs (its sublayers):
    // nested layer k of each compound on sublayer k, the track's own clips on the bottom one.
    const count = Math.max(1, ...inlined.map((l) => l.length));
    for (let k = 0; k < count; k++) {
      const own = k === 0 ? clips : [];
      const merged = [...own, ...inlined.flatMap((l) => l[k]?.clips ?? [])].sort(
        (a, b) => a.start - b.start,
      );
      const moved = [
        ...(k === 0 ? transitions : []),
        ...inlined.flatMap((l) => l[k]?.transitions ?? []),
      ].sort((a, b) => a.start - b.start);
      layers.push({
        track: track.id,
        kind: "video",
        muted: track.muted,
        clips: merged,
        ...(moved.length > 0 ? { transitions: moved } : {}),
        sublayer: k,
      });
    }
  }
  return layers;
}

/** A track's transitions moved onto the played timeline (a nested one at speed 1, inside it). */
function shiftTransitions(list: GraphTransition[], ctx: LowerContext): GraphTransition[] {
  if (ctx.chain.length === 0) return list;
  const shift = ctx.clock.from - ctx.clock.at;
  const [lo, hi] = ctx.window;
  return list
    .map((w) => ({
      ...w,
      start: w.start + shift,
      at: w.at + shift,
      end: w.end + shift,
      pieces: w.pieces.map((p) => ({
        ...p,
        start: p.start + shift,
        origin: (p.origin ?? p.start) + shift,
        chain: ctx.chain,
      })),
    }))
    .filter((w) => w.start >= lo && w.end <= hi);
}

/**
 * A compound clip's nested layers on the played timeline (S7.2), once for every stretch of its
 * time that runs one way (S9.6: one, unless it is remapped); none when it draws nothing: nested
 * too deep, part of a cycle, or a missing sequence.
 */
function compoundLayers(
  project: Project,
  sequence: Sequence,
  clip: Clip,
  options: EvaluateOptions,
  skipped: SequenceGraph["skipped"],
  ctx: LowerContext,
  /** The compound clip's own parents, matte and cameras, as `lowerSequence` resolves them. */
  refs: Pick<GraphClip, "parents" | "matte" | "cameras">,
): GraphLayer[][] {
  const inner = project.sequences.find((s) => s.id === clip.sequence);
  if (!inner || ctx.seen.has(inner.id) || ctx.chain.length >= MAX_NESTING) {
    skipped.push({ clip: clip.id, reason: "compound" });
    return [];
  }
  const span = windowOf(ctx, clip.start, clipEnd(clip));
  if (!span) return [];
  const keys = keysOf(clip);
  const own = clockFrom(ctx, clip.start);
  // The nested sequence's time: the compound's `in` plus its own time at its constant speed (a
  // freeze shows `in` throughout), or what its remap says (S9.6; past its end it is empty).
  const speed = clip.speed;
  const { remap, pieces } = stretchesOf(clip, Infinity);
  const clock: Clock = remap
    ? thenStep(own, remapStep(remap))
    : speed === 0 || own.rate === 0
      ? { from: 0, at: speed === 0 ? clip.in : clip.in + Math.round(speed * own.at), rate: 0 }
      : thenLine(own, speed, clip.in);
  const link: ChainLink = {
    id: `${ctx.path}/${clip.id}`,
    transform: transformOf(
      clip,
      effectsOf(clip, project, ctx.rate),
      sequence.width / sequence.height,
    ),
    ...(keys ? { keys } : {}),
    // Its parents count from its own start (its clock), as an inlined clip's do.
    ...(refs.parents
      ? {
          parents: ctx.chain.length > 0 ? refs.parents : linksFrom(refs.parents, clip.start),
        }
      : {}),
    ...(refs.matte ? { matte: refs.matte } : {}),
    ...(refs.cameras ? { cameras: refs.cameras } : {}),
    clock: own,
    frame: [sequence.width, sequence.height],
    nested: [inner.width, inner.height],
    start: span[0],
    end: span[1],
  };
  const chain = [link, ...ctx.chain];
  const entered = new Set([...ctx.seen, inner.id]);
  return pieces.flatMap(({ from, to, direction }) => {
    const window = remap ? windowOf(ctx, clip.start + from, clip.start + to) : span;
    if (!window) return [];
    const held = remap && (direction === 0 || own.rate === 0);
    return [
      lowerSequence(project, inner as Sequence, options, skipped, {
        chain,
        clock: held ? { from: 0, at: clockAt(clock, window[0]), rate: 0 } : clock,
        window,
        path: link.id,
        seen: entered,
        rate: ctx.rate,
        direction: direction < 0 ? (ctx.direction > 0 ? -1 : 1) : ctx.direction,
      }),
    ];
  });
}

export interface FrameLayer {
  /** Index into `graph.layers`: 0 is the bottom. */
  layer: number;
  track: string;
  clip: string;
  media: string;
  /** The clip (or the transition's other piece) is drawn with motion blur (S5.6). */
  motionBlur?: true;
  /** A sticker clip's item (`media` is ""): it shows the sticker at `sourceTime`. */
  sticker?: string;
  /** A generator clip's item, its parameters at this time (`media` is ""). */
  generator?: EffectUse;
  /** A text clip's text at this time (`media` is ""). */
  text?: FrameText;
  /** A shape clip's tree at this time, keys applied (`media` is ""). */
  shape?: ShapeTree;
  /** Source time shown; reversed source time when `reverse` is set (`GraphClip.reverse`). */
  sourceTime: number;
  reverse?: number;
  /** Frame interpolation and footage blur (`GraphClip.retime`). */
  retime?: Retime;
  /** With footage blur: the source times half a frame before and after, which its length takes. */
  sourceAround?: [number, number];
  transform: LayerTransform;
  /** Time since the clip started, in flicks: what its effects animate with. */
  clipTime: number;
  /**
   * The clip's track matte (S7.5): its source clip, read at this time; `empty` when the source
   * does not cover the time (the clip is hidden there, shown when inverted).
   */
  matte?: { source: string; channel: "alpha" | "luma"; invert: boolean; empty: boolean };
  /** Another clip's matte source: drawn into that matte, never composited itself. */
  matteSource?: true;
  /** What a matte names this layer by, when not `clip` (an inlined clip: `GraphClip.ref`). */
  ref?: string;
  /**
   * In a transition's window (S3.3): the transition, its frame and eased progress, and the other
   * clip it reads (the incoming one before the cut, the outgoing one after it).
   */
  transition?: {
    item: string;
    params: Record<string, EffectParamValue>;
    progress: number;
    frame: number;
    from: string;
    to: string;
    other: { clip: string; media: string; sourceTime: number; transform: LayerTransform };
  };
}

export interface FrameGraph {
  t: number;
  width: number;
  height: number;
  /** Bottom first; layers with nothing at `t` are left out. */
  layers: FrameLayer[];
  /** Media read for this frame, without repeats, in layer order. */
  sources: string[];
  /** Stable over everything that decides the picture (not `t` itself, not clip ids). */
  hash: string;
}

/** Source time a graph clip shows at timeline time `t`. */
export function sourceTimeOf(clip: GraphClip, t: number): number {
  if (clip.freeze) return clip.in;
  if (clip.source) return clockAt(clip.source, t);
  if (clip.clock) {
    const own = clockAt(clip.clock, t);
    const base = clip.base ?? clip.in;
    return base + (clip.timing ? Math.round(sourceOffset(clip.timing, own)) : own);
  }
  if (clip.timing) return clip.in + Math.round(sourceOffset(clip.timing, t - clip.start));
  return clip.in + (t - clip.start);
}

/** A graph clip's own time (what its keys, effects and text read) at timeline time `t`. */
export const clipTimeOf = (clip: GraphClip, t: number) =>
  clip.clock ? clockAt(clip.clock, t) : t - clip.start;

/**
 * The time a clip's parent links count in at timeline time `t` (S7.3 in S7.2): the timeline's for
 * a clip of the played sequence; for one inlined from a compound, whose links count from its own
 * start, its own time (its clock's, or a transition piece's from its origin).
 */
export function parentTimeOf(
  clip: Pick<GraphClip, "chain" | "clock" | "origin" | "start">,
  t: number,
): number {
  if (!clip.chain) return t;
  return clip.clock ? clockAt(clip.clock, t) : t - (clip.origin ?? clip.start);
}

/** A graph clip's transform at timeline time `t`: its keys evaluated, its chain multiplied in. */
export function clipTransformAt(clip: GraphClip, t: number): LayerTransform {
  const own = withParents(
    transformAt(clip.transform, clip.keys, clipTimeOf(clip, t)),
    clip.parents,
    parentTimeOf(clip, t),
  );
  return withNest(own, clip.chain, t, clip.cameras);
}

/**
 * True when a camera with motion blur on moves the layer at timeline time `t` (S7.4): it is
 * drawn averaged over the camera's movement, whatever its own switch.
 */
export const cameraBlursAt = (layer: Pick<GraphClip, "cameras" | "chain">, t: number): boolean =>
  camerasOver(layer).some((c) => c.motionBlur === true && cameraMoves(c) && filmsAt(c, t));

/** The clip on a layer at time `t`: start <= t < end. */
function clipAtTime(clips: readonly GraphClip[], t: number): GraphClip | undefined {
  let lo = 0;
  let hi = clips.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const clip = clips[mid] as GraphClip;
    if (t < clip.start) hi = mid - 1;
    else if (t >= clip.start + clip.duration) lo = mid + 1;
    else return clip;
  }
  return undefined;
}

export function frameAt(
  graph: SequenceGraph,
  t: number,
  captionStyle?: CaptionStyleResolver,
): FrameGraph {
  const layers: FrameLayer[] = [];
  const half = Math.round(flicksPerFrame(graph.fps) / 2);
  graph.layers.forEach((layer, index) => {
    const clip = clipAtTime(layer.clips, t);
    if (!clip) return;
    const window = layer.transitions?.find((w) => w.start <= t && t < w.end);
    const other = window && clipAtTime(window.pieces, t);
    let transition: FrameLayer["transition"];
    if (window && other) {
      const clock = transitionClock(window, window.use, t);
      transition = {
        item: effectItemKey(window.use),
        params: window.use.params,
        progress: clock.progress,
        frame: clock.frame,
        from: window.from,
        to: window.to,
        other: {
          clip: other.clip,
          media: other.media,
          sourceTime: sourceTimeOf(other, t),
          transform: withNest(
            withParents(
              transformAt(other.transform, other.keys, t - (other.origin ?? other.start)),
              other.parents,
              parentTimeOf(other, t),
            ),
            other.chain,
            t,
            other.cameras,
          ),
        },
      };
    }
    layers.push({
      layer: index,
      track: layer.track,
      clip: clip.clip,
      media: clip.media,
      ...(clip.motionBlur ||
      other?.motionBlur ||
      cameraBlursAt(clip, t) ||
      (other && cameraBlursAt(other, t))
        ? { motionBlur: true as const }
        : {}),
      ...(clip.sticker ? { sticker: clip.sticker } : {}),
      ...(clip.generator ? { generator: effectUseAt(clip.generator, clipTimeOf(clip, t)) } : {}),
      ...(clip.text
        ? {
            text: frameTextAt(
              clip.text,
              clipTimeOf(clip, t),
              graph.width,
              graph.height,
              captionStyle,
            ),
          }
        : {}),
      ...(clip.shape ? { shape: shapeAt(clip.shape, clipTimeOf(clip, t)) } : {}),
      // A text or a shape has no source: its look at a time is in `text` or `shape` (and the
      // transform, effects).
      sourceTime: clip.text || clip.shape ? 0 : sourceTimeOf(clip, t),
      ...(clip.reverse !== undefined ? { reverse: clip.reverse } : {}),
      ...(clip.retime ? { retime: clip.retime } : {}),
      ...(clip.retime && clip.retime.shutter > 0
        ? {
            sourceAround: [sourceTimeOf(clip, t - half), sourceTimeOf(clip, t + half)] as [
              number,
              number,
            ],
          }
        : {}),
      transform: clipTransformAt(clip, t),
      clipTime: clipTimeOf(clip, t),
      ...(transition ? { transition } : {}),
      ...(clip.matte
        ? {
            matte: {
              source: clip.matte.source,
              channel: clip.matte.channel,
              invert: clip.matte.invert,
              empty: t < clip.matte.start || t >= clip.matte.end,
            },
          }
        : {}),
      ...(clip.matteSource ? { matteSource: true as const } : {}),
      ...(clip.ref ? { ref: clip.ref } : {}),
    });
  });
  const sources = [
    ...new Set(
      layers.flatMap((l) => [l.media, l.transition?.other.media ?? ""]).filter((m) => m !== ""),
    ),
  ];
  const hash = stableHash([
    graph.width,
    graph.height,
    graph.background,
    // Effects animate with the clip's time, so a clip with effects looks different at each time.
    layers.map((l) => [
      l.layer,
      l.media,
      l.sticker ?? null,
      l.generator ?? null,
      l.text ?? null,
      ...(l.shape ? [l.shape] : []),
      l.sourceTime,
      l.reverse ?? null,
      l.retime ?? null,
      l.sourceAround ?? null,
      l.transform,
      l.transform.effects.length > 0 ? l.clipTime : null,
      // A matte reads its source's layer (S7.5); a source is not drawn itself.
      l.matte
        ? [
            l.matte.channel,
            l.matte.invert,
            l.matte.empty,
            layers.find((s) => (s.ref ?? s.clip) === l.matte?.source)?.layer ?? null,
          ]
        : null,
      l.matteSource ?? null,
      // Motion blur samples the keys around the time, under the sequence's shutter.
      l.motionBlur ? [l.clipTime, graph.motionBlur] : null,
      l.transition
        ? [
            l.transition.item,
            l.transition.params,
            l.transition.frame,
            l.transition.progress,
            l.transition.other.media,
            l.transition.other.sourceTime,
            l.transition.other.transform,
          ]
        : null,
    ]),
  ]);
  return { t, width: graph.width, height: graph.height, layers, sources, hash };
}

/** `t` with its outer placement at timeline time `at`: compounds and cameras. */
function withNest(
  t: LayerTransform,
  chain: ChainLink[] | undefined,
  at: number,
  cameras: readonly CameraLink[] | undefined,
): LayerTransform {
  const nest = nestAt(chain, at, cameras);
  return nest ? { ...t, nest } : t;
}

/** A content hash of the whole graph: changes exactly when what the sequence plays changes. */
export function graphHash(graph: SequenceGraph): string {
  return stableHash([
    graph.width,
    graph.height,
    graph.fps,
    graph.duration,
    graph.background,
    graph.motionBlur,
    graph.layers.map((l) => [
      l.kind,
      l.muted,
      l.clips.map((c) => [
        c.media,
        c.sticker ?? null,
        c.generator ?? null,
        c.text ?? null,
        ...(c.shape ? [c.shape] : []),
        c.in,
        c.out,
        c.start,
        c.freeze ?? false,
        c.reverse ?? null,
        c.retime ?? null,
        c.adjustment ?? false,
        c.timing ?? null,
        c.transform,
        c.keys ?? null,
        c.parents ?? null,
        c.motionBlur ?? false,
        // S7.5: a track matte, and which clips are matte sources (and so are not drawn).
        c.matte ?? null,
        c.matteSource ? (c.ref ?? c.clip) : null,
        // Inlined from compounds (S7.2): their placements and clocks.
        c.chain ?? null,
        c.clock ?? null,
        c.base ?? null,
        // A remap (S9.6): the whole map, keys included.
        c.source ?? null,
        // The cameras filming it (S7.4).
        c.cameras ?? null,
      ]),
      (l.transitions ?? []).map((w) => [
        w.start,
        w.at,
        w.end,
        w.use,
        w.pieces.map((p) => [
          p.media,
          p.in,
          p.out,
          p.start,
          p.freeze ?? false,
          p.reverse ?? null,
          p.retime ?? null,
          p.origin ?? null,
          p.motionBlur ?? false,
          p.chain ?? null,
          p.parents ?? null,
          p.cameras ?? null,
        ]),
      ]),
    ]),
  ]);
}

/**
 * 64-bit FNV-1a (as two 32-bit halves) of a value's canonical JSON, as 16 hex characters. Object
 * keys are sorted, so the hash does not depend on the order fields were written in.
 */
export function stableHash(value: unknown): string {
  const text = canonical(value);
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x01000193) ^ (h1 >>> 15);
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
  return hex(h1) + hex(h2);
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

/** Start times of every cut on drawing layers: where "jump to cut" stops. Sorted, unique. */
export function cutPoints(graph: SequenceGraph): number[] {
  const times = new Set<number>([0]);
  for (const layer of graph.layers)
    for (const [i, clip] of layer.clips.entries()) {
      // The stretches of one remapped clip (S9.6) meet without a cut.
      const on = (other: GraphClip | undefined) => other?.source !== undefined || other?.freeze;
      const before = layer.clips[i - 1];
      const after = layer.clips[i + 1];
      const end = clip.start + clip.duration;
      const joins = (a: GraphClip | undefined, b: GraphClip | undefined) =>
        a !== undefined && b !== undefined && a.clip === b.clip && on(a) && on(b);
      if (!(joins(before, clip) && before && before.start + before.duration === clip.start))
        times.add(clip.start);
      if (!(joins(clip, after) && after?.start === end)) times.add(end);
      // A cut between cameras is a cut in the picture (those of this sequence, not a compound's).
      if (!clip.chain)
        for (const camera of clip.cameras ?? []) {
          times.add(camera.start);
          times.add(camera.end);
        }
    }
  return [...times].sort((a, b) => a - b);
}

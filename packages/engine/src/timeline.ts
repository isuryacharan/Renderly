// The spike's edit list and the decoder scheduling decisions on it. Pure: no workers, no GPU.
//
// A cut shows source time [in, out) of one file at timeline time [start, start + out - in), on a
// layer (0 is the bottom) with a static transform. Consecutive cuts on a layer that continue the
// same footage (same file and transform, next in = previous out, no gap) are merged into one
// run, so the decoder plays straight through split points instead of seeking. Each run needs
// its own decoder stream. A freeze frame is a run of its own that shows one source frame (`in`)
// for its whole length. A cut at another speed (S2.5) carries its timing (core timemap.ts): it
// covers `timing.duration` of the timeline, and source and timeline times map through it.
//
// Transitions (S3.3): what a transition reads beyond what its layer shows (the incoming clip
// before the cut, the outgoing clip after it) are cuts on a layer of their own, above every real
// layer, each carrying its transition (`pair`). They decode like any layer but are never drawn on
// their own: `frameDraws` pairs each with its layer's draw into one transition draw.

import {
  IDENTITY_TRANSFORM,
  cameraMoves,
  camerasOver,
  clockAt,
  whenClock,
  filmsAt,
  groupDraws,
  isGroup,
  nestAt,
  type CameraLink,
  type ChainLink,
  type Clock,
  type DrawGroup,
  clipOffset,
  motionOffsets,
  motionPlacements,
  previewSamples,
  type Placement,
  effectUseAt,
  flicksPerFrame,
  hasEffectKeys,
  sourceOffset,
  transformAt,
  withParents,
  parentTimeOf,
  type ClipTiming,
  type EffectUse,
  type GraphMatte,
  type GraphShape,
  type GraphText,
  type LayerTransform,
  type ParentLink,
  type Retime,
  type TextAnimationSlot,
  type TextAnimationUseValue,
  type TransformKeys,
  type TransitionUse,
} from "@renderly/core";
import type { Flicks } from "@renderly/media";
import { heldTime, holdOf, type Hold } from "./fps-lag";
import { isMediaImageKey, type ImageUse } from "./image-frames";

/**
 * How a layer is drawn: core's `LayerTransform`. `x` and `y` place the anchor as a fraction of the
 * frame from its centre (right and down); `scaleX`/`scaleY` 1 fit the layer to the frame;
 * `rotation` is degrees clockwise about the anchor; `anchorX`/`anchorY` are a fraction of the
 * layer from its centre; `flipX`/`flipY` mirror it; `opacity` is 0 to 1; `fit` is how the picture
 * fills the frame; the crop edges are fractions of the fitted picture; `blend` is the blend mode.
 */
export type Transform = LayerTransform;

export const IDENTITY: Transform = IDENTITY_TRANSFORM;

/** A transform given in part; `scale` sets both axes. Everything left out is the identity. */
export type TransformInput = Partial<Transform> & { scale?: number };

export function toTransform(input: TransformInput | undefined): Transform {
  if (!input) return IDENTITY;
  const { scale, ...rest } = input;
  return {
    ...IDENTITY,
    ...(scale === undefined ? {} : { scaleX: scale, scaleY: scale }),
    ...rest,
  };
}

export interface Cut {
  /** Index into the list of source files. */
  source: number;
  in: Flicks;
  out: Flicks;
  start: Flicks;
  /** 0 is the bottom layer. Default 0. */
  layer?: number;
  transform?: TransformInput;
  /** Layer 0's cuts give the sound (until the audio engine mixes layers); muted ones do not. */
  muted?: boolean;
  /** Keyframes of the transform, in time from this cut's start (a cut is one whole clip). */
  keys?: TransformKeys;
  /** A freeze frame: shows source time `in` for `out - in`. */
  freeze?: boolean;
  /** At a speed other than 1: `out - in` is `timing.span`, shown in `timing.duration`. */
  timing?: ClipTiming;
  /**
   * An adjustment layer's clip (S2.6): no source (`source` is ignored, `out - in` is its length);
   * it grades everything below its layer with its transform's grade, mixed by its opacity.
   */
  adjustment?: boolean;
  /**
   * A sticker clip (S3.10): no source to decode (`source` is ignored); the sticker item's key
   * (pack/item@version), shown at source time [in, out) as a clip shows its footage.
   */
  sticker?: string;
  /**
   * A generator clip (S12.1): no source to decode (`source` is ignored); the item that makes its
   * picture, its parameters' keys in clip time, at source time [in, out).
   */
  generator?: EffectUse;
  /**
   * A text clip (S4.3): no source to decode (`source` is ignored, `out - in` is its length); its
   * text as the graph keeps it, drawn at each time from its own clip time.
   */
  text?: GraphText;
  /** A shape clip (S10.3): no source to decode, drawn at each time from its own clip time. */
  shape?: GraphShape;
  /** Timeline time of the clip's own start, when the cut is a piece of it played elsewhere. */
  origin?: Flicks;
  /** A transition's piece: the layer it pairs with and the transition (see the top). */
  pair?: CutPair;
  /** Motion blur (S5.6, decision 0039): the clip is drawn averaged over sub-frame placements. */
  motionBlur?: MotionBlurUse;
  /** The clip's parent chain (S7.3, decision 0042), nearest first: placed through it at each time. */
  parents?: ParentLink[];
  /** The cameras filming its track (S7.4, decision 0043), lowest first: placed through them too. */
  cameras?: readonly CameraLink[];
  /** The clip's id (S7.5): how a track matte finds its source's draw. */
  clip?: string;
  /** The clip's track matte (S7.5, decision 0042): its source clip and that clip's span. */
  matte?: GraphMatte;
  /** Another clip's matte source: drawn into that matte (`frameDraws`), never composited. */
  matteSource?: true;
  /** The media item the source is (a proxy of): what its person masks are named by (S11.1). */
  media?: string;
  /** Played backwards (S9.5): `in`, `out` and every source time are `reverse` - file time. */
  reverse?: Flicks;
  /** Preview only: a quick copy of the footage to read while the picture moves (`quickRun`). */
  quick?: QuickSource;
  /** Pictures made between source frames, and the footage blur (S9.5, retime-layer.ts). */
  retime?: RetimeUse;
  /**
   * Inlined from compound clips (S7.2, core compound.ts): the chain of outer placements, innermost
   * first. With `clock` the clip's own time is the clock's, its source time `base` plus its own
   * map (`timing`, in its own time) of that, and it covers `length` of the timeline from `start`
   * (`in` and `out` are then the source it reads in that span).
   */
  chain?: ChainLink[];
  clock?: Clock;
  base?: Flicks;
  length?: Flicks;
  /**
   * A stretch of a remapped clip (S9.6, decision 0056): its source time at a timeline time, which
   * never runs backwards over the cut. It stands for `timing` and `base`; `clock` and `length` are
   * given too, with or without a chain.
   */
  sourceClock?: Clock;
}

/**
 * A clip's motion blur: the sequence's frame length in flicks, its shutter angle in degrees and
 * the samples an export takes (core `motionOffsets`).
 */
export interface MotionBlurUse {
  frame: Flicks;
  shutter: number;
  samples: number;
  /**
   * The clip's own switch is off (or it is a text): only the cameras with motion blur on blur it,
   * by their own movement (S7.4, decision 0043).
   */
  cameraOnly?: true;
}

/**
 * A copy of reversed footage with every frame a key frame (S9.5, decision 0052): its index in the
 * source list, and what its times are counted back from.
 */
export interface QuickSource {
  source: number;
  reverse: Flicks;
}

/** A clip's frame interpolation and footage blur, with the sequence's frame length in flicks. */
export interface RetimeUse extends Retime {
  frame: Flicks;
}

/** A transition, as the pieces it reads carry it. */
export interface CutPair {
  /** The layer the transition draws on (its track's). */
  layer: number;
  start: Flicks;
  /** The cut: before it the layer shows the outgoing clip, after it the incoming one. */
  at: Flicks;
  end: Flicks;
  use: TransitionUse;
}

/** A transition in a timeline: its layer, the layer its pieces play on, and the transition. */
export interface TimelineTransition extends CutPair {
  pieces: number;
}

export interface Run {
  source: number;
  in: Flicks;
  out: Flicks;
  start: Flicks;
  end: Flicks;
  layer: number;
  transform: Transform;
  /** Animated transform fields, in time from `start` (see `runTransformAt`). */
  keys?: TransformKeys;
  /** A freeze frame: shows source time `in` throughout. */
  freeze?: true;
  /** At a speed other than 1 (see `Cut`). */
  timing?: ClipTiming;
  /** See `Cut`. */
  origin?: Flicks;
  /** See `Cut`. */
  sticker?: string;
  /** See `Cut`. */
  generator?: EffectUse;
  /** See `Cut`. */
  text?: GraphText;
  /** See `Cut`. */
  shape?: GraphShape;
  pair?: CutPair;
  /** FPS lag (fps-lag.ts): the picture holds frames; only on a run of one clip with effects. */
  hold?: Hold;
  /** See `Cut`. */
  motionBlur?: MotionBlurUse;
  /** See `Cut`. */
  parents?: ParentLink[];
  /** See `Cut`. */
  cameras?: readonly CameraLink[];
  /** See `Cut`. */
  clip?: string;
  /** See `Cut`. */
  matte?: GraphMatte;
  /** See `Cut`. */
  matteSource?: true;
  /** See `Cut`. */
  media?: string;
  /** See `Cut`. */
  reverse?: Flicks;
  /** See `Cut`. */
  quick?: QuickSource;
  /** See `Cut`. */
  retime?: RetimeUse;
  /** See `Cut`. */
  chain?: ChainLink[];
  clock?: Clock;
  base?: Flicks;
  /** See `Cut`. */
  sourceClock?: Clock;
}

/** True when a transform's own masks are keyed (S7.5: several masks keep their keys). */
const masksMove = (transform: Transform) =>
  transform.masks?.some((use) => use.keys !== undefined) ?? false;

/** Clip time at timeline time `t` within `run`. */
const clipTimeOf = (run: Run, t: Flicks) =>
  run.clock ? clockAt(run.clock, t) : t - (run.origin ?? run.start);

/** True when a run's parents move (their keys), so its placement changes with time. */
const parentsMove = (run: Run) => run.parents?.some((link) => link.keys !== undefined) ?? false;

/**
 * True when a camera over a run (S7.4) moves, or cuts in or out, between `a` and `b`: the same
 * source frame is then seen from elsewhere.
 */
const viewMoves = (run: Run, a: Flicks, b: Flicks) =>
  camerasOver(run).some((c) => {
    const at = filmsAt(c, a);
    return at !== filmsAt(c, b) || (at && cameraMoves(c));
  });

/** Clips on one track share their cameras' list; a copy is compared by what it holds. */
const sameCameras = (a: Run["cameras"], b: Run["cameras"]) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * A run's transform at timeline time `t`: animated fields evaluated, the rest as set, placed
 * through its parents (S7.3), with the cameras over it (S7.4) and, inlined from a compound, its
 * chain of outer placements multiplied in (`runMatrixAt`): parents are inside the chain (decisions 0041, 0042).
 */
export function runTransformAt(run: Run, t: Flicks): Transform {
  const own =
    run.keys || hasEffectKeys(run.transform) || masksMove(run.transform)
      ? transformAt(run.transform, run.keys, clipTimeOf(run, t))
      : run.transform;
  const placed = withParents(own, run.parents, parentTimeOf(run, t));
  const nest = nestAt(run.chain, t, run.cameras);
  return nest ? { ...placed, nest } : placed;
}

/**
 * The outer placement of a run at timeline time `t` (decisions 0041, 0043): its compounds' and
 * cameras' matrix, nested frame pixels to played frame pixels; the identity for any other run.
 */
export function runMatrixAt(run: Run, t: Flicks) {
  return nestAt(run.chain, t, run.cameras)?.outer ?? ([1, 0, 0, 0, 1, 0, 0, 0, 1] as const);
}

/**
 * True when a run's picture changes with time on the same source frame: keys, grain, effects, a
 * camera over it, or a transition it takes part in.
 */
export const runAnimates = (run: Run) =>
  run.keys !== undefined ||
  parentsMove(run) ||
  masksMove(run.transform) ||
  run.chain !== undefined ||
  run.cameras !== undefined ||
  run.transform.grade.grain > 0 ||
  run.transform.effects.length > 0 ||
  run.pair !== undefined;

const sameTransform = (a: Transform, b: Transform) =>
  JSON.stringify(a.cutout) === JSON.stringify(b.cutout) &&
  (Object.keys(IDENTITY) as (keyof Transform)[]).every((key) =>
    typeof a[key] === "object"
      ? JSON.stringify(a[key]) === JSON.stringify(b[key])
      : a[key] === b[key],
  );

/**
 * Sorts one layer's cuts by start and merges continuous ones into runs. Rejects overlaps and
 * empty cuts.
 */
export function toRuns(cuts: readonly Cut[]): Run[] {
  const sorted = [...cuts].sort((a, b) => a.start - b.start);
  const runs: Run[] = [];
  for (const cut of sorted) {
    if (cut.out <= cut.in) throw new RangeError(`Empty cut at ${cut.start}`);
    const end =
      cut.start +
      (cut.clock && cut.length !== undefined
        ? cut.length
        : cut.timing
          ? cut.timing.duration
          : cut.out - cut.in);
    const last = runs[runs.length - 1];
    if (last && cut.start < last.end) throw new RangeError(`Cuts overlap at ${cut.start}`);
    const layer = cut.layer ?? 0;
    const transform = toTransform(cut.transform);
    if (
      last &&
      !last.keys &&
      !cut.keys &&
      // A parented clip is placed by its own chain at its own times.
      !last.parents &&
      !cut.parents &&
      // Seen through the same cameras (S7.4), whose times are the timeline's.
      sameCameras(last.cameras, cut.cameras) &&
      // Mattes find their source by clip, and several masks keep keys of their own (S7.5).
      !last.matte &&
      !cut.matte &&
      !last.matteSource &&
      !cut.matteSource &&
      !last.transform.masks &&
      !transform.masks &&
      !last.pair &&
      !cut.pair &&
      // Each text or shape clip is a run of its own (its text and clip time are its own).
      !last.text &&
      !cut.text &&
      !last.shape &&
      !cut.shape &&
      cut.origin === undefined &&
      // An inlined clip runs on its own clock, through its own chain.
      !last.chain &&
      !cut.chain &&
      !last.clock &&
      !cut.clock &&
      // Effects count time from their clip's start: each clip with effects is a run of its own.
      transform.effects.length === 0 &&
      !last.freeze &&
      !cut.freeze &&
      !last.timing &&
      !cut.timing &&
      last.source === cut.source &&
      last.reverse === cut.reverse &&
      !last.quick &&
      !cut.quick &&
      // Each retimed clip is a run of its own: its pictures depend on the time.
      !last.retime &&
      !cut.retime &&
      last.sticker === cut.sticker &&
      // A generator's keys and seed are its clip's: each is a run of its own.
      !last.generator &&
      !cut.generator &&
      last.out === cut.in &&
      last.end === cut.start &&
      sameTransform(last.transform, transform)
    ) {
      last.out = cut.out;
      last.end = end;
    } else {
      const { source, in: inTime, out } = cut;
      const hold = holdOf(transform);
      runs.push({
        source,
        in: inTime,
        out,
        start: cut.start,
        end,
        layer,
        transform,
        ...(cut.keys ? { keys: cut.keys } : {}),
        ...(cut.freeze ? { freeze: true as const } : {}),
        ...(cut.timing ? { timing: cut.timing } : {}),
        ...(cut.origin !== undefined ? { origin: cut.origin } : {}),
        ...(cut.sticker ? { sticker: cut.sticker } : {}),
        ...(cut.generator ? { generator: cut.generator } : {}),
        ...(cut.text ? { text: cut.text } : {}),
        ...(cut.shape ? { shape: cut.shape } : {}),
        ...(cut.pair ? { pair: cut.pair } : {}),
        ...(hold ? { hold } : {}),
        ...(cut.motionBlur ? { motionBlur: cut.motionBlur } : {}),
        ...(cut.parents ? { parents: cut.parents } : {}),
        ...(cut.cameras ? { cameras: cut.cameras } : {}),
        ...(cut.clip ? { clip: cut.clip } : {}),
        ...(cut.matte ? { matte: cut.matte } : {}),
        ...(cut.matteSource ? { matteSource: true as const } : {}),
        ...(cut.media ? { media: cut.media } : {}),
        ...(cut.reverse !== undefined ? { reverse: cut.reverse } : {}),
        ...(cut.quick ? { quick: cut.quick } : {}),
        ...(cut.retime ? { retime: cut.retime } : {}),
        ...(cut.chain ? { chain: cut.chain } : {}),
        ...(cut.clock ? { clock: cut.clock } : {}),
        ...(cut.base !== undefined ? { base: cut.base } : {}),
        ...(cut.sourceClock ? { sourceClock: cut.sourceClock } : {}),
      });
    }
  }
  return runs;
}

/**
 * `run` as it is read while the picture moves (playing, dragging the playhead): from its quick
 * copy when it has one. A picture at rest, and every export, reads the run itself.
 */
export const quickRun = (run: Run): Run => (run.quick ? { ...run, ...run.quick } : run);

/** Index of the run that covers timeline time `t`, or -1 in a gap or past the end. */
export function runAt(runs: readonly Run[], t: Flicks): number {
  let lo = 0;
  let hi = runs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const run = runs[mid] as Run;
    if (t < run.start) hi = mid - 1;
    else if (t >= run.end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

export interface PlanOptions {
  /** Runs after the current one that always get a decoder ready. */
  minAhead: number;
  /** Also prepare every run starting within this much time of the playhead... */
  lookahead: Flicks;
  /** ...up to this many decoder streams in total. */
  maxStreams: number;
}

/**
 * Which runs should have a decoder stream now: the run at `t` (or the next one, in a gap), the
 * `minAhead` runs after it, and any further runs starting within `lookahead`, capped at
 * `maxStreams`. Short clips shift the window by time, so a run of clips a few frames long never
 * leaves the next cut without a prepared decoder.
 */
export function plan(runs: readonly Run[], t: Flicks, options: PlanOptions): number[] {
  let first = runAt(runs, t);
  if (first < 0) first = runs.findIndex((run) => run.start > t);
  if (first < 0) return [];
  const wanted: number[] = [];
  for (let i = first; i < runs.length && wanted.length < options.maxStreams; i++) {
    const ahead = i - first;
    if (ahead > options.minAhead && (runs[i] as Run).start >= t + options.lookahead) break;
    wanted.push(i);
  }
  return wanted;
}

/**
 * The frame of the sequence (as a timeline time) whose picture `run` shows at `t`: `t` itself, or
 * the start of its hold under FPS lag.
 */
export function shownTime(run: Run, t: Flicks): Flicks {
  // A remapped clip is several runs: its holds count from its own start, and stay in the run.
  if (run.hold && run.sourceClock)
    return Math.max(run.start, heldTime(run.hold, run.origin ?? run.start, t));
  return run.hold ? heldTime(run.hold, run.start, t) : t;
}

/** Source time shown at timeline time `t` within `run`. */
export function sourceTime(run: Run, t: Flicks): Flicks {
  if (run.freeze) return run.in;
  t = shownTime(run, t);
  if (run.sourceClock) return clockAt(run.sourceClock, t);
  if (run.clock) {
    const own = clockAt(run.clock, t);
    const base = run.base ?? run.in;
    return base + (run.timing ? Math.round(sourceOffset(run.timing, own)) : own);
  }
  if (run.timing) return run.in + Math.round(sourceOffset(run.timing, t - run.start));
  return run.in + (t - run.start);
}

/** Timeline time of source time `s` within `run`. */
export function timelineTime(run: Run, s: Flicks): Flicks {
  if (run.sourceClock && !run.freeze) return whenClock(run.sourceClock, run.start, run.end, s);
  const clock = run.clock;
  if (clock && clock.rate > 0) {
    const d = s - (run.base ?? run.in);
    const own = run.timing ? clipOffset(run.timing, d) : d;
    return clock.from + Math.round((own - clock.at) / clock.rate);
  }
  if (clock) return run.start;
  if (run.timing) return run.start + Math.round(clipOffset(run.timing, s - run.in));
  return run.start + (s - run.in);
}

/** How long a source frame at `s` lasting `duration` shows on the timeline within `run`. */
export function timelineDuration(run: Run, s: Flicks, duration: Flicks): Flicks {
  if ((run.clock && run.clock.rate > 0) || run.sourceClock)
    return Math.max(1, timelineTime(run, s + duration) - timelineTime(run, s));
  return run.timing ? timelineTime(run, s + duration) - timelineTime(run, s) : duration;
}

/** All runs, grouped by layer. A run's id is its index in `runs`. */
export interface Timeline {
  runs: Run[];
  /** Run ids per layer, each sorted by start, bottom layer first. */
  layers: { layer: number; ids: number[] }[];
  /** Adjustment layers: nothing to decode, drawn as passes over what is below. */
  adjustments: { layer: number; runs: Run[] }[];
  /** Sticker and generator layers (S3.10, S12.1): nothing to decode, drawn from their items. */
  stickers: { layer: number; runs: Run[] }[];
  /** Text layers (S4.3): nothing to decode, drawn from their text at each time. */
  texts: { layer: number; runs: Run[] }[];
  /** Shape layers (S10.3): nothing to decode, drawn from their shape at each time. */
  shapes: { layer: number; runs: Run[] }[];
  /** Transitions, by their start (see the top). */
  transitions: TimelineTransition[];
  duration: Flicks;
}

/** Grain changes 120 times a second of timeline: a pure function of the time. */
export const grainSeed = (t: Flicks) => Math.floor(t / 5_880_000);

/** The adjustment layers' runs at `t`, as draws for the compositor. */
export function adjustmentDraws(
  timeline: Timeline,
  t: Flicks,
): {
  layer: number;
  transform: Transform;
  adjustment: true;
  seed: number;
  clipTime: number;
  chain?: ChainLink[];
}[] {
  const draws = [];
  for (const { layer, runs } of timeline.adjustments) {
    const run = runs[runAt(runs, t)];
    if (run)
      draws.push({
        layer,
        transform: runTransformAt(run, t),
        adjustment: true as const,
        seed: grainSeed(t),
        clipTime: clipTimeOf(run, t),
        ...(run.chain ? { chain: run.chain } : {}),
      });
  }
  return draws;
}

/** The sticker and generator runs at `t`, as draws: each names its item and the item's own time. */
export function stickerDraws(timeline: Timeline, t: Flicks, scale = 1): FrameDraw[] {
  const draws: FrameDraw[] = [];
  for (const { layer, runs } of timeline.stickers) {
    const run = runs[runAt(runs, t)];
    if (run?.sticker)
      draws.push({
        ...runDraw(layer, run, t, scale),
        sticker: { key: run.sticker, time: sourceTime(run, t) },
      });
    if (run?.generator) {
      // The time of the sequence's frame, as effects count it: the preview refreshes between
      // frames and must show what export renders.
      const frame = flicksPerFrame(run.generator.rate);
      const at = Math.max(run.start, Math.floor(t / frame) * frame);
      draws.push({
        ...runDraw(layer, run, t, scale),
        generator: {
          use: effectUseAt(run.generator, clipTimeOf(run, at)),
          time: sourceTime(run, at),
        },
      });
    }
  }
  return draws;
}

/** The image files on screen at `t`, and those whose clips start within `lookahead` after it. */
export function imageUses(
  timeline: Timeline,
  t: Flicks,
  lookahead: Flicks,
): { now: ImageUse[]; ahead: ImageUse[] } {
  const now: ImageUse[] = [];
  const ahead: ImageUse[] = [];
  for (const { runs } of timeline.stickers)
    for (const run of runs) {
      if (!run.sticker || !isMediaImageKey(run.sticker) || run.end <= t) continue;
      if (run.start > t + lookahead) break;
      const on = run.start <= t;
      (on ? now : ahead).push({ key: run.sticker, time: sourceTime(run, on ? t : run.start) });
    }
  return { now, ahead };
}

/** True when a sticker or a generator is on screen at either time (it may animate: recomposite). */
export function stickersAt(timeline: Timeline, a: Flicks, b: Flicks): boolean {
  return timeline.stickers.some(({ runs }) => runAt(runs, a) >= 0 || runAt(runs, b) >= 0);
}

/** The text layers' runs at `t`, as draws: each carries its text and its clip time. */
export function textDraws(timeline: Timeline, t: Flicks, scale = 1): FrameDraw[] {
  const draws: FrameDraw[] = [];
  for (const { layer, runs } of timeline.texts) {
    const run = runs[runAt(runs, t)];
    if (run?.text) {
      const draw = runDraw(layer, run, t, scale);
      draws.push({ ...draw, text: { text: run.text, time: draw.clipTime } });
    }
  }
  return draws;
}

/** The shape layers' runs at `t`, as draws: each carries its shape and its clip time. */
export function shapeDraws(timeline: Timeline, t: Flicks, scale = 1): FrameDraw[] {
  const draws: FrameDraw[] = [];
  for (const { layer, runs } of timeline.shapes) {
    const run = runs[runAt(runs, t)];
    if (run?.shape) {
      const draw = runDraw(layer, run, t, scale);
      draws.push({ ...draw, shape: { shape: run.shape, time: draw.clipTime } });
    }
  }
  return draws;
}

/**
 * True when a text or shape layer has a clip at either time whose picture may change between them (its
 * clip is not the same, or it animates: keys or animations): recomposite.
 */
export function textsChange(timeline: Timeline, a: Flicks, b: Flicks): boolean {
  return [...timeline.texts, ...timeline.shapes].some(({ runs }) => {
    const ra = runAt(runs, a);
    const rb = runAt(runs, b);
    if (ra !== rb) return true;
    const run = runs[ra];
    return (
      run !== undefined &&
      (run.keys !== undefined ||
        parentsMove(run) ||
        viewMoves(run, a, b) ||
        masksMove(run.transform) ||
        run.transform.effects.length > 0 ||
        run.shape?.keys !== undefined ||
        run.text?.keys !== undefined ||
        run.text?.counter?.keys !== undefined ||
        run.text?.animation !== undefined ||
        // A caption clip shows another page, or another spoken word, as time passes (S4.8).
        run.text?.caption !== undefined)
    );
  });
}

/**
 * Where a run with motion blur sits at each sample of the frame at `t` (core `motionPlacements`),
 * or undefined when it is drawn once. `scale` is the preview's (1 for export): below 1 the preview
 * takes fewer samples (core `previewSamples`).
 */
export function runMotion(run: Run, t: Flicks, scale = 1): Placement[] | undefined {
  const blur = run.motionBlur;
  if (!blur) return undefined;
  const own = blur.cameraOnly !== true;
  // The cameras whose movement blurs it (S7.4): all of them when its own switch is on, else those
  // with motion blur on. Compounds around it stay where the frame has them (decision 0041).
  const sampled = (c: CameraLink) =>
    (own || c.motionBlur === true) && cameraMoves(c) && filmsAt(c, t);
  const filmed = camerasOver(run).some(sampled);
  if (!filmed && !(own && (run.keys || parentsMove(run)))) return undefined;
  const offsets = motionOffsets(blur.frame, blur.shutter, previewSamples(blur.samples, scale));
  return (
    motionPlacements(
      run.transform,
      run.keys,
      clipTimeOf(run, t),
      offsets,
      run.parents ? { links: run.parents, time: parentTimeOf(run, t) } : undefined,
      filmed
        ? {
            at: (offset) => nestAt(run.chain, t, run.cameras, (c) => (sampled(c) ? t + offset : t)),
            fixed: !own,
          }
        : undefined,
    ) ?? undefined
  );
}

/**
 * A drawing layer's run at `t`, as a draw for the compositor. `scale` is the preview's: it sets
 * how many motion blur samples the draw takes (1, export's, takes them all).
 */
export function runDraw(layer: number, run: Run, t: Flicks, scale = 1) {
  const motion = runMotion(run, t, scale);
  return {
    layer,
    transform: runTransformAt(run, t),
    seed: grainSeed(t),
    clipTime: clipTimeOf(run, t),
    ...(motion ? { motion } : {}),
    ...(motion && run.motionBlur && run.chain
      ? {
          blurOffsets: motionOffsets(
            run.motionBlur.frame,
            run.motionBlur.shutter,
            previewSamples(run.motionBlur.samples, scale),
          ),
        }
      : {}),
    ...(run.clip ? { clip: run.clip } : {}),
    ...(run.matte ? { matteRef: run.matte } : {}),
    ...(run.matteSource ? { matteSource: true as const } : {}),
    ...(run.chain ? { chain: run.chain } : {}),
  };
}

/** A track matte as the compositor draws it (S7.5): its source's draw, read by a channel. */
export interface MatteDraw {
  source: FrameDraw;
  channel: "alpha" | "luma";
  invert: boolean;
}

/**
 * Track mattes (S7.5, decision 0042): each draw that names a matte gets its source's draw at `t`,
 * and sources are taken out of the list (never composited themselves). Outside the source's span
 * the matte is empty: the clip is left out, or drawn whole when inverted. A source that should be
 * there but has no draw (not decoded yet, offline) leaves the clip unmatted.
 */
export function withMattes(draws: FrameDraw[], t: Flicks): FrameDraw[] {
  if (!draws.some((d) => d.matteRef)) return draws.filter((d) => !d.matteSource);
  const resolve = matteResolver(draws, t);
  return draws.flatMap((draw) => {
    if (draw.matteSource) return [];
    const out = resolve(draw);
    return out ? [out] : [];
  });
}

/**
 * Resolves a draw's `matteRef` against the frame's draws (`withMattes`): the draw with its matte,
 * itself when unmatted, or null when its matte is empty here.
 */
function matteResolver(draws: readonly FrameDraw[], t: Flicks) {
  const byClip = new Map<string, FrameDraw>();
  for (const draw of draws) if (draw.clip) byClip.set(draw.clip, draw);
  const resolved = new Map<FrameDraw, FrameDraw | null>();
  const resolve = (draw: FrameDraw, depth: number): FrameDraw | null => {
    const known = resolved.get(draw);
    if (known !== undefined) return known;
    const ref = draw.matteRef;
    let out: FrameDraw | null = draw;
    if (ref) {
      const source = byClip.get(ref.source);
      if (t < ref.start || t >= ref.end) out = ref.invert ? draw : null;
      // Covered but not drawn at this time (not decoded yet, offline): unmatted (decision 0042).
      else if (!source) out = draw;
      else {
        // A source whose own matte is empty here is empty itself.
        const drawn = depth < 8 ? resolve(source, depth + 1) : source;
        out = drawn
          ? { ...draw, matte: { source: drawn, channel: ref.channel, invert: ref.invert } }
          : ref.invert
            ? draw
            : null;
      }
    }
    resolved.set(draw, out);
    return out;
  };
  return (draw: FrameDraw) => resolve(draw, 0);
}

/**
 * Isolated compounds with a track matte of their own (S7.5 in S7.2): each group draw takes its
 * compound's matte from the frame's draws (`all`, before grouping), at any depth.
 */
function groupMattes(grouped: FrameDraw[], all: readonly FrameDraw[], t: Flicks): FrameDraw[] {
  if (!grouped.some((d) => d.group)) return grouped;
  const resolve = matteResolver(all, t);
  const walk = (list: readonly FrameDraw[]): FrameDraw[] =>
    list.flatMap((draw) => {
      if (!draw.group) return [draw];
      const members = walk(draw.group.members);
      const own = { ...draw, group: { ...draw.group, members } };
      const ref = draw.group.link.matte;
      if (!ref) return [own];
      const out = resolve({ ...own, matteRef: ref });
      return out ? [out] : [];
    });
  return walk(grouped);
}

/** What `frameDraws` takes and gives: a compositor draw (compositor.ts `LayerDraw`). */
export interface FrameDraw {
  layer: number;
  transform: Transform;
  adjustment?: boolean;
  seed?: number;
  clipTime?: number;
  /** A sticker (S3.10): its item and its own time; the compositor draws its picture first. */
  sticker?: { key: string; time: Flicks };
  /** A generator (S12.1): its item and values at its own time; drawn first, like a sticker. */
  generator?: { use: EffectUse; time: Flicks };
  /** A text clip (S4.3): its text and clip time; the compositor draws it placed in the frame. */
  text?: { text: GraphText; time: Flicks };
  /** A shape clip (S10.3): its shape, drawn at clip time `time`. */
  shape?: { shape: GraphShape; time: Flicks };
  /** A transition: `from` and `to` drawn into it, at its progress (S3.3). */
  transition?: { from: FrameDraw; to: FrameDraw; pair: CutPair; t: Flicks };
  /** Motion blur (S5.6): the clip's placements at the frame's samples, averaged when drawn. */
  motion?: readonly Placement[];
  /** The frame's sample times, with `motion` inside a compound (its group blurs alike, S7.4). */
  blurOffsets?: readonly Flicks[];
  /** The clip's id (S7.5): a track matte finds its source's draw by it. */
  clip?: string;
  /** The clip's track matte as the run keeps it (`withMattes` resolves it into `matte`). */
  matteRef?: GraphMatte;
  /** Another clip's matte source: not composited itself. */
  matteSource?: true;
  /** The clip's track matte, resolved: the compositor multiplies the clip by it. */
  matte?: MatteDraw;
  /** Inlined from compound clips (S7.2): the chain it is drawn through (grouped by `frameDraws`). */
  chain?: readonly ChainLink[];
  /**
   * A compound drawn isolated (decision 0041): its members drawn into an intermediate picture of
   * the frame, then that picture over what is below with the compound's own stages. `transform`
   * is the compound's, `layer` its first member's.
   */
  group?: FrameGroup;
}

/** A compound drawn isolated, as a draw holds it (core `DrawGroup`, its members as draws). */
export interface FrameGroup {
  link: ChainLink;
  /** Its nested frame's share of its frame-sized layer. */
  box: readonly [number, number];
  /** 0 for a compound on the played sequence. */
  depth: number;
  members: FrameDraw[];
}

/**
 * Where an isolated compound sits at each sample when a camera with motion blur moves it (S7.4):
 * its members are blurred already, so only its box and bounds follow. Undefined when none does.
 */
function groupMotion(group: DrawGroup<FrameDraw>, t: Flicks): Placement[] | undefined {
  const find = (list: DrawGroup<FrameDraw>["members"]): FrameDraw | undefined => {
    for (const m of list) {
      const found = isGroup(m) ? find(m.members) : m.blurOffsets ? m : undefined;
      if (found) return found;
    }
    return undefined;
  };
  const member = find(group.members);
  if (!member?.blurOffsets || !member.chain) return undefined;
  const outer = member.chain.slice(member.chain.findIndex((l) => l.id === group.link.id) + 1);
  const sampled = (c: CameraLink) => c.motionBlur === true && cameraMoves(c) && filmsAt(c, t);
  if (!camerasOver({ cameras: group.link.cameras, chain: outer }).some(sampled)) return undefined;
  return (
    motionPlacements(group.transform, undefined, 0, member.blurOffsets, undefined, {
      at: (offset) => {
        const at = (c: CameraLink) => (sampled(c) ? t + offset : t);
        const placed = nestAt(outer, t, group.link.cameras, at);
        // Its own box clips it too (core `groupDraws`).
        const planes = nestAt([group.link, ...outer], t, undefined, at)?.planes ?? [];
        return placed && { ...placed, planes };
      },
      fixed: true,
    })?.map((p) => ({
      ...p,
      ...(group.transform.parents ? { parents: group.transform.parents } : {}),
    })) ?? undefined
  );
}

/** Core's grouping as draws: a group becomes a draw holding its members. */
function groupAsDraw(group: DrawGroup<FrameDraw>, t: Flicks): FrameDraw {
  const members = group.members.map((m) => (isGroup(m) ? groupAsDraw(m, t) : m));
  const motion = groupMotion(group, t);
  return {
    ...(motion ? { motion } : {}),
    layer: members[0]?.layer ?? 0,
    transform: group.transform,
    seed: grainSeed(t),
    clipTime: group.clipTime,
    group: { link: group.link, box: group.box, depth: group.depth, members },
  };
}

/**
 * A frame's draws grouped by the compounds they are inlined from (decision 0041): a compound that
 * must be isolated at `t` becomes one draw holding its members; the rest stay as they are, an
 * inlined compound's opacity multiplied into its one drawing member.
 */
export function compoundDraws(draws: readonly FrameDraw[], t: Flicks): FrameDraw[] {
  if (!draws.some((d) => d.chain)) return [...draws];
  return groupDraws(
    draws,
    (d) => d.chain,
    (d) => ({ blend: d.transform.blend, adjustment: d.adjustment === true }),
    (d, k) => ({ ...d, transform: { ...d.transform, opacity: d.transform.opacity * k } }),
    t,
  ).map((g) => (isGroup(g) ? groupAsDraw(g, t) : g));
}

/**
 * Every draw of a frame at `t`, bottom first: the drawing layers' runs (`draws`, what each caller
 * has decoded), the adjustment layers, and transitions. A transition replaces its layer's draw
 * with one that holds both clips (the layer's and its piece's, which is the outgoing clip before
 * the cut and the incoming one after it); pieces are never drawn on their own. Preview, scrubbing,
 * export and golden frames all build the frame here.
 */
export function frameDraws(
  timeline: Timeline,
  draws: readonly FrameDraw[],
  t: Flicks,
  /** The preview's scale: below 1 motion blur takes fewer samples (export leaves it at 1). */
  scale = 1,
): FrameDraw[] {
  // Mattes first (S7.5), on the flat list; then compounds group their members (S7.2), and an
  // isolated compound with a matte of its own takes it.
  const flat = [
    ...draws,
    ...stickerDraws(timeline, t, scale),
    ...textDraws(timeline, t, scale),
    ...shapeDraws(timeline, t, scale),
    ...adjustmentDraws(timeline, t),
  ].sort((a, b) => a.layer - b.layer);
  const all = withMattes(flat, t);
  if (timeline.transitions.length === 0) return groupMattes(compoundDraws(all, t), flat, t);
  const pieces = new Set(timeline.transitions.map((tr) => tr.pieces));
  const out: FrameDraw[] = [];
  for (const draw of all) {
    if (pieces.has(draw.layer)) continue;
    const pair = draw.adjustment
      ? undefined
      : timeline.transitions.find((tr) => tr.layer === draw.layer && tr.start <= t && t < tr.end);
    const piece = pair && all.find((d) => d.layer === pair.pieces);
    if (!pair || !piece) {
      out.push(draw);
      continue;
    }
    const [from, to] = t < pair.at ? [draw, piece] : [piece, draw];
    const plain: CutPair = {
      layer: pair.layer,
      start: pair.start,
      at: pair.at,
      end: pair.end,
      use: pair.use,
    };
    out.push({ ...draw, transition: { from, to, pair: plain, t } });
  }
  return groupMattes(compoundDraws(out, t), flat, t);
}

/**
 * The preview override (S3.4, spec §3.4 "Hover preview"): one more effect on one clip, shown by
 * the preview renderer only, while the person hovers an item in the library. It is not part of the
 * project, the edit list or any command: the editor sends it straight to the renderer, which adds
 * it to that clip's draw. Export never receives one.
 */
export interface PreviewOverride {
  /** The clip's drawing layer (its index in the edit list's layers), and its span on it. */
  layer: number;
  start: Flicks;
  end: Flicks;
  /** The clip is an adjustment layer's. */
  adjustment: boolean;
  /** An effect added to the clip's draw. */
  use?: EffectUse;
  /**
   * A text clip's animation slot shown with another animation (S4.5): a hovered text animation.
   * `time` is the clip time the text is drawn at while it is shown (a moment the animation is
   * visible at); left out, the playhead's.
   */
  text?: { slot: TextAnimationSlot; use: TextAnimationUseValue; time?: Flicks };
  /**
   * A caption clip shown in another caption style (S4.8): a hovered style in the picker, by its
   * item key and pinned hash ("" for the app's own), given to the renderer like any text item.
   */
  caption?: { key: string; hash: string };
}

/**
 * `draws` at timeline time `t` with the override's effect added to the draw it names (after the
 * clip's own effects, as a newly added effect would be), timed from that clip's start, or with a
 * text animation slot or caption style replaced. The same compositor then draws it: the override is data for the
 * one render path, not a path of its own.
 */
export function withOverride<
  D extends {
    layer: number;
    transform: Transform;
    adjustment?: boolean;
    clipTime?: number;
    text?: { text: GraphText; time: number };
  },
>(draws: readonly D[], override: PreviewOverride | null, t: Flicks): D[] {
  if (!override || t < override.start || t >= override.end) return [...draws];
  return draws.map((draw) => {
    if (draw.layer !== override.layer || (draw.adjustment === true) !== override.adjustment)
      return draw;
    const style = override.caption;
    const caption = draw.text?.text.caption;
    if (style) {
      if (!draw.text || !caption) return draw;
      return {
        ...draw,
        text: { ...draw.text, text: { ...draw.text.text, caption: { ...caption, item: style } } },
      };
    }
    const shown = override.text;
    if (shown) {
      if (!draw.text) return draw;
      const text = draw.text.text;
      return {
        ...draw,
        text: {
          text: { ...text, animation: { ...text.animation, [shown.slot]: shown.use } },
          time: shown.time ?? draw.text.time,
        },
      };
    }
    if (!override.use) return draw;
    return {
      ...draw,
      transform: { ...draw.transform, effects: [...draw.transform.effects, override.use] },
      clipTime: t - override.start,
    };
  });
}

/** True when the adjustment layers look different at `a` and `b` (other runs, keys, or grain). */
export function adjustmentsChange(timeline: Timeline, a: Flicks, b: Flicks): boolean {
  for (const { runs } of timeline.adjustments) {
    const ra = runAt(runs, a);
    const rb = runAt(runs, b);
    if (ra !== rb) return true;
    const run = runs[ra];
    if (
      run &&
      (run.keys ||
        run.transform.effects.length > 0 ||
        (run.transform.grade.grain > 0 && grainSeed(a) !== grainSeed(b)))
    )
      return true;
  }
  return false;
}

export function toTimeline(cuts: readonly Cut[]): Timeline {
  const byLayer = new Map<number, Cut[]>();
  const adjusting = new Map<number, Cut[]>();
  const stickering = new Map<number, Cut[]>();
  const texting = new Map<number, Cut[]>();
  const shaping = new Map<number, Cut[]>();
  for (const cut of cuts) {
    const layer = cut.layer ?? 0;
    const into = cut.adjustment
      ? adjusting
      : cut.sticker || cut.generator
        ? stickering
        : cut.text
          ? texting
          : cut.shape
            ? shaping
            : byLayer;
    into.set(layer, [...(into.get(layer) ?? []), cut]);
  }
  const runs: Run[] = [];
  const layers: Timeline["layers"] = [];
  for (const layer of [...byLayer.keys()].sort((a, b) => a - b)) {
    const ids: number[] = [];
    for (const run of toRuns(byLayer.get(layer) ?? [])) {
      ids.push(runs.length);
      runs.push(run);
    }
    layers.push({ layer, ids });
  }
  const adjustments = [...adjusting.keys()]
    .sort((a, b) => a - b)
    .map((layer) => ({ layer, runs: toRuns(adjusting.get(layer) ?? []) }));
  const stickers = [...stickering.keys()]
    .sort((a, b) => a - b)
    .map((layer) => ({ layer, runs: toRuns(stickering.get(layer) ?? []) }));
  const texts = [...texting.keys()]
    .sort((a, b) => a - b)
    .map((layer) => ({ layer, runs: toRuns(texting.get(layer) ?? []) }));
  const shapes = [...shaping.keys()]
    .sort((a, b) => a - b)
    .map((layer) => ({ layer, runs: toRuns(shaping.get(layer) ?? []) }));
  const transitions: TimelineTransition[] = [];
  for (const cut of cuts) {
    const pair = cut.pair;
    if (!pair || transitions.some((tr) => tr.layer === pair.layer && tr.start === pair.start))
      continue;
    transitions.push({ ...pair, pieces: cut.layer ?? 0 });
  }
  transitions.sort((a, b) => a.start - b.start || a.layer - b.layer);
  const duration = [
    ...runs,
    ...adjustments.flatMap((a) => a.runs),
    ...stickers.flatMap((a) => a.runs),
    ...texts.flatMap((a) => a.runs),
    ...shapes.flatMap((a) => a.runs),
  ].reduce((end, run) => Math.max(end, run.end), 0);
  return { runs, layers, adjustments, stickers, texts, shapes, transitions, duration };
}

function layerRuns(timeline: Timeline, ids: number[]): Run[] {
  return ids.map((id) => timeline.runs[id] as Run);
}

/** Id of the run covering `t` on the layer at `layerIndex` (into `timeline.layers`), or -1. */
export function runIdAt(timeline: Timeline, layerIndex: number, t: Flicks): number {
  const ids = timeline.layers[layerIndex]?.ids ?? [];
  const index = runAt(layerRuns(timeline, ids), t);
  return index < 0 ? -1 : (ids[index] as number);
}

export interface Wanted {
  /** Runs at the playhead, top layer first: they need a decoder most. */
  current: number[];
  /** Runs coming up on any layer, earliest start first. */
  ahead: number[];
}

/**
 * The runs that should have decoder streams, in priority order. Each layer contributes its run
 * at `t` and its upcoming runs (as `plan`). When decoders run short, the caller serves `current`
 * first (top layer first, so the layer most likely to be seen keeps moving), then `ahead`.
 */
export function wantedRuns(timeline: Timeline, t: Flicks, options: PlanOptions): Wanted {
  const current: number[] = [];
  const ahead: number[] = [];
  for (const { ids } of [...timeline.layers].reverse()) {
    const runs = layerRuns(timeline, ids);
    const at = runAt(runs, t);
    for (const index of plan(runs, t, options)) {
      const id = ids[index] as number;
      if (index === at) current.push(id);
      else ahead.push(id);
    }
  }
  ahead.sort((a, b) => (timeline.runs[a] as Run).start - (timeline.runs[b] as Run).start);
  return { current, ahead };
}

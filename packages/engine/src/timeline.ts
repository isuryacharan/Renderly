// The spike's edit list and the decoder scheduling decisions on it. Pure: no workers, no GPU.
//
// A cut shows source time [in, out) of one file at timeline time [start, start + out - in), on a
// layer (0 is the bottom) with a static transform. Consecutive cuts on a layer that continue the
// same footage (same file and transform, next in = previous out, no gap) are merged into one
// run, so the decoder plays straight through split points instead of seeking. Each run needs
// its own decoder stream. A freeze frame is a run of its own that shows one source frame (`in`)
// for its whole length. A cut at another speed (S2.5) carries its timing (core timemap.ts): it
// covers `timing.duration` of the timeline, and source and timeline times map through it.

import {
  IDENTITY_TRANSFORM,
  clipOffset,
  hasEffectKeys,
  sourceOffset,
  transformAt,
  type ClipTiming,
  type EffectUse,
  type LayerTransform,
  type TransformKeys,
} from "@renderly/core";
import type { Flicks } from "@renderly/media";
import { heldTime, holdOf, type Hold } from "./fps-lag";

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
  /** FPS lag (fps-lag.ts): the picture holds frames; only on a run of one clip with effects. */
  hold?: Hold;
}

/** A run's transform at timeline time `t`: animated fields evaluated, the rest as set. */
export function runTransformAt(run: Run, t: Flicks): Transform {
  return run.keys || hasEffectKeys(run.transform)
    ? transformAt(run.transform, run.keys, t - run.start)
    : run.transform;
}

/** True when a run's picture changes with time on the same source frame: keys, grain, effects. */
export const runAnimates = (run: Run) =>
  run.keys !== undefined || run.transform.grade.grain > 0 || run.transform.effects.length > 0;

const sameTransform = (a: Transform, b: Transform) =>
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
    const end = cut.start + (cut.timing ? cut.timing.duration : cut.out - cut.in);
    const last = runs[runs.length - 1];
    if (last && cut.start < last.end) throw new RangeError(`Cuts overlap at ${cut.start}`);
    const layer = cut.layer ?? 0;
    const transform = toTransform(cut.transform);
    if (
      last &&
      !last.keys &&
      !cut.keys &&
      // Effects count time from their clip's start: each clip with effects is a run of its own.
      transform.effects.length === 0 &&
      !last.freeze &&
      !cut.freeze &&
      !last.timing &&
      !cut.timing &&
      last.source === cut.source &&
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
        ...(hold ? { hold } : {}),
      });
    }
  }
  return runs;
}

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
  return run.hold ? heldTime(run.hold, run.start, t) : t;
}

/** Source time shown at timeline time `t` within `run`. */
export function sourceTime(run: Run, t: Flicks): Flicks {
  if (run.freeze) return run.in;
  t = shownTime(run, t);
  if (run.timing) return run.in + Math.round(sourceOffset(run.timing, t - run.start));
  return run.in + (t - run.start);
}

/** Timeline time of source time `s` within `run`. */
export function timelineTime(run: Run, s: Flicks): Flicks {
  if (run.timing) return run.start + Math.round(clipOffset(run.timing, s - run.in));
  return run.start + (s - run.in);
}

/** How long a source frame at `s` lasting `duration` shows on the timeline within `run`. */
export function timelineDuration(run: Run, s: Flicks, duration: Flicks): Flicks {
  return run.timing ? timelineTime(run, s + duration) - timelineTime(run, s) : duration;
}

/** All runs, grouped by layer. A run's id is its index in `runs`. */
export interface Timeline {
  runs: Run[];
  /** Run ids per layer, each sorted by start, bottom layer first. */
  layers: { layer: number; ids: number[] }[];
  /** Adjustment layers: nothing to decode, drawn as passes over what is below. */
  adjustments: { layer: number; runs: Run[] }[];
  duration: Flicks;
}

/** Grain changes 120 times a second of timeline: a pure function of the time. */
export const grainSeed = (t: Flicks) => Math.floor(t / 5_880_000);

/** The adjustment layers' runs at `t`, as draws for the compositor. */
export function adjustmentDraws(
  timeline: Timeline,
  t: Flicks,
): { layer: number; transform: Transform; adjustment: true; seed: number; clipTime: number }[] {
  const draws = [];
  for (const { layer, runs } of timeline.adjustments) {
    const run = runs[runAt(runs, t)];
    if (run)
      draws.push({
        layer,
        transform: runTransformAt(run, t),
        adjustment: true as const,
        seed: grainSeed(t),
        clipTime: t - run.start,
      });
  }
  return draws;
}

/** A drawing layer's run at `t`, as a draw for the compositor. */
export function runDraw(layer: number, run: Run, t: Flicks) {
  return { layer, transform: runTransformAt(run, t), seed: grainSeed(t), clipTime: t - run.start };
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
  use: EffectUse;
}

/**
 * `draws` at timeline time `t` with the override's effect added to the draw it names (after the
 * clip's own effects, as a newly added effect would be), timed from that clip's start. The same
 * compositor then draws it: the override is data for the one render path, not a path of its own.
 */
export function withOverride<
  D extends { layer: number; transform: Transform; adjustment?: boolean; clipTime?: number },
>(draws: readonly D[], override: PreviewOverride | null, t: Flicks): D[] {
  if (!override || t < override.start || t >= override.end) return [...draws];
  return draws.map((draw) =>
    draw.layer === override.layer && (draw.adjustment === true) === override.adjustment
      ? {
          ...draw,
          transform: { ...draw.transform, effects: [...draw.transform.effects, override.use] },
          clipTime: t - override.start,
        }
      : draw,
  );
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
  for (const cut of cuts) {
    const layer = cut.layer ?? 0;
    const into = cut.adjustment ? adjusting : byLayer;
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
  const duration = [...runs, ...adjustments.flatMap((a) => a.runs)].reduce(
    (end, run) => Math.max(end, run.end),
    0,
  );
  return { runs, layers, adjustments, duration };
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

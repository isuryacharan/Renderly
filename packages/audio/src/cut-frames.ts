// Where a cut's audio goes, in samples. Pure.
//
// Every boundary is rounded once from its timeline position onto the timeline's sample grid, so
// the sample count of a cut is end - start on that grid. Rounding each cut's length separately
// instead would drift by up to half a sample per cut.

import type { ClipTiming } from "@renderly/core/timemap";
import type { Flicks } from "@renderly/media";

/**
 * Flicks per second, as in @renderly/media; written here because the AudioWorklet's bundle
 * reaches this file and must not load the media package (its decoders).
 */
const FLICKS_PER_SECOND = 705_600_000;

/**
 * A cut as the audio side sees it: source time [in, out) at timeline time `start`. At a speed
 * other than 1 it has the clip's timing (`out - in` is its span, shown in `timing.duration`) and
 * whether it keeps its pitch.
 */
export interface AudioCut {
  source: number;
  in: Flicks;
  out: Flicks;
  start: Flicks;
  timing?: ClipTiming;
  keepPitch?: boolean;
  /** Played backwards (S9.5): `in` and `out` are in reversed time, `reverse` - source time. */
  reverse?: Flicks;
}

/** Where a cut ends on the timeline. */
export const cutEnd = (cut: AudioCut): Flicks =>
  cut.start + (cut.timing ? cut.timing.duration : cut.out - cut.in);

export interface CutFrames {
  /** First timeline sample to write for this cut. */
  timelineStart: number;
  /** Samples to write. */
  count: number;
  /** Source sample (from source time 0) that the first written sample comes from. */
  sourceStart: number;
}

export function toFrames(time: Flicks, rate: number): number {
  return Math.round((time * rate) / FLICKS_PER_SECOND);
}

/** The samples of `cut` from timeline time `from` on, or null if the cut ends before it. */
export function cutFrames(cut: AudioCut, from: Flicks, rate: number): CutFrames | null {
  const a = toFrames(cut.start, rate);
  const b = toFrames(cutEnd(cut), rate);
  const begin = Math.max(a, toFrames(from, rate));
  if (begin >= b) return null;
  return {
    timelineStart: begin,
    count: b - begin,
    sourceStart: toFrames(cut.in, rate) + (begin - a),
  };
}

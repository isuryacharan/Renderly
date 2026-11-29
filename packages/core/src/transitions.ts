// Transitions (S3.3): where a `transitionOut` plays, and how its progress runs. Pure, like the
// evaluator: preview, export and the commands read the same answer.
//
// A transition belongs to the outgoing clip and plays on the cut where it ends, when the next clip
// on its track starts exactly there (a gap, or no clip after it, leaves it waiting). Clips never
// move for a transition: they stay end to end, so a magnetic track stays packed.
//
// - Overlap (`overlap: true`): the window is the outgoing clip's last `duration`, [cut - d, cut).
//   The outgoing clip plays its own frames; the incoming clip is read from before its in-point
//   (its head handle), as though it had slid under the outgoing one. Its sound comes in too: the
//   two sounds crossfade with equal power over the window (evaluate-audio.ts).
// - At the cut (`overlap: false`): the window is centred on the cut, [cut - d/2, cut + d/2) in
//   whole frames (the odd frame after the cut). Before the cut the incoming clip is read from its
//   head handle; after it the outgoing clip is read past its end (its tail handle). The sound cuts
//   at the cut as before.
// - Where a clip has no handle (its source starts at `in`, or ends at its end), or plays at another
//   speed, the missing part holds the clip's first (or last) frame.
//
// Durations are whole frames of the sequence. The evaluator clamps a window to the clips around
// the cut: an overlap to the outgoing clip's length (less what the transition before it uses of
// its head) and to the incoming clip's length; an at-cut window's two halves to the room on each
// side, keeping as much of the length as fits. Transitions earlier on the track win.

import type { EffectParamValue, TransitionEasing } from "./components";
import { curveProgress, type Curve } from "./keyframes";
import type { Clip, Sequence, Track } from "./schema";
import { flicksPerFrame, FLICKS_PER_SECOND, type Rate } from "./time";
import { clipEnd } from "./timeline";

/** The `transitionOut` component's fields (components.ts). */
export interface TransitionComponent {
  type: "transitionOut";
  pack: string;
  item: string;
  version: string;
  duration: number;
  overlap: boolean;
  easing: TransitionEasing;
  params: Record<string, EffectParamValue>;
}

/** One transition as the engine runs it. */
export interface TransitionUse {
  pack: string;
  item: string;
  version: string;
  /** The pack's content hash from the project's `packs` ("" for the app's own packs). */
  hash: string;
  params: Record<string, EffectParamValue>;
  easing: TransitionEasing;
  overlap: boolean;
  /** Fixed for this use of the item (`u_seed`): from the outgoing clip's id. */
  seed: number;
  /** The sequence's frame rate: progress and time step by its frames. */
  rate: Rate;
}

/** Where a transition plays: [start, end) on the timeline, with the cut at `at`. */
export interface TransitionWindow {
  /** The outgoing clip (the one with the `transitionOut`) and the incoming one. */
  from: string;
  to: string;
  start: number;
  at: number;
  end: number;
}

/** The clip's `transitionOut`, when it has one. */
export function transitionOf(clip: Pick<Clip, "components">): TransitionComponent | undefined {
  return (clip.components as { type: string }[]).find((c) => c.type === "transitionOut") as
    TransitionComponent | undefined;
}

/** CSS's named cubic Béziers (CSS Easing Functions Level 1). */
const NAMED: Record<Exclude<TransitionEasing, readonly number[]>, Curve | null> = {
  linear: null,
  easeIn: { x1: 0.42, y1: 0, x2: 1, y2: 1 },
  easeOut: { x1: 0, y1: 0, x2: 0.58, y2: 1 },
  easeInOut: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 },
};

/** Progress `p` (0 to 1) through the easing. Exactly 0 at 0 and 1 at 1. */
export function easeProgress(easing: TransitionEasing, p: number): number {
  const s = Math.min(1, Math.max(0, p));
  if (s === 0 || s === 1) return s;
  const curve =
    typeof easing === "string"
      ? NAMED[easing]
      : { x1: easing[0], y1: easing[1], x2: easing[2], y2: easing[3] };
  return curve ? curveProgress(curve, s) : s;
}

/**
 * A transition's clock at timeline time `t`: the frame of the window it falls in, that frame's
 * time in seconds from the window's start, and the eased progress (frame / frames in the window).
 * Like effects, it steps by whole frames, so preview shows what export renders.
 */
export function transitionClock(
  window: Pick<TransitionWindow, "start" | "end">,
  use: Pick<TransitionUse, "easing" | "rate">,
  t: number,
): { frame: number; time: number; progress: number } {
  const perFrame = flicksPerFrame(use.rate);
  const frames = Math.max(1, Math.round((window.end - window.start) / perFrame));
  const frame = Math.min(frames, Math.max(0, Math.floor((t - window.start) / perFrame)));
  return {
    frame,
    time: (frame * perFrame) / FLICKS_PER_SECOND,
    progress: easeProgress(use.easing, frame / frames),
  };
}

/** Clips a transition may join: enabled clips with media, on a video track. */
const joinable = (clip: Clip | undefined): clip is Clip =>
  clip !== undefined && clip.enabled && clip.media !== undefined;

/**
 * The frames of a window before and after the cut, clamped to the room on each side: `roomA`
 * frames of the outgoing clip are free (its length less what the transition before it uses),
 * `roomB` frames of the incoming clip.
 */
function split(
  frames: number,
  overlap: boolean,
  roomA: number,
  roomB: number,
): { before: number; after: number } {
  if (overlap) return { before: Math.max(0, Math.min(frames, roomA, roomB)), after: 0 };
  let before = Math.min(Math.floor(frames / 2), roomA);
  const after = Math.min(frames - before, roomB);
  before = Math.min(frames - after, roomA);
  return { before: Math.max(0, before), after: Math.max(0, after) };
}

/**
 * Every transition that plays on a track, in order, with its window clamped as described above.
 * Only video tracks have transitions.
 */
export function trackTransitions(
  sequence: Pick<Sequence, "fps">,
  track: Pick<Track, "kind" | "clips">,
): (TransitionWindow & { transition: TransitionComponent })[] {
  if (track.kind !== "video") return [];
  const perFrame = flicksPerFrame(sequence.fps);
  const out: (TransitionWindow & { transition: TransitionComponent })[] = [];
  let used = 0;
  track.clips.forEach((a, i) => {
    const head = used;
    used = 0;
    const transition = transitionOf(a);
    const b = track.clips[i + 1];
    if (!transition || !joinable(a) || !joinable(b) || b.start !== clipEnd(a)) return;
    const frames = Math.max(1, Math.round(transition.duration / perFrame));
    const roomA = Math.floor((a.duration - head) / perFrame);
    const roomB = Math.floor(b.duration / perFrame);
    const { before, after } = split(frames, transition.overlap, roomA, roomB);
    if (before + after < 1) return;
    const at = clipEnd(a);
    used = after * perFrame;
    out.push({
      from: a.id,
      to: b.id,
      start: at - before * perFrame,
      at,
      end: at + after * perFrame,
      transition,
    });
  });
  return out;
}

/**
 * The longest a transition out of `clipId` can play on its track now, in flicks (0 when it has no
 * clip to go into), with the given placement. What the commands clamp a new duration to.
 */
export function transitionRoom(
  sequence: Pick<Sequence, "fps">,
  track: Pick<Track, "kind" | "clips">,
  clipId: string,
  overlap: boolean,
): number {
  const index = track.clips.findIndex((c) => c.id === clipId);
  if (index < 0 || track.kind !== "video") return 0;
  const a = track.clips[index] as Clip;
  const b = track.clips[index + 1];
  if (!joinable(a) || !joinable(b) || b.start !== clipEnd(a)) return 0;
  const perFrame = flicksPerFrame(sequence.fps);
  // What the transition before this clip uses of its head.
  const before = trackTransitions(sequence, {
    kind: track.kind,
    clips: track.clips.slice(0, index + 1),
  });
  const previous = before.find((w) => w.to === a.id);
  const head = previous ? previous.end - previous.at : 0;
  const roomA = Math.floor((a.duration - head) / perFrame);
  const roomB = Math.floor(b.duration / perFrame);
  const { before: x, after: y } = split(roomA + roomB, overlap, roomA, roomB);
  return (x + y) * perFrame;
}

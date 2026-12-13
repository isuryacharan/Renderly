// The time remap command (S9.6, decision 0056); the rules a remapped clip keeps are in remap.ts.

import type { Draft } from "immer";
import { CommandError, defineCommand } from "./commands";
import type { Key } from "./keyframes";
import { beatMarkerId, isBeatMarker } from "./layout";
import {
  fitKeys,
  isRemapped,
  remapKeys,
  remapOf,
  REVERSE_SLACK,
  turnedLead,
  type RemapComponent,
} from "./remap";
import { keyedTime } from "./clock";
import { isReversed, retimeOf, reversedSource } from "./reverse";
import { Id, type Clip, type Project } from "./schema";
import { flicksPerFrame } from "./time";
import { clipTiming, isSourceless, isStill, sourceSpan, speedCurveOf } from "./timeline";
import { setCurve, withLinked } from "./timeline-commands";
import { MAX_SPEED, MIN_SPEED, sourceOffset, speedAtTime } from "./timemap";
import { z } from "./zod";

type AnyComponent = Record<string, unknown>;
type DClip = Draft<Clip>;

const plural = (n: number) => `${n} clip${n === 1 ? "" : "s"}`;

/** Whether a clip has a source time that could be keyed: footage, sound, compounds, captions. */
export const canRemap = (clip: Pick<Clip, "media" | "sequence" | "components">): boolean =>
  clip.media !== undefined ||
  clip.sequence !== undefined ||
  (clip.components as AnyComponent[]).some((c) => c["type"] === "captions");

/**
 * Adds a time remap to clips, or takes it away. Added, its keys say what the clip showed before,
 * so no frame changes. Taken away, the clip plays from the source moment it began on to the one it
 * ended on at one speed (backwards when that runs down, held when they are the same), or at normal
 * speed where no speed gives that. Linked clips go along.
 */
export const RemapClips = defineCommand({
  type: "clip.remap",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    on: z.boolean(),
    linked: z.boolean().default(true),
  }),
  label: ({ clips, on }) =>
    `${on ? "Remap the time of" : "Remove the time remap of"} ${plural(clips.length)}`,
  apply: (project, { clips, on, linked }) => {
    const all = linked ? withLinked(project, clips) : clips;
    let fit = 0;
    for (const id of all) {
      const { clip, frame } = locate(project, id);
      // A still image shows one picture at every time (decision 0064).
      if (!canRemap(clip) || isStill(project as Project, clip as Clip)) continue;
      fit++;
      if (isRemapped(clip) === on) continue;
      if (on) add(project, clip, frame);
      else remove(project, clip);
    }
    if (fit === 0)
      throw new CommandError(
        "rejected",
        "Only video, sound and compound clips have a time to remap",
        "clips",
      );
  },
});

function locate(project: Draft<Project>, id: string): { clip: DClip; frame: number } {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (!clip) continue;
      if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clips");
      return { clip, frame: flicksPerFrame(sequence.fps) };
    }
  throw new CommandError("not-found", `No clip ${id}`, "clips");
}

/** Clip markers of a reversed clip to real source times, or the other way. */
function turnMarkers(clip: DClip, length: number): void {
  if (clip.markers)
    clip.markers = clip.markers
      .map((m) => {
        const t = Math.max(0, reversedSource(length, m.t));
        return { ...m, id: isBeatMarker({ ...m }) ? beatMarkerId(t) : m.id, t };
      })
      .reverse();
}

const mediaOf = (project: Draft<Project>, clip: DClip) =>
  clip.media === undefined ? undefined : project.media.find((m) => m.id === clip.media);

/** How far a reversed stretch of this clip leads (remap.ts `turnedLead`). */
function leadOf(project: Draft<Project>, clip: DClip): number {
  const fps = mediaOf(project, clip)?.video?.fps;
  return turnedLead(retimeOf(clip as Clip)?.interpolation, fps ? flicksPerFrame(fps) : 0);
}

function add(project: Draft<Project>, clip: DClip, frame: number): void {
  const length = mediaOf(project, clip)?.duration ?? Infinity;
  const turned = isReversed(clip as Clip);
  const timing = clipTiming(clip as Clip);
  const { duration, span } = timing;
  const real = (t: number) => (turned ? length - leadOf(project, clip) - clip.in - t : clip.in + t);
  const value = (t: number) => Math.max(0, real(sourceOffset(timing, t)));
  let keys: Key[];
  if (clip.speed === 0) keys = [{ t: 0, v: Math.round(value(0)), ease: "hold" }];
  else {
    const curve = speedCurveOf(clip);
    if (curve) {
      // A key at each point of the curve, and as many between as it takes.
      const at = curve.map((p) => Math.round(clipTimeOfShare(clip, p.x)));
      const speed = (t: number) => speedAtTime(timing, t) * (turned ? -1 : 1);
      keys = fitKeys(value, speed, duration, at, frame / 100);
    } else {
      // Played backwards between made pictures, the first one can come before the clip ends.
      const end = real(span);
      const stop = end < -2 * REVERSE_SLACK ? (duration * real(0)) / (real(0) - end) : duration;
      keys = [
        { t: 0, v: Math.round(value(0)), ease: "linear" },
        { t: Math.max(1, Math.round(stop)), v: Math.round(value(stop)), ease: "linear" },
      ];
    }
  }
  if (turned) {
    turnMarkers(clip, length);
    drop(clip, "reverse");
  }
  setCurve(clip, undefined);
  clip.in = 0;
  clip.speed = 1;
  (clip.components as AnyComponent[]).push({
    type: "remap",
    time: keys[0]?.v as number,
    keys: { time: keys },
  });

  function clipTimeOfShare(c: DClip, x: number): number {
    // The clip time at which the curve has passed a share of its span: bisection on its map.
    if (x <= 0) return 0;
    if (x >= 1) return c.duration;
    let lo = 0;
    let hi = c.duration;
    for (let i = 0; i < 60 && hi - lo > 0.25; i++) {
      const mid = (lo + hi) / 2;
      if (sourceOffset(timing, mid) < x * span) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }
}

function drop(clip: DClip, type: string): void {
  const components = clip.components as AnyComponent[];
  const i = components.findIndex((c) => c["type"] === type);
  if (i >= 0) components.splice(i, 1);
}

/** A tidy speed that covers `span` in `duration` to within a millisecond or two. */
function tidySpeed(span: number, duration: number, room: number): number {
  const exact = span / duration;
  const tidy = Math.round(exact * 1000) / 1000;
  const covered = Math.round(duration * tidy);
  return Math.abs(covered - span) <= 3 * REVERSE_SLACK && covered <= room ? tidy : exact;
}

function remove(project: Draft<Project>, clip: DClip): void {
  const length = mediaOf(project, clip)?.duration ?? Infinity;
  const keys = remapKeys(remapOf(clip) as RemapComponent);
  const first = keyedTime(keys, 0, length);
  const last = keyedTime(keys, clip.duration, length);
  drop(clip, "remap");
  if (first === last && !isSourceless(clip as Clip)) {
    clip.in = Math.min(first, Math.max(0, length - 1));
    clip.speed = 0;
    return;
  }
  const span = Math.abs(last - first);
  const exact = span / clip.duration;
  const backwards = last < first;
  if (exact >= MIN_SPEED && exact <= MAX_SPEED && (!backwards || clip.media !== undefined)) {
    clip.in = backwards ? Math.max(0, length - leadOf(project, clip) - first) : first;
    clip.speed = tidySpeed(span, clip.duration, length - clip.in);
    if (backwards) {
      turnMarkers(clip, length);
      (clip.components as AnyComponent[]).push({ type: "reverse" });
    }
    // Rounding a clip-long span can end a flick past the source.
    while (clip.in > 0 && clip.in + sourceSpan(clip as Clip) > length) clip.in--;
    return;
  }
  clip.speed = 1;
  clip.in = Math.min(first, last);
  if (clip.in + clip.duration <= length) return;
  clip.in = Math.max(0, length - clip.duration);
  if (clip.duration <= length) return;
  // The whole file is shorter than the clip: slower, or a still when even that does not reach.
  const slow = Math.floor((length / clip.duration) * 1e6) / 1e6;
  if (slow >= MIN_SPEED) clip.speed = slow;
  else {
    clip.in = Math.min(first, length - 1);
    clip.speed = 0;
  }
}

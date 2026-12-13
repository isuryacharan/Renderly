// Footage played backwards, and how the pictures between two source frames are made (version 31,
// S9.5, decision 0052).
//
// A reversed clip holds a `reverse` component and keeps its `in` (and its clip markers) in
// *reversed source time*: `media.duration - source time`. Counted that way a file played backwards
// is a file like any other, so trims, splits, speeds, curves, transitions and the rule that a clip
// stays inside its source need no second set of rules. Only what reads a real file (the decoders)
// or shows real source times (thumbnails, waveforms) turns it back, with `reversedSource`.

import type { Clip, Project } from "./schema";

type AnyComponent = Record<string, unknown>;

/** How a clip makes a picture for a time between two source frames. */
export const INTERPOLATIONS = ["nearest", "blend", "flow"] as const;
export type Interpolation = (typeof INTERPOLATIONS)[number];

export interface Retime {
  interpolation: Interpolation;
  /** Shutter of the footage motion blur, in degrees of an output frame; 0 is off. */
  shutter: number;
}

/** A clip's frame interpolation and footage blur (its `retime` component), or undefined for none. */
export function retimeOf(clip: Pick<Clip, "components">): Retime | undefined {
  const c = (clip.components as AnyComponent[]).find((x) => x["type"] === "retime");
  if (!c) return undefined;
  const interpolation = c["interpolation"] as Interpolation;
  const shutter = Number(c["shutter"] ?? 0);
  return interpolation === "nearest" && !(shutter > 0) ? undefined : { interpolation, shutter };
}

/** Whether a clip plays its media backwards. */
export const isReversed = (clip: Pick<Clip, "components">): boolean =>
  (clip.components as AnyComponent[]).some((c) => c["type"] === "reverse");

/**
 * The media duration a reversed clip's times count back from (`reversedSource`), or undefined for a
 * clip that plays forwards.
 */
export function reversedFrom(
  project: Pick<Project, "media">,
  clip: Pick<Clip, "components" | "media">,
): number | undefined {
  if (clip.media === undefined || !isReversed(clip)) return undefined;
  return project.media.find((m) => m.id === clip.media)?.duration;
}

/** Real source time of reversed source time `t` in a file `duration` long, and the other way. */
export const reversedSource = (duration: number, t: number) => duration - t;

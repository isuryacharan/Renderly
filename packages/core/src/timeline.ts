// Timeline rules shared by the editing commands, and read-only queries on sequences.
//
// Rules every track keeps (checked by `checkTimeline`):
// - clips are sorted by start and never overlap;
// - every start and duration is a whole number of sequence frames, and a clip is at least one
//   frame long;
// - a clip never reads outside its media file. A compound clip may run past the end of its
//   sequence when that sequence gets shorter (an edit inside it); the rest plays as empty, like a
//   gap. Trims and new clips still stop at the sequence's end;
// - a magnetic track has no gaps: its first clip starts at 0 and each clip starts where the
//   previous one ends.

import type { Clip, MediaItem, Project, Sequence, Track } from "./schema";
import { flicksPerFrame } from "./time";
import { isRemapped, remapOf, remapTimes, remapTiming } from "./remap";
import { clipOffset, sourceOffset, type ClipTiming, type CurvePoint } from "./timemap";

export const clipEnd = (clip: Pick<Clip, "start" | "duration">) => clip.start + clip.duration;

/** Source time a clip covers: its duration times its speed. */
export const sourceSpan = (clip: Pick<Clip, "duration" | "speed">) =>
  Math.round(clip.duration * clip.speed);

type SourceFields = Pick<Clip, "media" | "sequence"> & {
  sticker?: unknown;
  components?: readonly unknown[];
};

/**
 * A generator clip (version 36, S12.1): its picture comes from a pack's generator item, named by
 * its `generator` component; on a video track. It has a source time of its own (from `in`, as a
 * sticker's), so trims and splits carry its movement on.
 */
export const isGenerator = (clip: { components?: readonly unknown[] }) =>
  (clip.components ?? []).some((c) => (c as { type?: unknown }).type === "generator");

/**
 * A clip that reads no source: an adjustment layer, a text or a shape. Nothing limits how far it is
 * trimmed or how long it lasts.
 */
export const isSourceless = (clip: SourceFields) =>
  clip.media === undefined &&
  clip.sequence === undefined &&
  clip.sticker === undefined &&
  !isGenerator(clip);

/** A text clip (version 13): no source, a `text` component, on a text track. */
export const isText = (clip: SourceFields) =>
  isSourceless(clip) &&
  (clip.components ?? []).some((c) => (c as { type?: unknown }).type === "text");

/** A null (version 27, S7.3): no source, a `null` component, on an effect track. */
export const isNull = (clip: SourceFields) =>
  isSourceless(clip) &&
  (clip.components ?? []).some((c) => (c as { type?: unknown }).type === "null");

/** A camera (version 29, S7.4): no source, a `camera` component, on an effect track. */
export const isCamera = (clip: SourceFields) =>
  isSourceless(clip) &&
  (clip.components ?? []).some((c) => (c as { type?: unknown }).type === "camera");

/** A shape (version 37, S10.3): no source, a `shape` component, on a video track. */
export const isShape = (clip: SourceFields) =>
  isSourceless(clip) &&
  (clip.components ?? []).some((c) => (c as { type?: unknown }).type === "shape");

/** An adjustment layer: a clip with no source, no text, shape, null or camera, on an effect track (version 6). */
export const isAdjustment = (clip: SourceFields) =>
  isSourceless(clip) && !isText(clip) && !isShape(clip) && !isNull(clip) && !isCamera(clip);

/** A sticker clip (version 12): shows a pack's sticker item. */
export const isSticker = (clip: { sticker?: unknown }) => clip.sticker !== undefined;

/**
 * How much source a sticker or a generator has: none ends, so trims and new clips are held
 * back only by this, a day of source time, far past any timeline.
 */
export const STICKER_SPAN = 24 * 3600 * 705_600_000;

/** A clip's speed curve (its `speed` component's), when it has one. */
export function speedCurveOf(clip: Pick<Clip, "components">): CurvePoint[] | undefined {
  const speed = (clip.components as { type: string; curve?: CurvePoint[] }[]).find(
    (c) => c.type === "speed",
  );
  return speed?.curve;
}

/**
 * How a clip's time runs (timemap.ts). A freeze frame has a span of 0. A remapped clip's (S9.6)
 * is its map, whose time may turn: it has no inverse, and its span is no measure of its source.
 */
export function clipTiming(clip: Pick<Clip, "duration" | "speed" | "components">): ClipTiming {
  const remap = remapOf(clip);
  if (remap) return remapTiming(remap, clip.duration);
  const curve = clip.speed > 0 ? speedCurveOf(clip) : undefined;
  return { duration: clip.duration, span: sourceSpan(clip), ...(curve ? { curve } : {}) };
}

/** Source flicks from a clip's `in` at clip time `t` (from its start), rounded. */
export const sourceAt = (clip: Pick<Clip, "duration" | "speed" | "components">, t: number) =>
  Math.round(sourceOffset(clipTiming(clip), t));

/** The end of the last clip on any track; 0 when the sequence is empty. */
export function sequenceDuration(sequence: Sequence): number {
  let end = 0;
  for (const track of sequence.tracks) {
    const last = track.clips[track.clips.length - 1];
    if (last) end = Math.max(end, clipEnd(last));
  }
  return end;
}

/** How long a new clip of an image lasts (an animated one at least one loop). */
export const IMAGE_DURATION = 5 * 705_600_000;

/** Whether a media item is an image (version 33): still, or animated and looping. */
export const isImage = (item: { image?: unknown } | undefined) => item?.image !== undefined;

/** Whether a media item has something to see: a video or an image. */
export const hasPicture = (item: { image?: unknown; video?: unknown } | undefined) =>
  item?.video !== undefined || isImage(item);

/** The size a media item's picture is shown at (a video's rotation applied); none for sound. */
export function shownSize(
  item: Pick<MediaItem, "image" | "video"> | undefined,
): { width: number; height: number } | undefined {
  if (item?.image) return { width: item.image.width, height: item.image.height };
  const video = item?.video;
  if (!video) return undefined;
  return video.rotation % 180 === 0
    ? { width: video.width, height: video.height }
    : { width: video.height, height: video.width };
}

/** The image a clip shows, or undefined for any other clip. */
export const imageOf = (
  project: Pick<Project, "media">,
  clip: Pick<Clip, "media">,
): MediaItem["image"] =>
  clip.media === undefined ? undefined : project.media.find((m) => m.id === clip.media)?.image;

/** Whether a clip shows a still image: every moment of it is the same picture. */
export const isStill = (project: Pick<Project, "media">, clip: Pick<Clip, "media">) => {
  const image = imageOf(project, clip);
  return image !== undefined && image.animation === undefined;
};

/** Length of what a clip plays from: a media item's duration, or a nested sequence's. */
export function sourceDuration(
  project: Project,
  clip: Pick<Clip, "media" | "sequence"> & { sticker?: unknown; components?: readonly unknown[] },
): number {
  if (clip.sticker !== undefined || isGenerator(clip)) return STICKER_SPAN;
  if (clip.media !== undefined) {
    const media = project.media.find((m) => m.id === clip.media);
    // An image never ends: a still shows the same picture, an animated one loops.
    if (isImage(media)) return STICKER_SPAN;
    return media ? media.duration : 0;
  }
  const sequence = project.sequences.find((s) => s.id === clip.sequence);
  return sequence ? sequenceDuration(sequence) : 0;
}

export interface ClipRef {
  track: Track;
  clip: Clip;
}

/** Clips overlapping [from, to), optionally on some tracks only, in track then time order. */
export function clipsInRange(
  sequence: Sequence,
  from: number,
  to: number,
  trackIds?: readonly string[],
): ClipRef[] {
  const found: ClipRef[] = [];
  for (const track of sequence.tracks) {
    if (trackIds && !trackIds.includes(track.id)) continue;
    for (const clip of track.clips) {
      if (clip.start < to && clipEnd(clip) > from) found.push({ track, clip });
    }
  }
  return found;
}

/** The clip playing at time `t` on a track: start ≤ t < end. */
export function clipAt(track: Track, t: number): Clip | undefined {
  return track.clips.find((clip) => clip.start <= t && t < clipEnd(clip));
}

/**
 * Times an edit can snap to: 0, every clip start and end, and every marker, sorted and unique.
 * Clips in `exclude` (the ones being dragged) do not count; `extra` adds times such as the
 * playhead.
 */
export function snapTargets(
  sequence: Sequence,
  options: { exclude?: readonly string[]; extra?: readonly number[] } = {},
): number[] {
  const exclude = new Set(options.exclude);
  const times = new Set<number>([0, ...(options.extra ?? [])]);
  for (const track of sequence.tracks) {
    for (const clip of track.clips) {
      if (exclude.has(clip.id)) continue;
      times.add(clip.start);
      times.add(clipEnd(clip));
      for (const { time } of clipMarkerTimes(clip)) times.add(time);
    }
  }
  for (const marker of sequence.markers) times.add(marker.t);
  return [...times].sort((a, b) => a - b);
}

type ClipMarker = NonNullable<Clip["markers"]>[number];

/**
 * Where a clip's markers (version 20, S5.5; kept on its source time) fall on the timeline: the
 * ones inside the source the clip plays, each with its timeline time, in order.
 */
export function clipMarkerTimes(
  clip: Pick<Clip, "start" | "duration" | "in" | "speed" | "components" | "markers">,
): { marker: ClipMarker; time: number }[] {
  if (!clip.markers?.length) return [];
  const remap = remapOf(clip);
  if (remap)
    // Once for every time the clip comes to the marker's moment, in timeline order.
    return clip.markers
      .flatMap((marker) =>
        remapTimes(remap, clip.duration, marker.t).map((t) => ({ marker, time: clip.start + t })),
      )
      .sort((a, b) => a.time - b.time);
  const timing = clipTiming(clip);
  const out: { marker: ClipMarker; time: number }[] = [];
  for (const marker of clip.markers) {
    const s = marker.t - clip.in;
    if (s < 0 || s > timing.span) continue;
    // A freeze frame shows only its one moment, at its start.
    const local = timing.span === 0 ? 0 : clipOffset(timing, s);
    out.push({ marker, time: clip.start + Math.min(clip.duration, Math.round(local)) });
  }
  return out;
}

/** The target nearest to `t` within `tolerance`, or `t` itself. */
export function snapTo(targets: readonly number[], t: number, tolerance: number): number {
  let best = t;
  let distance = tolerance;
  for (const target of targets) {
    const d = Math.abs(target - t);
    if (d <= distance) {
      best = target;
      distance = d;
    }
  }
  return best;
}

/** Every broken timeline rule in the project, as readable messages. Empty means valid. */
export function checkTimeline(project: Project): string[] {
  const problems: string[] = [];
  for (const sequence of project.sequences) {
    const frame = flicksPerFrame(sequence.fps);
    for (const track of sequence.tracks) {
      let previousEnd = 0;
      for (const clip of track.clips) {
        const where = `clip ${clip.id} on track ${track.id}`;
        if (clip.duration < frame) problems.push(`${where} is shorter than one frame`);
        if (clip.start % frame !== 0 || clip.duration % frame !== 0)
          problems.push(`${where} is off the frame grid`);
        if (clip.start < previousEnd) problems.push(`${where} overlaps the clip before it`);
        if (track.magnetic && clip.start !== previousEnd)
          problems.push(`${where} leaves a gap on a magnetic track`);
        const pastEnd =
          clip.media !== undefined &&
          !isRemapped(clip) &&
          clip.in + sourceSpan(clip) > sourceDuration(project, clip);
        if (clip.in < 0 || pastEnd) problems.push(`${where} reads outside its source`);
        previousEnd = clipEnd(clip);
      }
    }
  }
  return problems;
}

// Opening a compound clip and going back (S7.2, decision 0041). Which sequence is open is view
// state: `view.sequence` is the one on screen and `view.nest` the way back, outermost first. These
// are pure functions from a project and a view to the change to make; the actions, the breadcrumb
// and the editor frame apply them.

import {
  clipEnd,
  clipTiming,
  flicksPerFrame,
  remapOf,
  remapTimes,
  sourceOffset,
  type Clip,
  type NestLevel,
  type Project,
  type Sequence,
  type Track,
  type ViewState,
} from "@renderly/core";

type View = Pick<ViewState, "sequence" | "nest" | "playhead" | "zoom" | "scroll" | "source">;

const sequenceById = (project: Project, id: string | null) =>
  project.sequences.find((s) => s.id === id);

export const findClip = (sequence: Sequence | undefined, id: string): Clip | undefined => {
  for (const track of sequence?.tracks ?? []) {
    const clip = track.clips.find((c) => c.id === id);
    if (clip) return clip;
  }
  return undefined;
};

export const trackOf = (sequence: Sequence, clip: string): Track | undefined =>
  sequence.tracks.find((track) => track.clips.some((c) => c.id === clip));

const clamp = (t: number, from: number, to: number) => Math.min(Math.max(t, from), to);

/** The nested sequence's time a compound clip shows at `t` of its parent, on a nested frame. */
export function timeInside(clip: Clip, nested: Sequence, t: number): number {
  const frame = flicksPerFrame(nested.fps);
  const last = Math.max(clip.start, clipEnd(clip) - 1);
  const inside = clip.in + sourceOffset(clipTiming(clip), clamp(t, clip.start, last) - clip.start);
  return Math.max(0, Math.round(inside / frame) * frame);
}

/**
 * The parent's time at which a compound clip shows `n`, inside the clip; null for a still. A
 * remapped one (S9.6) can show it several times, or never (null): the time nearest to `near`.
 */
export function timeOutside(
  clip: Clip,
  parent: Sequence,
  n: number,
  near = clip.start,
): number | null {
  if (clip.speed === 0) return null;
  const frame = flicksPerFrame(parent.fps);
  const remap = remapOf(clip);
  const away = (t: number) => Math.abs(clip.start + t - near);
  const local = remap
    ? remapTimes(remap, clip.duration, n).sort((a, b) => away(a) - away(b))[0]
    : (n - clip.in) / clip.speed;
  if (local === undefined) return null;
  const t = Math.round((clip.start + local) / frame) * frame;
  return clamp(t, clip.start, Math.max(clip.start, clipEnd(clip) - frame));
}

/** The project's main sequence, whichever is open. */
export const mainSequenceId = (project: Project, view: Pick<ViewState, "sequence" | "nest">) =>
  view.nest[0]?.sequence ?? view.sequence ?? project.sequences[0]?.id ?? null;

/** The view after opening compound clip `id` of the sequence on screen; null when it is not one. */
export function openCompound(project: Project, view: View, id: string): Partial<ViewState> | null {
  const parent = sequenceById(project, view.sequence);
  const clip = findClip(parent, id);
  const nested = sequenceById(project, clip?.sequence ?? null);
  if (!parent || !clip || !nested) return null;
  // A library item shown in the viewer keeps the sequence's own playhead aside.
  const playhead = view.source ? view.source.resume : view.playhead;
  const entered = timeInside(clip, nested, playhead);
  return {
    sequence: nested.id,
    nest: [
      ...view.nest,
      { sequence: parent.id, clip: id, playhead, zoom: view.zoom, scroll: view.scroll, entered },
    ],
    playhead: entered,
    scroll: { t: 0, y: 0 },
    selection: [],
    source: null,
    peek: null,
  };
}

/** The playhead of level `depth` (0 is the main sequence) for the nested playhead on screen. */
export function playheadAt(project: Project, view: View, depth: number): number {
  let t = view.source ? view.source.resume : view.playhead;
  for (let i = view.nest.length - 1; i >= depth; i--) {
    const level = view.nest[i] as NestLevel;
    const parent = sequenceById(project, level.sequence);
    const clip = findClip(parent, level.clip);
    const out =
      parent && clip && t !== level.entered ? timeOutside(clip, parent, t, level.playhead) : null;
    t = out ?? level.playhead;
  }
  return t;
}

/** The view after going back to level `depth` (0 is the main sequence); null when already there. */
export function leaveTo(project: Project, view: View, depth: number): Partial<ViewState> | null {
  const level = view.nest[depth];
  if (!level) return null;
  return {
    sequence: level.sequence,
    nest: view.nest.slice(0, depth),
    playhead: playheadAt(project, view, depth),
    zoom: level.zoom,
    scroll: level.scroll,
    selection: [level.clip],
    source: null,
    peek: null,
  };
}

/**
 * The change that brings the view back when the open sequence, or a compound clip on the way to
 * it, is gone (deleted, undone, loaded from disk); null when the way back still holds.
 */
export function settleNest(project: Project, view: View): Partial<ViewState> | null {
  for (let i = 0; i < view.nest.length; i++) {
    const level = view.nest[i] as NestLevel;
    const parent = sequenceById(project, level.sequence);
    if (!parent) break;
    const child = view.nest[i + 1]?.sequence ?? view.sequence;
    if (findClip(parent, level.clip)?.sequence === child && sequenceById(project, child)) continue;
    return {
      sequence: parent.id,
      nest: view.nest.slice(0, i),
      playhead: level.playhead,
      zoom: level.zoom,
      scroll: level.scroll,
      selection: [],
      source: null,
      peek: null,
    };
  }
  const held = view.nest.every((level) => sequenceById(project, level.sequence));
  if (held && sequenceById(project, view.sequence)) return null;
  const main = project.sequences[0];
  return {
    sequence: main?.id ?? null,
    nest: [],
    playhead: 0,
    selection: [],
    source: null,
    peek: null,
  };
}

/** The open sequences by name, outermost first: the breadcrumb. */
export const crumbs = (project: Project, view: Pick<ViewState, "sequence" | "nest">) =>
  [...view.nest.map((level) => level.sequence), view.sequence].map((id) => ({
    id: id ?? "",
    name: sequenceById(project, id)?.name ?? "",
  }));

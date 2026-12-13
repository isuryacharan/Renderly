// Putting library effects on clips (S3.4): which clips an effect can go on, the clips each way of
// applying one aims at, and the commands. Every change goes through `effect.add` (and, for a drop
// on an empty stretch of an effect track, `clip.add` for a new adjustment layer, in one undo step).

import {
  createId,
  flicksPerFrame,
  FLICKS_PER_SECOND,
  isCamera,
  isGenerator,
  isShape,
  type Clip,
  type ProjectStore,
  type Sequence,
  type Track,
  type ViewStore,
} from "@renderly/core";
import { isLutKey } from "../luts/apply";
import { effectLibrary } from "./library";
import { libraryPrefs } from "./prefs";

/** A clip an effect can go on: a picture clip, or an adjustment layer, on an unlocked track. */
export const takesEffects = (track: Track, clip: Clip) =>
  !track.locked &&
  ((track.kind === "video" &&
    (clip.media !== undefined ||
      clip.sticker !== undefined ||
      isGenerator(clip) ||
      isShape(clip))) ||
    (track.kind === "effect" &&
      clip.media === undefined &&
      clip.sequence === undefined &&
      !isCamera(clip)));

export function currentSequence(store: ProjectStore, view: ViewStore): Sequence | undefined {
  const id = view.get().sequence;
  return store.project.sequences.find((s) => s.id === id) ?? store.project.sequences[0];
}

/** The selected clips that can take an effect: what a click on a library item applies to. */
export function selectedTargets(store: ProjectStore, view: ViewStore): string[] {
  const selected = new Set(view.get().selection);
  return (currentSequence(store, view)?.tracks ?? []).flatMap((track) =>
    track.clips
      .filter((clip) => selected.has(clip.id) && takesEffects(track, clip))
      .map((c) => c.id),
  );
}

/** The selected clips a preset applies to: those that take effects, and cameras (camera moves). */
export function presetTargets(store: ProjectStore, view: ViewStore): string[] {
  const selected = new Set(view.get().selection);
  return (currentSequence(store, view)?.tracks ?? []).flatMap((track) =>
    track.clips
      .filter(
        (clip) =>
          selected.has(clip.id) && (takesEffects(track, clip) || (!track.locked && isCamera(clip))),
      )
      .map((c) => c.id),
  );
}

/**
 * The clip under the playhead on the selected track (a selected track, or the track of a selected
 * clip), else the top clip under the playhead that can take an effect: what "+" aims at.
 */
export function playheadTarget(store: ProjectStore, view: ViewStore): string | null {
  const sequence = currentSequence(store, view);
  if (!sequence) return null;
  const { playhead, selection } = view.get();
  const selected = new Set(selection);
  const under = (track: Track) =>
    track.clips.find(
      (c) => c.start <= playhead && playhead < c.start + c.duration && takesEffects(track, c),
    );
  const chosen = sequence.tracks.filter(
    (track) => selected.has(track.id) || track.clips.some((c) => selected.has(c.id)),
  );
  for (const track of chosen) {
    const clip = under(track);
    if (clip) return clip.id;
  }
  // Tracks draw bottom first: the top one is the last.
  for (const track of [...sequence.tracks].reverse()) {
    if (track.hidden) continue;
    const clip = under(track);
    if (clip) return clip.id;
  }
  return null;
}

/** The clip the hover preview shows an item on: the selected one, else the one "+" aims at. */
export function previewTarget(store: ProjectStore, view: ViewStore): string | null {
  return selectedTargets(store, view)[0] ?? playheadTarget(store, view);
}

export type ApplyResult = { ok: true } | { ok: false; message: string };

/**
 * Set by the library's LUTs tab while it is mounted: puts a LUT tile's key on clips (a LUT tile
 * dropped on a clip in the timeline arrives here, through `applyEffect`). It reports its own
 * failures, since a filter new to the project is written into its folder first.
 */
let lutApplier: ((key: string, clips: readonly string[]) => void) | null = null;
export function setLutApplier(apply: ((key: string, clips: readonly string[]) => void) | null) {
  lutApplier = apply;
}

/** Adds the item `key` to `clips` (one undo step), and counts it as recently used. */
export function applyEffect(
  store: ProjectStore,
  key: string,
  clips: readonly string[],
): ApplyResult {
  if (isLutKey(key)) {
    if (!lutApplier) return { ok: false, message: "LUTs cannot be applied here." };
    if (clips.length === 0) return { ok: false, message: "Select a clip to put the LUT on." };
    lutApplier(key, clips);
    return { ok: true };
  }
  // The index says all an effect use names, so it goes on before its pack is here: the project
  // using it is what fetches the pack (ProjectPacks), once, and the clip draws it from then on.
  const item = effectLibrary.info(key);
  if (!item) return { ok: false, message: "That effect is not in the library." };
  if (clips.length === 0) return { ok: false, message: "Select a clip to put the effect on." };
  const result = store.dispatch({
    type: "effect.add",
    payload: {
      clips: [...clips],
      id: createId(),
      pack: item.pack,
      item: item.item,
      version: item.version,
      ...(item.pack.startsWith("builtin.") ? {} : { hash: item.hash }),
    },
  });
  if (!result.ok) return { ok: false, message: result.error.message };
  libraryPrefs.used(key);
  return { ok: true };
}

/**
 * A drop on an empty stretch of an effect track: a new adjustment layer there (five seconds, or up
 * to the next clip) with the effect on it, in one undo step. Returns the new clip's id.
 */
export function applyOnNewAdjustment(
  store: ProjectStore,
  sequence: Sequence,
  trackId: string,
  time: number,
  key: string,
): { ok: true; clip: string } | { ok: false; message: string } {
  if (isLutKey(key)) return { ok: false, message: "Drop a LUT on a clip or an adjustment layer." };
  const track = sequence.tracks.find((t) => t.id === trackId);
  if (!track || track.kind !== "effect" || track.locked)
    return { ok: false, message: "Drop effects on a clip or on an effect track." };
  const frame = flicksPerFrame(sequence.fps);
  const start = Math.max(0, Math.round(time / frame) * frame);
  const next = track.clips.find((c) => c.start >= start);
  if (track.clips.some((c) => c.start <= start && start < c.start + c.duration))
    return { ok: false, message: "That place on the track already has a clip." };
  const end = Math.min(start + 5 * FLICKS_PER_SECOND, next?.start ?? Infinity);
  const duration = Math.floor((end - start) / frame) * frame;
  if (duration < frame) return { ok: false, message: "There is no room for a clip there." };
  const id = createId();
  let failure: string | null = null;
  const ok = store.transaction("Add adjustment layer with effect", () => {
    const added = store.dispatch({
      type: "clip.add",
      payload: { track: trackId, clips: [{ id, start, duration }] },
    });
    if (!added.ok) return ((failure = added.error.message), false);
    const result = applyEffect(store, key, [id]);
    if (!result.ok) failure = result.message;
    return result.ok;
  });
  return ok ? { ok: true, clip: id } : { ok: false, message: failure ?? "Could not add it." };
}

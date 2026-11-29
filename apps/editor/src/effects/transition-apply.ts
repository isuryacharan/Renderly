// Putting library transitions on cuts (the Transitions tab, owner's request of 2026-11-30). A
// transition lives on the outgoing clip of a cut (`transitionOut`, S3.3), so applying one names
// clips: a click aims at the cuts at the end of the selected clips, "+" at the cut nearest the
// playhead. Every change goes through `transition.add` (one undo step; it replaces a transition
// the cut already has).

import {
  clipEnd,
  type ProjectStore,
  type Sequence,
  type Track,
  type ViewStore,
} from "@renderly/core";
import { transitionFields } from "../actions/transition-actions";
import { currentSequence } from "./apply";
import { libraryPrefs } from "./prefs";

/** The clips of `track` a transition can follow: picture clips another picture clip starts at. */
function cutsOn(track: Track): { clip: string; at: number }[] {
  if (track.kind !== "video" || track.locked) return [];
  return track.clips.flatMap((c, i) => {
    const next = track.clips[i + 1];
    const end = clipEnd(c);
    return c.media !== undefined && next?.media !== undefined && next.start === end
      ? [{ clip: c.id, at: end }]
      : [];
  });
}

/** The selected clips another picture clip directly follows: what a click on a tile aims at. */
export function selectedCutClips(sequence: Sequence | undefined, selection: readonly string[]) {
  const selected = new Set(selection);
  return (sequence?.tracks ?? []).flatMap((t) =>
    cutsOn(t)
      .filter((c) => selected.has(c.clip))
      .map((c) => c.clip),
  );
}

/**
 * The outgoing clip of the cut nearest `playhead`: on the selected tracks (a selected track, or
 * the track of a selected clip) when they have cuts, else on any unlocked video track (the top
 * track wins a tie). Null when the sequence has no cut.
 */
export function cutNearest(
  sequence: Sequence | undefined,
  playhead: number,
  selection: readonly string[] = [],
): string | null {
  if (!sequence) return null;
  const selected = new Set(selection);
  const chosen = sequence.tracks.filter(
    (t) => selected.has(t.id) || t.clips.some((c) => selected.has(c.id)),
  );
  const pick = (tracks: readonly Track[]) => {
    let best: { clip: string; distance: number } | null = null;
    // Tracks draw bottom first: going from the top, a later cut only wins when strictly nearer.
    for (const track of [...tracks].reverse())
      for (const cut of cutsOn(track)) {
        const distance = Math.abs(cut.at - playhead);
        if (!best || distance < best.distance) best = { clip: cut.clip, distance };
      }
    return best?.clip ?? null;
  };
  return pick(chosen) ?? pick(sequence.tracks);
}

export type TransitionApplyResult = { ok: true } | { ok: false; message: string };

/** Puts the library transition `key` on the cuts after `clips` (one undo step). */
export function applyTransition(
  store: ProjectStore,
  key: string,
  clips: readonly string[],
): TransitionApplyResult {
  const fields = transitionFields(key);
  if (!fields) return { ok: false, message: "That transition is not in the library." };
  if (clips.length === 0)
    return { ok: false, message: "Select a clip that another clip follows to add a transition." };
  const result = store.dispatch({
    type: "transition.add",
    payload: { clips: [...clips], ...fields },
  });
  if (!result.ok) return { ok: false, message: result.error.message };
  libraryPrefs.used(key);
  return { ok: true };
}

/** The clips a click on a transition tile aims at. */
export const transitionClickTargets = (store: ProjectStore, view: ViewStore) =>
  selectedCutClips(currentSequence(store, view), view.get().selection);

/** The clip "+" on a transition tile aims at. */
export const transitionPlayheadTarget = (store: ProjectStore, view: ViewStore) =>
  cutNearest(currentSequence(store, view), view.get().playhead, view.get().selection);

// Track reordering (owner's request, 2026-12-11): where a dragged track header would land, and
// the place a "Move track up/down" step gives, both as `track.move`'s `to` (the place in the
// track's group, in `sequence.tracks` order). Pure, so the rules are unit-tested.

import type { Sequence, Track } from "@renderly/core";
import type { Row } from "./geometry";

const isAudio = (track: Pick<Track, "kind">) => track.kind === "audio";

/** A drop while dragging a header: `to` for `track.move`, the line's content y, and whether it moves. */
export interface TrackDrop {
  to: number;
  /** Content y (rows, scroll included) of the boundary the track would go to. */
  lineY: number;
  moves: boolean;
}

/**
 * The drop for track `trackId` with the pointer at content y. Only the track's own group counts,
 * so a pointer over the other group (or past either end) is held at that group's nearest edge.
 */
export function trackDrop(rows: readonly Row[], trackId: string, y: number): TrackDrop | null {
  const dragged = rows.find((r) => r.track.id === trackId);
  if (!dragged) return null;
  const group = rows.filter((r) => isAudio(r.track) === isAudio(dragged.track));
  // The boundary before display row k: past the middles of rows 0..k-1.
  const slot = group.filter((r) => y >= r.y + r.height / 2).length;
  const from = group.indexOf(dragged);
  const last = group[group.length - 1] as Row;
  const lineY = slot < group.length ? (group[slot] as Row).y : last.y + last.height + 1;
  const place = slot > from ? slot - 1 : slot; // display place once the track is taken out
  // Pictures show the highest index on top, sound in index order.
  const to = isAudio(dragged.track) ? place : group.length - 1 - place;
  return { to, lineY, moves: place !== from };
}

/**
 * `to` for moving tracks one place up or down on screen, as a block in their own order, or null
 * when they are not in one group or the block is already against that edge.
 */
export function stepTracks(
  sequence: Pick<Sequence, "tracks">,
  ids: readonly string[],
  direction: "up" | "down",
): number | null {
  const chosen = sequence.tracks.filter((t) => ids.includes(t.id));
  const first = chosen[0];
  if (!first || chosen.some((t) => isAudio(t) !== isAudio(first))) return null;
  const group = sequence.tracks.filter((t) => isAudio(t) === isAudio(first));
  const places = chosen.map((t) => group.indexOf(t));
  const lowest = Math.min(...places);
  const highest = Math.max(...places);
  const room = group.length - chosen.length; // the largest `to`
  // Up on screen is a higher index for pictures and a lower one for sound.
  const higher = isAudio(first) ? direction === "down" : direction === "up";
  const to = higher ? Math.min(room, highest - chosen.length + 2) : Math.max(0, lowest - 1);
  const together = highest - lowest + 1 === chosen.length;
  return together && to === lowest ? null : to;
}

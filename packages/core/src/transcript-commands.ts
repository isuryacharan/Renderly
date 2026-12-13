// Editing by the transcript (S11.5, decision 0060): taking stretches of time out of a sequence
// because the words spoken there were deleted, and bringing deleted words back.
//
// - `words.remove` takes timeline ranges out of the whole sequence and closes the space, so
//   everything after keeps its place against the speech: linked sound and captions, a second
//   camera, another speaker. Clips that only lie under or over the speech (titles and adjustment
//   layers without keys, and the clips named in `keep`, a music bed) play on through the cut and
//   end earlier instead of jumping.
// - `words.restore` opens the space again and lengthens the clip beside the cut over footage it
//   no longer shows. Where that closes a cut made before, the two halves become one clip again.
//
// Nothing about deleted words is stored: the clips' source ranges say what plays, the transcript
// belongs to the media, and what it holds that no clip plays is what was removed (transcript.ts).
//
// Locked tracks stay as they are. A clip linked to one on a locked track cannot move away from
// it, so such an edit is refused.

import type { Draft } from "immer";
import { z } from "./zod";
import { captionsOf } from "./captions";
import { CommandError, defineCommand } from "./commands";
import { join, joinProblem } from "./editing-commands";
import { repointReferences } from "./references";
import { Flicks, Id, type Clip, type Project } from "./schema";
import { flicksPerFrame } from "./time";
import { pack, recut, splitAt, trimStartTo } from "./timeline-commands";
import { clipOffset, sourceOffset } from "./timemap";
import {
  clipEnd,
  clipTiming,
  isSourceless,
  sourceDuration,
  sourceSpan,
  speedCurveOf,
} from "./timeline";

type DProject = Draft<Project>;
type DSequence = DProject["sequences"][number];
type DTrack = DSequence["tracks"][number];
type DClip = Draft<Clip>;

const components = (clip: DClip) => clip.components as Record<string, unknown>[];
const groupOf = (clip: DClip) =>
  components(clip).find((c) => c["type"] === "link")?.["group"] as string | undefined;
const animated = (clip: DClip) =>
  components(clip).some(
    (c) =>
      Object.keys((c["keys"] as object | undefined) ?? {}).length > 0 ||
      Object.keys((c["exprs"] as object | undefined) ?? {}).length > 0,
  );

/**
 * Whether a clip plays on through a cut, losing its end instead of the stretch: a title or an
 * adjustment layer, or a clip the caller keeps whole. Never a caption or a linked clip, whose
 * times belong to the speech, nor a clip with keys, which would run late after the cut.
 */
function playsOn(clip: DClip, keep: ReadonlySet<string>): boolean {
  if (groupOf(clip) || animated(clip) || captionsOf(clip as Clip) || speedCurveOf(clip))
    return false;
  return isSourceless(clip) || keep.has(clip.id);
}

function findSequence(project: DProject, id: string): DSequence {
  const sequence = project.sequences.find((s) => s.id === id);
  if (!sequence) throw new CommandError("not-found", `No sequence ${id}`, "sequence");
  return sequence;
}

function findClip(sequence: DSequence, id: string, where: string) {
  for (const track of sequence.tracks) {
    const clip = track.clips.find((c) => c.id === id);
    if (!clip) continue;
    if (track.locked)
      throw new CommandError("rejected", "The words are on a locked track: unlock it first", where);
    return { track, clip };
  }
  throw new CommandError("not-found", `No clip ${id} in the sequence`, where);
}

/** Refuses an edit at `t` that would move a clip away from its partner on a locked track. */
function checkLocked(sequence: DSequence, t: number, where: string): void {
  const held = new Set<string>();
  for (const track of sequence.tracks)
    if (track.locked)
      for (const clip of track.clips) {
        const group = groupOf(clip);
        if (group) held.add(group);
      }
  if (held.size === 0) return;
  for (const track of sequence.tracks)
    if (!track.locked)
      for (const clip of track.clips)
        if (clipEnd(clip) > t && held.has(groupOf(clip) ?? ""))
          throw new CommandError(
            "rejected",
            "A clip here is linked to one on a locked track: unlock that track first",
            where,
          );
}

const setFade = (clip: DClip, side: "in" | "out", value: number) => {
  const fade = components(clip).find((c) => c["type"] === "audioFade");
  if (fade) fade[side] = value;
};

/** Moves the sequence's markers and in and out marks with the time under them. */
function moveMarks(sequence: DSequence, move: (t: number) => number): void {
  for (const marker of sequence.markers) marker.t = move(marker.t);
  sequence.markers.sort((a, b) => a.t - b.t);
  const range = sequence.range;
  if (!range) return;
  if (range.in !== undefined) range.in = move(range.in);
  if (range.out !== undefined) range.out = move(range.out);
  if (range.in !== undefined && range.out !== undefined && range.in >= range.out)
    delete sequence.range;
}

/** Takes [from, to) out of every unlocked track and closes the space. Both are on the grid. */
function takeOut(
  project: DProject,
  sequence: DSequence,
  from: number,
  to: number,
  keep: ReadonlySet<string>,
): void {
  const length = to - from;
  const tracks = sequence.tracks.filter((t) => !t.locked);
  for (const track of tracks)
    for (const clip of [...track.clips]) {
      if (playsOn(clip, keep)) continue;
      const through = clip.start < from && clipEnd(clip) > to;
      if (clip.start < to && to < clipEnd(clip)) {
        const right = splitAt(project, track, clip, to);
        // A fade belongs to the clip's ends, not to the cut.
        if (through) setFade(right, "in", 0);
      }
      if (clip.start < from && from < clipEnd(clip)) {
        const tail = splitAt(project, track, clip, from);
        if (through) setFade(clip, "out", 0);
        // The clip still leads into the one after it.
        const transition = components(tail).find((c) => c["type"] === "transitionOut");
        if (transition) components(clip).push(transition);
      }
    }
  for (const track of tracks) {
    for (const clip of [...track.clips]) {
      const end = clipEnd(clip);
      if (end <= from) continue;
      if (clip.start >= to) clip.start -= length;
      else if (clip.start >= from && end <= to) track.clips.splice(track.clips.indexOf(clip), 1);
      else {
        clip.start = Math.min(clip.start, from);
        clip.duration = Math.max(end - length, from) - clip.start;
      }
    }
    pack(track);
  }
  moveMarks(sequence, (t) => (t <= from ? t : t < to ? from : t - length));
}

const TimeRange = z
  .strictObject({ from: Flicks, to: Flicks })
  .refine((r) => r.from < r.to, "ends before it starts");

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Removes the stretches of time some words were spoken in, from the whole sequence, and closes
 * the space (file comment). `clips` are the clips whose words go: they must be on unlocked tracks.
 */
export const RemoveWords = defineCommand({
  type: "words.remove",
  payload: z.strictObject({
    sequence: Id,
    clips: z.array(Id).min(1),
    /** Timeline time to take out; snapped to the frame grid, overlapping ranges merged. */
    ranges: z.array(TimeRange).min(1),
    /** Unlinked clips that play on through the cuts and lose their end instead (a music bed). */
    keep: z.array(Id).default([]),
    /** How many words go, for the undo history. */
    words: z.int().min(0).optional(),
  }),
  label: ({ words, ranges }) =>
    words ? `Delete ${plural(words, "word")}` : `Remove ${plural(ranges.length, "pause")}`,
  apply: (project, { sequence: sequenceId, clips, ranges, keep }) => {
    const sequence = findSequence(project, sequenceId);
    const frame = flicksPerFrame(sequence.fps);
    const snap = (t: number) => Math.round(t / frame) * frame;
    const merged: { from: number; to: number }[] = [];
    for (const range of [...ranges].sort((a, b) => a.from - b.from)) {
      const [from, to] = [snap(range.from), snap(range.to)];
      if (from >= to) continue;
      const last = merged.at(-1);
      if (last && from <= last.to) last.to = Math.max(last.to, to);
      else merged.push({ from, to });
    }
    const first = merged[0];
    if (!first)
      throw new CommandError("rejected", "The words are shorter than one frame", "ranges");
    clips.forEach((id, i) => {
      const { clip } = findClip(sequence, id, `clips.${i}`);
      if (!merged.some((r) => r.from < clipEnd(clip) && r.to > clip.start))
        throw new CommandError("rejected", "The clip is not at that time", `clips.${i}`);
    });
    checkLocked(sequence, first.from, "clips");
    const kept = new Set(keep);
    for (const { from, to } of merged.reverse()) takeOut(project, sequence, from, to, kept);
  },
});

// --- bringing words back ---

const sameSource = (a: DClip, b: DClip) =>
  a.media === b.media &&
  a.sequence === b.sequence &&
  JSON.stringify(a.sticker) === JSON.stringify(b.sticker);

/** How far a clip's end can move later, over source it does not show yet. */
function roomAfter(project: DProject, clip: DClip): number {
  if (isSourceless(clip) || clip.speed === 0) return Infinity;
  const left = sourceDuration(project as Project, clip) - clip.in;
  return clipOffset(clipTiming(clip), left) - clip.duration;
}

/** How far a clip's start can move earlier. */
function roomBefore(clip: DClip): number {
  if (clip.speed === 0) return Infinity;
  if (isSourceless(clip) && !captionsOf(clip as Clip)) return Infinity;
  return -clipOffset(clipTiming(clip), -clip.in);
}

function lengthen(project: DProject, clip: DClip, by: number): void {
  const duration = clip.duration + by;
  if (speedCurveOf(clip)) {
    const room = sourceDuration(project as Project, clip) - clip.in;
    recut(clip, 0, Math.min(room, Math.round(sourceOffset(clipTiming(clip), duration))), duration);
  }
  clip.duration = duration;
}

/** Rounding a source time at another speed than 1 can be this far off, in flicks. */
const ROUNDING = 2;

/** Makes one clip of the two that meet at `t` when they are continuous footage again. */
function heal(project: DProject, sequence: DSequence, track: DTrack, t: number): void {
  const right = track.clips.find((c) => c.start === t);
  const left = right && track.clips[track.clips.indexOf(right) - 1];
  if (!left || !right || clipEnd(left) !== t) return;
  const was = right.in;
  const expected = left.in + (left.speed === 0 ? 0 : sourceSpan(left));
  if (Math.abs(expected - was) <= ROUNDING) right.in = expected;
  if (joinProblem(project, left, right) !== null) {
    right.in = was;
    return;
  }
  join(track, left, right);
  repointReferences(sequence, right.id, left.id);
}

/**
 * Opens `length` at `t` on every unlocked track but the restored clip's own, whose clip the
 * caller lengthens: linked partners and clips cut at the same place grow back over their own
 * footage, clips running through `t` grow at their end, everything later moves on. Gives the
 * clips that play on through the place.
 */
function openSpace(
  project: DProject,
  sequence: DSequence,
  own: { track: DTrack; clip: DClip },
  t: number,
  length: number,
  side: "after" | "before",
): Set<string> {
  const through = new Set<string>();
  const group = groupOf(own.clip);
  const partner = (clip: DClip) => group !== undefined && groupOf(clip) === group;
  // Clips that run through `t`, and whether each has the footage to grow. Keys after `t` belong to
  // what is there, so an animated clip is cut and its end moves on. Every cut is made before
  // anything moves: a cut can make others (a clip read by a delayed link, decision 0044), whose
  // pieces move on as well.
  const spans = new Map<DTrack, { clip: DClip; room: boolean }>();
  for (const track of sequence.tracks) {
    if (track.locked || track === own.track) continue;
    const clip = track.clips.find((c) => c.start < t && t < clipEnd(c));
    if (clip) spans.set(track, { clip, room: roomAfter(project, clip) >= length });
  }
  for (const [track, { clip, room }] of spans)
    if ((!room || animated(clip)) && clip.start < t && t < clipEnd(clip))
      splitAt(project, track, clip, t);
  for (const track of sequence.tracks) {
    if (track.locked) continue;
    const before = track.clips.find((c) => clipEnd(c) === t);
    const after = track.clips.find((c) => c.start === t);
    const spanned = spans.get(track);
    const later = track.clips.filter((c) => c.start >= t);
    for (const clip of later) clip.start += length;
    if (track === own.track) continue;
    let filled = later.length === 0;
    if (spanned) {
      const clip = before ?? spanned.clip;
      if (clipEnd(clip) > t) through.add(clip.id);
      if (spanned.room) lengthen(project, clip, length);
      filled = spanned.room;
    } else {
      const grows = (clip: DClip) => roomAfter(project, clip) >= length;
      const hidden = // the footage between two halves of one clip, cut at the same place
        before &&
        after &&
        sameSource(before, after) &&
        after.in - (before.in + sourceSpan(before)) >= Math.round(length * before.speed) - ROUNDING;
      if (side === "after" && before && (partner(before) || hidden) && grows(before)) {
        lengthen(project, before, length);
        filled = true;
      } else if (
        side === "before" &&
        after &&
        !(isSourceless(after) && !captionsOf(after as Clip)) &&
        roomBefore(after) >= length
      ) {
        // Clips that start together keep starting together.
        trimStartTo(after, t);
        filled = true;
      } else if (track.magnetic && !filled && before && grows(before)) {
        lengthen(project, before, length);
        filled = true;
      }
    }
    if (track.magnetic && !filled)
      throw new CommandError(
        "rejected",
        "Another magnetic track has nothing to fill the space with: switch its magnet off first",
        "restore",
      );
  }
  moveMarks(sequence, (m) => (m > t ? m + length : m));
  return through;
}

const Restored = z
  .strictObject({
    /** The clip beside the cut. */
    clip: Id,
    /** Where the words go: after the clip's last frame, or before its first. */
    side: z.enum(["after", "before"]),
    /** The clip's source time to bring back (its `in` time), outside what it plays now. */
    from: Flicks,
    to: Flicks,
  })
  .refine((r) => r.from < r.to, "ends before it starts");

/** Brings removed words back (file comment): each entry a stretch of a clip's source beside it. */
export const RestoreWords = defineCommand({
  type: "words.restore",
  payload: z.strictObject({
    sequence: Id,
    restore: z.array(Restored).min(1),
    words: z.int().min(0).optional(),
  }),
  label: ({ words }) => (words ? `Restore ${plural(words, "word")}` : "Restore words"),
  apply: (project, { sequence: sequenceId, restore }) => {
    const sequence = findSequence(project, sequenceId);
    const frame = flicksPerFrame(sequence.fps);
    const snap = (t: number) => Math.round(t / frame) * frame;
    /** Clips joined into the one before them by an earlier entry. */
    const joined = new Map<string, string>();
    restore.forEach((entry, i) => {
      const where = `restore.${i}`;
      const { track, clip } = findClip(sequence, joined.get(entry.clip) ?? entry.clip, where);
      if (clip.media === undefined || clip.speed === 0)
        throw new CommandError("rejected", "The clip plays no speech", where);
      const timing = clipTiming(clip);
      const at = (s: number) => snap(clipOffset(timing, s - clip.in));
      const after = entry.side === "after";
      const t = after ? clipEnd(clip) : clip.start;
      checkLocked(sequence, t - 1, where); // a partner that ends here would stay short
      // How far the clip grows, then the part of that next to the clip that stays out.
      let length = after ? at(entry.to) - clip.duration : -at(entry.from);
      const room = after ? roomAfter(project, clip) : roomBefore(clip);
      while (length > 0 && length > room) length -= frame;
      const skip = Math.max(0, after ? at(entry.from) - clip.duration : -at(entry.to));
      if (length - skip < frame)
        throw new CommandError("rejected", "There is nothing to bring back there", where);
      const through = openSpace(project, sequence, { track, clip }, t, length, entry.side);
      if (after) lengthen(project, clip, length);
      else trimStartTo(clip, t);
      if (skip > 0)
        takeOut(
          project,
          sequence,
          after ? t : t + length - skip,
          after ? t + skip : t + length,
          through,
        );
      const ids = new Set(sequence.tracks.flatMap((tr) => tr.clips.map((c) => c.id)));
      const seam = after ? t + length - skip : t;
      for (const tr of sequence.tracks) {
        if (tr.locked) continue;
        const right = tr.clips.find((c) => c.start === seam);
        const left = right && tr.clips[tr.clips.indexOf(right) - 1];
        const [rightId, leftId] = [right?.id, left?.id];
        heal(project, sequence, tr, seam);
        if (rightId && leftId && !tr.clips.some((c) => c.id === rightId) && ids.has(rightId)) {
          for (const [from, to] of joined) if (to === rightId) joined.set(from, leftId);
          joined.set(rightId, leftId);
        }
      }
      for (const tr of sequence.tracks) if (!tr.locked) pack(tr);
    });
  },
});

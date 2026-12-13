// Generating captions from speech (S4.7, second wave). Recognition runs outside the core (the
// editor's AI worker); the core decides what is heard and places what was heard:
//
// - `captionSources` (a query): which clips of a sequence are transcribed for a scope (the
//   selected clips, the in/out range, or the whole sequence), and which source range of each,
//   in media time. A clip is heard when it is enabled, on an unmuted, unlocked video or audio
//   track, plays its media's sound (the media has sound, the clip's `audio` component is on,
//   it is not a freeze frame) and has no captions yet (no caption clip in its link group
//   overlapping it). Only the source a clip plays is read: its `in` to `in + span` (speed
//   included, a speed curve too), cut to the in/out range when that is the scope.
// - `captions.generate` (a command): the words recognised per clip, in media time, become one
//   caption clip per source clip, linked to it, paginated, in one undo step. Everything it needs
//   is in the payload (new ids included), so it is deterministic and replayable; nothing is
//   dispatched until every recognition finished, so a cancel leaves the project untouched.
//
// Caption tracks: one per speaker track. The clips of each source track go together onto the
// first unlocked caption track of the sequence where none of them overlaps a clip already there
// (existing caption tracks first, in track order, then those this command made); when none fits,
// a new caption track is made (ids from `tracks`, in order) on top. A sequence with one speaker
// track gets one caption track; two tracks talking at the same time get one each.

import { isRemapped } from "./remap";
import { isReversed } from "./reverse";
import type { Draft } from "immer";
import { z } from "./zod";
import { AddCaptions } from "./caption-commands";
import {
  CaptionPaging,
  DEFAULT_PAGING,
  captionsOf,
  isCaptionTrack,
  type CaptionPagingValue,
  type OriginalWordValue,
} from "./captions";
import { CommandError, defineCommand } from "./commands";
import { Flicks, Id, type Clip, type Project, type Sequence, type Track } from "./schema";
import { clipEnd, clipTiming, sourceSpan } from "./timeline";
import { sourceOffset } from "./timemap";

/** Which clips to caption. Ranges are timeline flicks [from, to). */
export type CaptionScope =
  | { kind: "selection"; clips: readonly string[] }
  | { kind: "range"; from: number; to: number }
  | { kind: "sequence" };

/** A clip to transcribe, and the media time it plays. */
export interface CaptionSource {
  clip: string;
  track: string;
  media: string;
  /** The audio stream the clip plays. */
  stream: number;
  /** Media time to transcribe (flicks), start < end. */
  range: { start: number; end: number };
}

export type CaptionSkipReason =
  | "disabled"
  | "muted"
  | "locked"
  | "silent"
  | "offline"
  | "captioned"
  | "freeze"
  | "reversed"
  | "remapped";

export interface CaptionSourcesResult {
  sources: CaptionSource[];
  /** Clips in scope that will not be heard, and why. */
  skipped: { clip: string; reason: CaptionSkipReason }[];
}

type AnyComponent = { type: string } & Record<string, unknown>;
const componentOf = (clip: Pick<Clip, "components">, type: string) =>
  (clip.components as AnyComponent[]).find((c) => c.type === type);
const groupOf = (clip: Pick<Clip, "components">) =>
  componentOf(clip, "link")?.["group"] as string | undefined;

/** Caption clips of a sequence that are linked into `group` and overlap [from, to). */
function captionedIn(sequence: Sequence, group: string | undefined, from: number, to: number) {
  if (!group) return false;
  return sequence.tracks.some(
    (track) =>
      isCaptionTrack(track) &&
      track.clips.some(
        (c) =>
          captionsOf(c) !== undefined && groupOf(c) === group && c.start < to && clipEnd(c) > from,
      ),
  );
}

/**
 * The clips a scope captions and the media time each plays. `available` says whether a media
 * item's file can be read now (offline media is skipped).
 */
export function captionSources(
  project: Project,
  sequenceId: string,
  scope: CaptionScope,
  options: { available?: (media: string) => boolean } = {},
): CaptionSourcesResult {
  const sequence = project.sequences.find((s) => s.id === sequenceId);
  if (!sequence) throw new RangeError(`No sequence ${sequenceId}`);
  const available = options.available ?? (() => true);
  const sources: CaptionSource[] = [];
  const skipped: CaptionSourcesResult["skipped"] = [];
  const selected = scope.kind === "selection" ? new Set(scope.clips) : null;
  for (const track of sequence.tracks) {
    if (track.kind !== "video" && track.kind !== "audio") continue;
    for (const clip of track.clips) {
      if (selected && !selected.has(clip.id)) continue;
      // The part of the clip in scope, in timeline time.
      let from = clip.start;
      let to = clipEnd(clip);
      if (scope.kind === "range") {
        from = Math.max(from, scope.from);
        to = Math.min(to, scope.to);
        if (from >= to) continue;
      }
      if (clip.media === undefined) continue;
      const media = project.media.find((m) => m.id === clip.media);
      const skip = (reason: CaptionSkipReason) => skipped.push({ clip: clip.id, reason });
      const sound = componentOf(clip, "audio");
      if (!clip.enabled) skip("disabled");
      else if (track.muted) skip("muted");
      else if (track.locked) skip("locked");
      else if (!media?.audio || sound?.["enabled"] === false) skip("silent");
      else if (clip.speed === 0) skip("freeze");
      else if (isReversed(clip)) skip("reversed");
      else if (isRemapped(clip)) skip("remapped");
      else if (!available(media.id)) skip("offline");
      else if (captionedIn(sequence, groupOf(clip), clip.start, clipEnd(clip))) skip("captioned");
      else {
        const timing = clipTiming(clip);
        const at = (t: number) => clip.in + Math.round(sourceOffset(timing, t - clip.start));
        const start = Math.max(0, at(from));
        const end = Math.min(
          media.duration,
          to === clipEnd(clip) ? clip.in + sourceSpan(clip) : at(to),
        );
        if (end <= start) {
          skip("silent");
          continue;
        }
        const streams = media.audio.streams ?? 1;
        sources.push({
          clip: clip.id,
          track: track.id,
          media: media.id,
          stream: Math.min(Number(sound?.["stream"] ?? 0), streams - 1),
          range: { start, end },
        });
      }
    }
  }
  return { sources, skipped };
}

/**
 * Words as a recogniser gives them (text that may hold spaces, times that may overlap) made into
 * caption words: one word each (text with spaces is split, its time shared by length), in order,
 * never overlapping, inside [from, to] when given (words outside are dropped, words across an
 * edge kept).
 */
export function captionWordsFrom(
  heard: readonly { start: number; end: number; text: string }[],
  window?: { start: number; end: number },
): OriginalWordValue[] {
  const split: OriginalWordValue[] = [];
  for (const word of [...heard].sort((a, b) => a.start - b.start)) {
    const start = Math.max(0, Math.round(word.start));
    const end = Math.max(start, Math.round(word.end));
    if (window && (end < window.start || start > window.end)) continue;
    const parts = word.text.trim().split(/\s+/u).filter(Boolean);
    const total = parts.reduce((n, p) => n + p.length, 0);
    let at = start;
    let used = 0;
    for (const [i, text] of parts.entries()) {
      used += text.length;
      const next =
        i === parts.length - 1 ? end : start + Math.round(((end - start) * used) / total);
      split.push({ start: at, end: next, text });
      at = next;
    }
  }
  // Never overlapping: a word starts no earlier than the one before it ends.
  let previous = 0;
  for (const word of split) {
    if (word.start < previous) word.start = previous;
    if (word.end < word.start) word.end = word.start;
    previous = word.end;
  }
  return split;
}

const GeneratedClip = z.strictObject({
  /** The source clip (a picture or sound clip of the sequence). */
  clip: Id,
  /** The new caption clip's id. */
  id: Id,
  /** The link group to make when the source clip has none. */
  group: Id,
  /** What was heard, in the source clip's media time. */
  words: z.array(z.strictObject({ start: Flicks, end: Flicks, text: z.string() })),
  language: z.string().min(2).max(35).optional(),
});

type DSequence = Draft<Sequence>;
type DTrack = Draft<Track>;

const overlaps = (track: DTrack, spans: readonly [number, number][]) =>
  track.clips.some((c) => spans.some(([a, b]) => c.start < b && clipEnd(c) > a));

/**
 * Makes caption clips from recognised words: one per source clip, sharing its time base and
 * linked to it, paginated with the caption track's paging (the first caption clip's on that
 * track, else `paging`, else the default). Clips with no words heard get none. One undo step.
 */
export const GenerateCaptions = defineCommand({
  type: "captions.generate",
  payload: z.strictObject({
    sequence: Id,
    clips: z.array(GeneratedClip).min(1),
    /** Ids for caption tracks this command may make, used in order. */
    tracks: z.array(Id).default([]),
    paging: CaptionPaging.optional(),
  }),
  label: ({ clips }) =>
    clips.length === 1 ? "Generate captions" : `Generate captions for ${clips.length} clips`,
  apply: (project, { sequence: sequenceId, clips, tracks: trackIds, paging }) => {
    const sequence = project.sequences.find((s) => s.id === sequenceId) as DSequence | undefined;
    if (!sequence) throw new CommandError("not-found", `No sequence ${sequenceId}`, "sequence");
    const located = clips.map((item, i) => {
      for (const track of sequence.tracks) {
        const clip = track.clips.find((c) => c.id === item.clip);
        if (!clip) continue;
        if (track.kind !== "video" && track.kind !== "audio")
          throw new CommandError(
            "rejected",
            `Clip ${item.clip} is not a picture or sound clip`,
            `clips.${i}.clip`,
          );
        if (track.locked)
          throw new CommandError("rejected", `Track ${track.id} is locked`, `clips.${i}.clip`);
        const words = captionWordsFrom(item.words, {
          start: clip.in,
          end: clip.in + sourceSpan(clip),
        });
        return { item, track, clip, words };
      }
      throw new CommandError(
        "not-found",
        `No clip ${item.clip} in the sequence`,
        `clips.${i}.clip`,
      );
    });
    const heard = located.filter((l) => l.words.length > 0);
    if (heard.length === 0) throw new CommandError("rejected", "No speech was heard", "clips");

    // Group by source track, in the sequence's track order.
    const order = new Map(sequence.tracks.map((t, i) => [t.id, i]));
    const groups = new Map<string, typeof heard>();
    for (const entry of [...heard].sort(
      (a, b) =>
        (order.get(a.track.id) ?? 0) - (order.get(b.track.id) ?? 0) || a.clip.start - b.clip.start,
    ))
      groups.set(entry.track.id, [...(groups.get(entry.track.id) ?? []), entry]);

    let nextTrack = 0;
    for (const entries of groups.values()) {
      const spans = entries.map((e) => [e.clip.start, clipEnd(e.clip)] as [number, number]);
      let target = sequence.tracks.find(
        (t) => isCaptionTrack(t) && !t.locked && !overlaps(t, spans),
      );
      if (!target) {
        const id = trackIds[nextTrack++];
        if (!id)
          throw new CommandError(
            "rejected",
            "Not enough caption track ids for the clips",
            "tracks",
          );
        sequence.tracks.push({
          id,
          kind: "text",
          name: "Captions",
          locked: false,
          hidden: false,
          muted: false,
          solo: false,
          magnetic: false,
          captions: true,
          clips: [],
        });
        target = sequence.tracks[sequence.tracks.length - 1] as DTrack;
      }
      const existing = target.clips.map((c) => captionsOf(c)).find((c) => c !== undefined);
      const settings: CaptionPagingValue = existing
        ? { ...existing.paging }
        : { ...(paging ?? DEFAULT_PAGING) };
      for (const { item, clip, words } of entries) {
        AddCaptions.apply(
          project,
          AddCaptions.payload.parse({
            track: target.id,
            id: item.id,
            start: clip.start,
            duration: clip.duration,
            in: clip.in,
            speed: clip.speed,
            words,
            original: words,
            paging: settings,
            ...(item.language ? { language: item.language } : {}),
            paginate: true,
            link: { clip: clip.id, group: item.group },
          }),
        );
        // A speed curve shapes the source clip's time: its captions keep the same shape.
        const curve = componentOf(clip, "speed");
        if (curve?.["curve"]) {
          const added = target.clips.find((c) => c.id === item.id);
          (added?.components as AnyComponent[] | undefined)?.push(
            JSON.parse(JSON.stringify(curve)) as AnyComponent,
          );
        }
      }
    }
  },
});

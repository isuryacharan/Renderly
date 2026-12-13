// Compound clips (S7.2, decision 0041): `compound.make` moves clips into a new sequence and puts a
// compound clip in their place; `compound.expand` puts a compound's clips back. Make then expand
// gives back the same project, byte for byte.
//
// - The nested sequence has the parent's size, rate, sample rate and background, and one track
//   per source track holding a moved clip, in the same order, with an id derived from the source
//   track's and the nested sequence's ids (so expand finds the way back).
// - Clips keep their ids, components and links; their times move by the earliest start.
// - The compound goes on the lowest video track holding a moved clip, over the moved clips' span;
//   magnetic tracks are packed after make and expand.
//   It must not cover a clip left on that track.
// - Expand takes a compound at speed 1 with no components (an identity placement; anything else
//   would change the picture) whose clips all lie inside its window, puts each clip back on the
//   track its nested track came from (or a new track of the same kind, placed above the
//   compound's), and removes the nested sequence when no other clip uses it.

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { deriveId } from "./ids";
import { Id, nestingProblem, type Clip, type Project, type Sequence, type Track } from "./schema";
import { clipEnd } from "./timeline";
import { magneticIndex, pack, withLinked } from "./timeline-commands";

type DProject = Draft<Project>;
type DSequence = Draft<Sequence>;
type DTrack = Draft<Track>;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The id of the nested track made for source track `track` in nested sequence `sequence`. */
export const nestedTrackId = (track: string, sequence: string) =>
  deriveId(`nest:${track}:${sequence}`);

function locate(project: DProject, id: string) {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip) return { sequence, track, clip };
    }
  throw new CommandError("not-found", `No clip ${id}`, "clips");
}

/** Puts `clip` into `track` in start order. */
function insertSorted(track: DTrack, clip: Clip): void {
  const at = track.clips.findIndex((c) => c.start > clip.start);
  if (at < 0) track.clips.push(clip);
  else track.clips.splice(at, 0, clip);
}

/** True when `id` names anything in the project already. */
function idTaken(project: DProject, id: string): boolean {
  if (project.id === id || project.media.some((m) => m.id === id)) return true;
  return project.sequences.some(
    (s) =>
      s.id === id ||
      s.markers.some((m) => m.id === id) ||
      s.guides.some((g) => g.id === id) ||
      s.tracks.some((t) => t.id === id || t.clips.some((c) => c.id === id)),
  );
}

const overlaps = (clips: readonly Clip[], start: number, end: number) =>
  clips.some((c) => c.start < end && clipEnd(c) > start);

export const MakeCompound = defineCommand({
  type: "compound.make",
  payload: z.strictObject({
    clips: z
      .array(Id)
      .min(1)
      .refine((ids) => new Set(ids).size === ids.length, "lists an id twice"),
    /** The new sequence's id and the compound clip's id (commands are deterministic). */
    sequence: Id,
    clip: Id,
    name: z.string().min(1).max(256).optional(),
    /** Take the clips' linked partners along (the default). */
    linked: z.boolean().default(true),
  }),
  label: ({ clips }) => `Make a compound clip of ${plural(clips.length, "clip")}`,
  apply: (project, { clips, sequence: nestedId, clip: compoundId, name, linked }) => {
    const ids = linked ? withLinked(project, clips) : clips;
    const found = ids.map((id) => locate(project, id));
    const parent = found[0]?.sequence as DSequence;
    if (found.some((f) => f.sequence !== parent))
      throw new CommandError("rejected", "The clips are in different sequences", "clips");
    if (found.some((f) => f.track.locked))
      throw new CommandError("rejected", "A clip is on a locked track", "clips");
    for (const [given, path] of [
      [nestedId, "sequence"],
      [compoundId, "clip"],
    ] as const)
      if (idTaken(project, given))
        throw new CommandError("rejected", `${given} is already in use`, path);
    // The compound's track: the lowest video track holding a moved clip.
    const home = parent.tracks.find((t) => t.kind === "video" && found.some((f) => f.track === t));
    if (!home)
      throw new CommandError(
        "rejected",
        "A compound clip needs at least one clip on a video track",
        "clips",
      );
    const start = Math.min(...found.map((f) => f.clip.start));
    const end = Math.max(...found.map((f) => clipEnd(f.clip)));
    const moving = new Set(found.map((f) => f.clip.id));
    const staying = home.clips.filter((c) => !moving.has(c.id));
    if (overlaps(staying as Clip[], start, end))
      throw new CommandError(
        "rejected",
        `The compound would cover other clips on ${home.name || "its track"}`,
        "clips",
      );
    // The nested sequence: one track per source track with a moved clip, in the same order.
    const tracks: Track[] = [];
    for (const track of parent.tracks) {
      const mine = track.clips.filter((c) => moving.has(c.id));
      if (mine.length === 0) continue;
      tracks.push({
        id: nestedTrackId(track.id, nestedId),
        kind: track.kind,
        name: track.name,
        locked: false,
        hidden: track.hidden,
        muted: track.muted,
        solo: track.solo,
        magnetic: false,
        ...(track.captions ? { captions: true as const } : {}),
        clips: mine.map((c) => ({ ...(c as Clip), start: c.start - start })),
      });
      track.clips = track.clips.filter((c) => !moving.has(c.id));
    }
    const count = project.sequences.length;
    project.sequences.push({
      id: nestedId,
      name: name ?? `Compound ${count}`,
      width: parent.width,
      height: parent.height,
      fps: [...parent.fps] as typeof parent.fps,
      sampleRate: parent.sampleRate,
      background: { ...parent.background },
      motionBlur: { ...parent.motionBlur },
      tracks,
      markers: [],
      guides: [],
    } as Sequence);
    insertSorted(home, {
      id: compoundId,
      sequence: nestedId,
      start,
      duration: end - start,
      in: 0,
      speed: 1,
      enabled: true,
      components: [],
    });
    // A magnetic track the clips left closes up. Since tracks can be reordered, the compound's
    // own track need not be the magnetic main track.
    for (const track of parent.tracks) pack(track);
    if (nestingProblem(project.sequences))
      throw new CommandError(
        "rejected",
        "would nest compound clips more than 8 levels deep",
        "clips",
      );
  },
});

export const ExpandCompound = defineCommand({
  type: "compound.expand",
  payload: z.strictObject({
    clip: Id,
    /** Ids for tracks made for nested tracks with no track to go back to. */
    tracks: z.array(Id).optional(),
  }),
  label: () => "Expand a compound clip",
  apply: (project, { clip: id, tracks: newIds }) => {
    const { sequence: parent, track: home, clip } = locate(project, id);
    const nested = project.sequences.find((s) => s.id === clip.sequence);
    if (!nested) throw new CommandError("rejected", "The clip is not a compound clip", "clip");
    if (nested === project.sequences[0])
      throw new CommandError(
        "rejected",
        "This clip shows the project's main sequence, which cannot be taken apart",
        "clip",
      );
    if (home.locked) throw new CommandError("rejected", "The clip is on a locked track", "clip");
    if (clip.speed !== 1 || clip.components.length > 0)
      throw new CommandError(
        "rejected",
        "Only a compound at speed 1 with no effects, keys or changes of its own can be expanded",
        "clip",
      );
    if (nested.fps[0] * parent.fps[1] !== parent.fps[0] * nested.fps[1])
      throw new CommandError(
        "rejected",
        "The compound's sequence has another frame rate; its clips would fall between frames",
        "clip",
      );
    const from = clip.in;
    const to = clip.in + clip.duration;
    for (const track of nested.tracks)
      for (const c of track.clips)
        if (c.start < from || clipEnd(c) > to)
          throw new CommandError(
            "rejected",
            "The compound is trimmed through one of its clips",
            "clip",
          );
    const shift = clip.start - from;
    // Each nested track's way back: the track it was made from, else a new one.
    let fresh = 0;
    const targets = nested.tracks.map((track) => {
      const back = parent.tracks.find((t) => nestedTrackId(t.id, nested.id) === track.id);
      if (back && back.kind === track.kind) return back;
      const newId = newIds?.[fresh] ?? deriveId(`expand:${track.id}:${clip.id}`);
      fresh++;
      if (idTaken(project, newId))
        throw new CommandError("rejected", `${newId} is already a track`, "tracks");
      const made = {
        ...(track as Track),
        id: newId,
        clips: [],
      } as Track;
      parent.tracks.push(made);
      return parent.tracks[parent.tracks.length - 1] as DTrack;
    });
    home.clips = home.clips.filter((c) => c.id !== clip.id);
    nested.tracks.forEach((track, i) => {
      const target = targets[i] as DTrack;
      if (target.locked)
        throw new CommandError("rejected", "A track the clips go back to is locked", "clip");
      for (const c of track.clips) {
        const placed = { ...(c as Clip), start: c.start + shift };
        if (target.magnetic) {
          // A magnetic track takes them in at the nearest clip boundary, as a drop does.
          target.clips.splice(magneticIndex(target, placed.start), 0, placed);
          pack(target);
          continue;
        }
        if (overlaps(target.clips as Clip[], placed.start, clipEnd(placed)))
          throw new CommandError(
            "rejected",
            `A clip would land on another clip on ${target.name || "its track"}`,
            "clip",
          );
        insertSorted(target, placed);
      }
    });
    // Magnetic tracks stay packed: the compound's track loses it, a track the clips go back to
    // may get them anywhere along it.
    pack(home);
    for (const target of new Set(targets)) pack(target as DTrack);
    const used = project.sequences.some((s) =>
      s.tracks.some((t) => t.clips.some((c) => c.sequence === nested.id)),
    );
    if (!used) project.sequences.splice(project.sequences.indexOf(nested), 1);
  },
});

// Audio editing commands (S2.4): detaching a video clip's sound to an audio track, linking and
// unlinking clips, and crossfading two overlapping clips. Volume, pan, channels, stream and fades
// are component fields, edited with `component.setMany` like any other.

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { componentDefaults } from "./components";
import { Id, type Clip, type Project } from "./schema";
import { clipEnd } from "./timeline";

type DProject = Draft<Project>;
type DClip = Draft<Clip>;

function locate(project: DProject, id: string) {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip) return { sequence, track, clip };
    }
  throw new CommandError("not-found", `No clip ${id}`, "clips");
}

function idInUse(project: DProject, id: string): boolean {
  return project.sequences.some((s) => s.tracks.some((t) => t.clips.some((c) => c.id === id)));
}

const componentsOf = (clip: DClip | Clip) => clip.components as Record<string, unknown>[];

/** The clip's component of `type`, added with its defaults when it has none. */
function component(clip: DClip, type: string): Record<string, unknown> {
  let found = componentsOf(clip).find((c) => c["type"] === type);
  if (!found) {
    found = componentDefaults(type);
    componentsOf(clip).push(found);
  }
  return found;
}

function setLink(clip: DClip, group: string): void {
  const found = componentsOf(clip).find((c) => c["type"] === "link");
  if (found) found["group"] = group;
  else componentsOf(clip).push({ type: "link", group });
}

const IdList = z
  .array(Id)
  .min(1)
  .refine((ids) => new Set(ids).size === ids.length, "lists an id twice");

/**
 * Moves the sound of video clips to an audio track: each gets an audio clip over the same media,
 * time and source range, with its volume, pan and fades, linked to it; the video clip's own sound
 * is turned off. The audio track must be free where the new clips go.
 */
export const DetachAudio = defineCommand({
  type: "audio.detach",
  payload: z
    .strictObject({
      clips: IdList,
      /** The audio track the sound goes to. */
      track: Id,
      /** Ids of the new audio clips, one per clip. */
      ids: IdList,
      /** Link groups, one per clip. */
      groups: IdList,
    })
    .refine((p) => p.ids.length === p.clips.length && p.groups.length === p.clips.length, {
      message: "needs one id and one group per clip",
    }),
  label: ({ clips }) =>
    clips.length === 1 ? "Detach audio" : `Detach audio of ${clips.length} clips`,
  apply: (project, { clips, track: trackId, ids, groups }) => {
    clips.forEach((clipId, i) => {
      const { sequence, track, clip } = locate(project, clipId);
      const target = sequence.tracks.find((t) => t.id === trackId);
      if (!target)
        throw new CommandError("not-found", `No track ${trackId} in that sequence`, "track");
      if (target.kind !== "audio")
        throw new CommandError("rejected", "Sound goes to an audio track", "track");
      if (target.locked || track.locked)
        throw new CommandError("rejected", "The track is locked", "track");
      if (track.kind !== "video" || clip.media === undefined)
        throw new CommandError("rejected", "Only video clips have sound to detach", "clips");
      const media = project.media.find((m) => m.id === clip.media);
      if (!media?.audio)
        throw new CommandError("rejected", `${media?.name ?? "The clip"} has no sound`, "clips");
      const sound = componentsOf(clip).find((c) => c["type"] === "audio");
      if (sound?.["enabled"] === false)
        throw new CommandError("rejected", "The clip's sound is already detached", "clips");
      const id = ids[i] as string;
      if (idInUse(project, id)) throw new CommandError("rejected", `Id ${id} is in use`, "ids");
      const end = clipEnd(clip);
      if (target.clips.some((c) => c.start < end && clipEnd(c) > clip.start))
        throw new CommandError("rejected", "The audio track is not free there", "track");
      const kept = componentsOf(clip)
        .filter((c) => ["audio", "audioFade", "reverse", "remap"].includes(String(c["type"])))
        .map((c) => JSON.parse(JSON.stringify(c)) as Record<string, unknown>);
      const detached: Clip = {
        id,
        media: clip.media,
        start: clip.start,
        duration: clip.duration,
        in: clip.in,
        speed: clip.speed,
        enabled: clip.enabled,
        components: kept,
      };
      target.clips.push(detached as DClip);
      target.clips.sort((a, b) => a.start - b.start);
      const added = target.clips.find((c) => c.id === id) as DClip;
      // The video clip keeps its link but not its sound or fades.
      component(clip, "audio")["enabled"] = false;
      const fades = componentsOf(clip).findIndex((c) => c["type"] === "audioFade");
      if (fades >= 0) componentsOf(clip).splice(fades, 1);
      const group = groups[i] as string;
      setLink(clip, group);
      setLink(added, group);
    });
  },
});

/** Links clips: from now on they move, trim, split and delete together. */
export const LinkClips = defineCommand({
  type: "clip.link",
  payload: z.strictObject({
    clips: IdList.refine((ids) => ids.length >= 2, "links two or more clips"),
    group: Id,
  }),
  label: () => "Link clips",
  apply: (project, { clips, group }) => {
    const found = clips.map((id) => locate(project, id));
    if (found.some((f) => f.sequence !== found[0]?.sequence))
      throw new CommandError("rejected", "The clips are in different sequences", "clips");
    for (const { clip } of found) setLink(clip, group);
  },
});

/** Unlinks clips: each edits on its own again. */
export const UnlinkClips = defineCommand({
  type: "clip.unlink",
  payload: z.strictObject({ clips: IdList }),
  label: () => "Unlink clips",
  apply: (project, { clips }) => {
    let changed = 0;
    for (const id of clips) {
      const list = componentsOf(locate(project, id).clip);
      const at = list.findIndex((c) => c["type"] === "link");
      if (at >= 0) {
        list.splice(at, 1);
        changed++;
      }
    }
    if (changed === 0) throw new CommandError("rejected", "None of the clips is linked", "clips");
  },
});

/**
 * Crossfades two clips that overlap in time (on different tracks): the earlier one fades out and
 * the later one fades in over the overlap, with equal-power curves, so the level stays even.
 */
export const Crossfade = defineCommand({
  type: "audio.crossfade",
  payload: z.strictObject({ clips: z.tuple([Id, Id]) }),
  label: () => "Crossfade",
  apply: (project, { clips: [a, b] }) => {
    const first = locate(project, a);
    const second = locate(project, b);
    if (first.sequence !== second.sequence)
      throw new CommandError("rejected", "The clips are in different sequences", "clips");
    const [early, late] = first.clip.start <= second.clip.start ? [first, second] : [second, first];
    const overlap = Math.min(clipEnd(early.clip), clipEnd(late.clip)) - late.clip.start;
    if (overlap <= 0 || clipEnd(late.clip) <= clipEnd(early.clip))
      throw new CommandError(
        "rejected",
        "The clips must overlap, the second ending after the first",
        "clips",
      );
    for (const { track } of [early, late])
      if (track.locked) throw new CommandError("rejected", "The track is locked", "clips");
    const out = component(early.clip, "audioFade");
    out["out"] = overlap;
    out["outCurve"] = "equalPower";
    const into = component(late.clip, "audioFade");
    into["in"] = overlap;
    into["inCurve"] = "equalPower";
  },
});

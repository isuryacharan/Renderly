// Audio effect commands (S8.2, decision 0047): an equaliser, a compressor, a limiter and noise
// reduction (S8.3) in chains
// on clips (repeatable components, keyed in clip time through the keyframe commands naming the
// id), on tracks (`audioEffects`) and on the master (`masterEffects`). Each command is one undo
// step. A target is clips, one track, or one sequence's master.

import type { Draft } from "immer";
import {
  AUDIO_EFFECT_FIELDS,
  AUDIO_EFFECT_TYPES,
  AudioEffect,
  NoiseProfile,
  type AudioEffectType,
} from "./audio-effects-schema";
import { CommandError, defineCommand } from "./commands";
import { keyAt, repeatableOn } from "./keyframe-commands";
import type { Key } from "./keyframes";
import { z } from "./zod";
import { Flicks, Id, type Clip, type Project, type Sequence, type Track } from "./schema";

type DClip = Draft<Clip>;
type Node = Record<string, unknown> & { keys?: Record<string, Key[]> };

/** Where a command acts: clips (each with its own copy), a track, or a sequence's master. */
export const AudioEffectTarget = z.union([
  z.strictObject({ clips: z.array(Id).min(1) }),
  z.strictObject({ track: Id }),
  z.strictObject({ master: Id }),
]);
export type AudioEffectTarget = z.infer<typeof AudioEffectTarget>;

const Type = z.enum(AUDIO_EFFECT_TYPES);
const Values = z.record(z.string(), z.union([z.number(), z.boolean()]));

const isAudioEffect = (c: Record<string, unknown>) =>
  (AUDIO_EFFECT_TYPES as readonly string[]).includes(c["type"] as string);

/** A clip that can hold audio effects: on an unlocked audio or video track. */
function soundingClip(project: Draft<Project>, id: string): DClip {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (!clip) continue;
      if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clips");
      if ((track.kind !== "audio" && track.kind !== "video") || clip.media === undefined)
        throw new CommandError("rejected", "Audio effects go on clips with sound", "clips");
      return clip;
    }
  throw new CommandError("not-found", `No clip ${id}`, "clips");
}

function trackOf(project: Draft<Project>, id: string): Draft<Track> {
  for (const sequence of project.sequences) {
    const track = sequence.tracks.find((t) => t.id === id);
    if (!track) continue;
    if (track.kind !== "audio" && track.kind !== "video")
      throw new CommandError("rejected", "Audio effects go on audio and video tracks", "track");
    return track;
  }
  throw new CommandError("not-found", `No track ${id}`, "track");
}

function sequenceOf(project: Draft<Project>, id: string): Draft<Sequence> {
  const sequence = project.sequences.find((s) => s.id === id);
  if (!sequence) throw new CommandError("not-found", `No sequence ${id}`, "master");
  return sequence;
}

/** Each chain the target names, as a list of nodes the command may change in place. */
function chains(project: Draft<Project>, target: AudioEffectTarget): Node[][] {
  if ("clips" in target)
    return target.clips.map((id) => {
      const clip = soundingClip(project, id);
      return (clip.components as Node[]).filter(isAudioEffect);
    });
  if ("track" in target) {
    const track = trackOf(project, target.track);
    return [(track.audioEffects ??= []) as Node[]];
  }
  const sequence = sequenceOf(project, target.master);
  return [(sequence.masterEffects ??= []) as Node[]];
}

/** Checks values against the type's fields (and their ranges) and returns them parsed. */
function checkValues(type: AudioEffectType, values: Record<string, number | boolean>) {
  const fields = AUDIO_EFFECT_FIELDS[type];
  for (const [key, value] of Object.entries(values)) {
    const field = fields[key];
    if (!field || key === "id" || key === "enabled")
      throw new CommandError("rejected", `${type} has no field ${key}`, "values");
    const parsed = field.safeParse(value);
    if (!parsed.success)
      throw new CommandError("rejected", `${key}: ${parsed.error.issues[0]?.message}`, "values");
  }
}

/** A profile belongs to noise reduction only. */
function checkProfile(type: string, profile: readonly number[] | undefined): void {
  if (profile && type !== "audioNoise")
    throw new CommandError("rejected", "Only noise reduction has a noise profile", "profile");
}

/** Removes an empty track or master list, so a chain left with no nodes stores nothing. */
function tidy(project: Draft<Project>, target: AudioEffectTarget): void {
  if ("track" in target) {
    const track = trackOf(project, target.track);
    if (track.audioEffects?.length === 0) delete track.audioEffects;
  } else if ("master" in target) {
    const sequence = sequenceOf(project, target.master);
    if (sequence.masterEffects?.length === 0) delete sequence.masterEffects;
  }
}

const NAMES: Record<AudioEffectType, string> = {
  audioEq: "EQ",
  audioCompressor: "compressor",
  audioLimiter: "limiter",
  audioNoise: "noise reduction",
};

/** Puts a node on each chain of the target: at the end, or at `at` among its audio effects. */
export const AddAudioEffect = defineCommand({
  type: "audioEffect.add",
  payload: z.strictObject({
    target: AudioEffectTarget,
    type: Type,
    /** The node's id (made by the caller, so the command is deterministic). */
    id: Id,
    values: Values.default({}),
    /** Noise reduction: what its noise is like, learned from the sound before. */
    profile: NoiseProfile.optional(),
    at: z.int().min(0).optional(),
  }),
  label: ({ type, target }) =>
    `Add ${NAMES[type]}${"track" in target ? " to the track" : "master" in target ? " to the master" : ""}`,
  apply: (project, { target, type, id, values, profile, at }) => {
    checkValues(type, values);
    checkProfile(type, profile);
    const node = AudioEffect.parse({
      type,
      id,
      ...values,
      ...(profile ? { profile } : {}),
    }) as Node;
    if ("clips" in target) {
      for (const clipId of target.clips) {
        const clip = soundingClip(project, clipId);
        const list = clip.components as Node[];
        if (list.some((c) => (c["type"] === "effect" || isAudioEffect(c)) && c["id"] === id))
          throw new CommandError("rejected", `The clip already has an effect ${id}`, "id");
        const effects = list.filter(isAudioEffect);
        const copy = JSON.parse(JSON.stringify(node)) as Node;
        const before = at === undefined ? undefined : effects[at];
        if (before) list.splice(list.indexOf(before), 0, copy);
        else list.push(copy);
      }
      return;
    }
    const [list] = chains(project, target) as [Node[]];
    if (list.some((n) => n["id"] === id))
      throw new CommandError("rejected", `The chain already has a node ${id}`, "id");
    if (list.length >= 16) throw new CommandError("rejected", "A chain holds 16 nodes", "target");
    list.splice(at ?? list.length, 0, node);
  },
});

/**
 * Changes one node (named by its id) on each chain of the target: values and/or whether it is
 * on. On clips, with `time`, a keyed value goes into its key there (added without changing the
 * motion when there is none); a keyed value without a time is refused.
 */
export const SetAudioEffect = defineCommand({
  type: "audioEffect.set",
  payload: z
    .strictObject({
      target: AudioEffectTarget,
      id: Id,
      values: Values.default({}),
      enabled: z.boolean().optional(),
      /** Noise reduction: a newly learned noise profile. */
      profile: NoiseProfile.optional(),
      time: Flicks.optional(),
    })
    .refine(
      (p) => Object.keys(p.values).length > 0 || p.enabled !== undefined || p.profile !== undefined,
      "changes nothing",
    ),
  label: ({ values, enabled, profile }) => {
    if (profile) return "Learn the noise";
    const keys = Object.keys(values);
    if (keys.length === 1) return `Change ${keys[0]}`;
    if (keys.length > 1) return "Change audio effect";
    return enabled ? "Turn audio effect on" : "Turn audio effect off";
  },
  apply: (project, { target, id, values, enabled, profile, time }) => {
    const clips = "clips" in target ? target.clips.map((c) => soundingClip(project, c)) : [];
    chains(project, target).forEach((list, i) => {
      const node = list.find((n) => n["id"] === id);
      if (!node) throw new CommandError("not-found", `No audio effect ${id}`, "id");
      checkValues(node["type"] as AudioEffectType, values);
      checkProfile(node["type"] as string, profile);
      if (profile) node["profile"] = [...profile];
      if (enabled !== undefined) node["enabled"] = enabled;
      const clip = clips[i];
      for (const [field, value] of Object.entries(values)) {
        if (clip && (node.keys?.[field]?.length ?? 0) > 0) {
          if (time === undefined)
            throw new CommandError("rejected", `${field} is animated: give a time`, "time");
          const local = time - clip.start;
          if (local < 0 || local > clip.duration)
            throw new CommandError(
              "rejected",
              `${field} is animated: put the playhead on the clip`,
              "time",
            );
          keyAt(node, field, local, node[field]).v = value as number;
          continue;
        }
        node[field] = value;
      }
    });
  },
});

export const RemoveAudioEffect = defineCommand({
  type: "audioEffect.remove",
  payload: z.strictObject({ target: AudioEffectTarget, id: Id }),
  label: () => "Remove audio effect",
  apply: (project, { target, id }) => {
    if ("clips" in target) {
      for (const clipId of target.clips) {
        const clip = soundingClip(project, clipId);
        const node = repeatableOn(clip, findType(clip, id), id);
        const list = clip.components as Node[];
        list.splice(list.indexOf(node), 1);
      }
      return;
    }
    const [list] = chains(project, target) as [Node[]];
    const index = list.findIndex((n) => n["id"] === id);
    if (index < 0) throw new CommandError("not-found", `No audio effect ${id}`, "id");
    list.splice(index, 1);
    tidy(project, target);
  },
});

function findType(clip: DClip, id: string): string {
  const node = (clip.components as Node[]).find((c) => isAudioEffect(c) && c["id"] === id);
  if (!node) throw new CommandError("not-found", `The clip has no audio effect ${id}`, "id");
  return node["type"] as string;
}

/** Moves a node to `to` in its chain (on clips, among the clip's audio effects). */
export const MoveAudioEffect = defineCommand({
  type: "audioEffect.move",
  payload: z.strictObject({ target: AudioEffectTarget, id: Id, to: z.int().min(0) }),
  label: () => "Reorder audio effects",
  apply: (project, { target, id, to }) => {
    if ("clips" in target) {
      for (const clipId of target.clips) {
        const clip = soundingClip(project, clipId);
        const list = clip.components as Node[];
        const effects = list.filter(isAudioEffect);
        const from = effects.findIndex((n) => n["id"] === id);
        if (from < 0) throw new CommandError("not-found", `No audio effect ${id}`, "id");
        if (to >= effects.length)
          throw new CommandError("rejected", `The clip has ${effects.length} audio effects`, "to");
        if (from === to) continue;
        const reordered = effects.map((e) => JSON.parse(JSON.stringify(e)) as Node);
        const [moved] = reordered.splice(from, 1);
        reordered.splice(to, 0, moved as Node);
        // Audio effects keep their places among the components; only which sits where changes.
        const slots = list.flatMap((c, i) => (isAudioEffect(c) ? [i] : []));
        slots.forEach((slot, i) => (list[slot] = reordered[i] as Node));
      }
      return;
    }
    const [list] = chains(project, target) as [Node[]];
    const from = list.findIndex((n) => n["id"] === id);
    if (from < 0) throw new CommandError("not-found", `No audio effect ${id}`, "id");
    if (to >= list.length)
      throw new CommandError("rejected", `The chain has ${list.length} nodes`, "to");
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved as Node);
  },
});

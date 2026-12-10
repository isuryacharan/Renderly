// Transition commands (S3.3): a `transitionOut` on the outgoing clip of a cut (transitions.ts says
// where it plays). The item is pinned like an effect's: every pack but the app's own `builtin.`
// ones is listed in the project's `packs` with its content hash, and dropped when nothing uses it.
// Durations are snapped to whole frames and clamped to the room the clips around the cut leave.

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { EffectParamValue, TransitionEasing } from "./components";
import { dropUnusedPack, pinPack } from "./effect-commands";
import { Id, type Clip, type Project } from "./schema";
import { flicksPerFrame } from "./time";
import { clipEnd } from "./timeline";
import { transitionOf, transitionRoom } from "./transitions";

type DProject = Draft<Project>;
type DSequence = DProject["sequences"][number];
type DTrack = DSequence["tracks"][number];
type DClip = Draft<Clip>;
type Component = Record<string, unknown>;

const VERSION = z.string().regex(/^\d+\.\d+\.\d+$/, "must be MAJOR.MINOR.PATCH");
const HASH = z.string().regex(/^sha256-[A-Za-z0-9+/=]+$/, "must be a sha256 content hash");
const IdList = z
  .array(Id)
  .min(1)
  .refine((ids) => new Set(ids).size === ids.length, "lists an id twice");

const Item = {
  pack: z.string().min(1).max(64),
  item: z.string().min(1).max(64),
  version: VERSION,
  /** The pack's content hash; needed for every pack but the app's own (`builtin.`). */
  hash: HASH.optional(),
  /** Flicks; snapped to whole frames and clamped to the room at each cut. */
  duration: z.int().positive(),
  overlap: z.boolean(),
  easing: TransitionEasing.default("linear"),
  /** Values to start from; every parameter left out is at the item's default. */
  params: z.record(z.string(), EffectParamValue).default({}),
};

function locate(project: DProject, id: string) {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip) return { sequence, track, clip };
    }
  throw new CommandError("not-found", `No clip ${id}`, "clips");
}

/** The outgoing clip of a cut, on a track that can be edited; refuses anything else. */
function outgoing(project: DProject, id: string) {
  const found = locate(project, id);
  const { track, clip } = found;
  if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clips");
  if (track.kind !== "video" || clip.media === undefined)
    throw new CommandError(
      "rejected",
      "Transitions go between picture clips on video tracks",
      "clips",
    );
  return found;
}

/** The frame-snapped duration that fits at this clip's cut, or a refusal when none does. */
function fitted(
  sequence: DSequence,
  track: DTrack,
  clip: DClip,
  duration: number,
  overlap: boolean,
) {
  const perFrame = flicksPerFrame(sequence.fps);
  const room = transitionRoom(sequence, track, clip.id, overlap);
  const next = track.clips[track.clips.indexOf(clip) + 1];
  if (!next || next.start !== clipEnd(clip))
    throw new CommandError("rejected", "No clip starts where this one ends", "clips");
  if (room < perFrame)
    throw new CommandError("rejected", "The clips around the cut leave no room", "duration");
  return Math.min(room, Math.max(perFrame, Math.round(duration / perFrame) * perFrame));
}

/** Writes a transition onto `clip` (replacing one it has), dropping the old pack if now unused. */
function put(
  project: DProject,
  clip: DClip,
  fields: Omit<z.infer<z.ZodObject<typeof Item>>, "hash">,
): void {
  const list = clip.components as Component[];
  const old = transitionOf(clip);
  const value: Component = {
    type: "transitionOut",
    pack: fields.pack,
    item: fields.item,
    version: fields.version,
    duration: fields.duration,
    overlap: fields.overlap,
    easing: JSON.parse(JSON.stringify(fields.easing)) as unknown,
    params: JSON.parse(JSON.stringify(fields.params)) as Record<string, unknown>,
  };
  if (old) list.splice(list.indexOf(old as unknown as Component), 1, value);
  else list.push(value);
  if (old && (old.pack !== fields.pack || old.version !== fields.version))
    dropUnusedPack(project, old.pack, old.version);
}

/** Puts a transition on the cut at the end of each clip (replacing one it has). */
export const AddTransition = defineCommand({
  type: "transition.add",
  payload: z.strictObject({ clips: IdList, ...Item }),
  label: ({ clips, item }) =>
    `Add ${item} transition${clips.length > 1 ? ` to ${clips.length} cuts` : ""}`,
  apply: (project, payload) => {
    pinPack(project, payload.pack, payload.version, payload.hash);
    for (const id of payload.clips) {
      const { sequence, track, clip } = outgoing(project, id);
      const duration = fitted(sequence, track, clip, payload.duration, payload.overlap);
      put(project, clip, { ...payload, duration });
    }
  },
});

/**
 * Changes the transition out of clips: its length (snapped and clamped), placement, easing or one
 * parameter.
 */
export const SetTransition = defineCommand({
  type: "transition.set",
  payload: z
    .strictObject({
      clips: IdList,
      duration: z.int().positive().optional(),
      overlap: z.boolean().optional(),
      easing: TransitionEasing.optional(),
      param: z.string().min(1).optional(),
      value: EffectParamValue.optional(),
    })
    .refine((p) => (p.param === undefined) === (p.value === undefined), {
      message: "`param` and `value` go together",
    })
    .refine(
      (p) =>
        p.duration !== undefined ||
        p.overlap !== undefined ||
        p.easing !== undefined ||
        p.param !== undefined,
      "changes nothing",
    ),
  label: ({ duration, overlap, param }) =>
    param
      ? `Change ${param}`
      : duration !== undefined
        ? "Change transition length"
        : overlap !== undefined
          ? overlap
            ? "Overlap transition"
            : "Centre transition on the cut"
          : "Change transition easing",
  apply: (project, { clips, duration, overlap, easing, param, value }) => {
    for (const id of clips) {
      const { sequence, track, clip } = outgoing(project, id);
      const transition = transitionOf(clip) as unknown as Component | undefined;
      if (!transition) throw new CommandError("not-found", `Clip ${id} has no transition`, "clips");
      if (overlap !== undefined) transition["overlap"] = overlap;
      if (easing !== undefined)
        transition["easing"] = JSON.parse(JSON.stringify(easing)) as unknown;
      if (param !== undefined && value !== undefined)
        ((transition["params"] ??= {}) as Record<string, unknown>)[param] = JSON.parse(
          JSON.stringify(value),
        ) as unknown;
      if (duration !== undefined || overlap !== undefined)
        transition["duration"] = fitted(
          sequence,
          track,
          clip,
          duration ?? (transition["duration"] as number),
          transition["overlap"] as boolean,
        );
    }
  },
});

export const RemoveTransition = defineCommand({
  type: "transition.remove",
  payload: z.strictObject({ clips: IdList }),
  label: ({ clips }) =>
    clips.length > 1 ? `Remove ${clips.length} transitions` : "Remove transition",
  apply: (project, { clips }) => {
    const packs = new Set<string>();
    for (const id of clips) {
      const { track, clip } = locate(project, id);
      if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clips");
      const transition = transitionOf(clip);
      if (!transition) throw new CommandError("not-found", `Clip ${id} has no transition`, "clips");
      packs.add(JSON.stringify([transition.pack, transition.version]));
      const list = clip.components as Component[];
      list.splice(list.indexOf(transition as unknown as Component), 1);
    }
    for (const key of packs) {
      const [pack, version] = JSON.parse(key) as [string, string];
      dropUnusedPack(project, pack, version);
    }
  },
});

/**
 * Puts the same transition on every cut of a sequence's video tracks (or of the listed tracks):
 * every clip followed directly by another on an unlocked track. Each cut's length is clamped to
 * its own room; a cut with none is left as it is. One command, so one undo step.
 */
export const ApplyTransitionToAll = defineCommand({
  type: "transition.applyToAll",
  payload: z.strictObject({
    sequence: Id,
    /** Only these tracks; every video track when left out. */
    tracks: z.array(Id).min(1).optional(),
    ...Item,
  }),
  label: ({ item }) => `Apply ${item} to all cuts`,
  apply: (project, payload) => {
    const sequence = project.sequences.find((s) => s.id === payload.sequence);
    if (!sequence)
      throw new CommandError("not-found", `No sequence ${payload.sequence}`, "sequence");
    pinPack(project, payload.pack, payload.version, payload.hash);
    const perFrame = flicksPerFrame(sequence.fps);
    let cuts = 0;
    for (const track of sequence.tracks) {
      if (track.kind !== "video" || track.locked) continue;
      if (payload.tracks && !payload.tracks.includes(track.id)) continue;
      // Left to right, so each cut's room counts the transition just put before it.
      for (const clip of [...track.clips]) {
        const next = track.clips[track.clips.indexOf(clip) + 1];
        if (!next || next.start !== clipEnd(clip) || clip.media === undefined) continue;
        if (next.media === undefined) continue;
        const room = transitionRoom(sequence, track, clip.id, payload.overlap);
        if (room < perFrame) continue;
        const duration = Math.min(
          room,
          Math.max(perFrame, Math.round(payload.duration / perFrame) * perFrame),
        );
        put(project, clip, { ...payload, duration });
        cuts++;
      }
    }
    if (cuts === 0)
      throw new CommandError("rejected", "The sequence has no cuts to put it on", "sequence");
  },
});

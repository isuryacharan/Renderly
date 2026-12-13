// Commands for clip references (decision 0042): parenting and nulls (S7.3), mattes and several
// masks (S7.5).

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { componentDefaults, MASK_MODES, MASK_SHAPES } from "./components";
import { newMaskId } from "./mask-target";
import { MAX_PARENT_DEPTH, parentOf } from "./evaluate";
import {
  canParent,
  keepPlaceUnder,
  matteChain,
  MAX_MATTE_DEPTH,
  canMatte,
  parentChain,
  placementOf,
  referenceRole,
} from "./references";
import { Flicks, Id, type Clip, type Project, type Sequence } from "./schema";
import { flicksPerFrame } from "./time";
import { AddClips, AddTrack } from "./timeline-commands";

type DProject = Draft<Project>;
type DSequence = DProject["sequences"][number];

const IdList = z
  .array(Id)
  .min(1)
  .refine((ids) => new Set(ids).size === ids.length, "lists an id twice");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function locate(project: DProject, id: string, path: string) {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip) return { sequence, track, clip };
    }
  throw new CommandError("not-found", `No clip ${id}`, path);
}

function places(sequence: DSequence) {
  const byId = new Map<string, { clip: DSequence["tracks"][number]["clips"][number] }>();
  for (const track of sequence.tracks) for (const clip of track.clips) byId.set(clip.id, { clip });
  return byId;
}

/** How deep the children below `id` go (0 without children). */
function depthBelow(sequence: DSequence, id: string, seen = new Set<string>()): number {
  if (seen.has(id)) return 0;
  seen.add(id);
  let deepest = 0;
  for (const track of sequence.tracks)
    for (const clip of track.clips) {
      if (parentOf(clip) === id)
        deepest = Math.max(deepest, 1 + depthBelow(sequence, clip.id, seen));
    }
  return deepest;
}

/**
 * Parents clips to `parent` (or frees them, `null`). With `keepPlace` each child's own values are
 * solved so it stays where it is at timeline time `time` (refused, with the reason, when a child
 * has keys that move it or would need a skew). Cycles and chains past 16 are refused with the
 * chain named.
 */
export const SetParent = defineCommand({
  type: "transform.parent",
  payload: z.strictObject({
    clips: IdList,
    parent: Id.nullable(),
    keepPlace: z.boolean().default(false),
    /** The playhead: where `keepPlace` keeps the children. */
    time: Flicks.default(0),
  }),
  label: ({ clips, parent }) =>
    parent === null
      ? `Unparent ${plural(clips.length, "clip")}`
      : `Parent ${plural(clips.length, "clip")}`,
  apply: (project, { clips, parent, keepPlace, time }) => {
    for (const id of clips) {
      const { sequence, track, clip } = locate(project, id, "clips");
      if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clips");
      if (!canParent(referenceRole(track, clip)))
        throw new CommandError(
          "rejected",
          "Adjustment layers, captions and sounds have no parent",
          "clips",
        );
      if (parent !== null) {
        const byId = places(sequence);
        const target = sequence.tracks
          .flatMap((t) => t.clips.map((c) => ({ t, c })))
          .find(({ c }) => c.id === parent);
        if (!target)
          throw new CommandError("not-found", `No clip ${parent} in the clip's sequence`, "parent");
        if (!canParent(referenceRole(target.t, target.c)))
          throw new CommandError(
            "rejected",
            "Adjustment layers, captions and sounds cannot be parents",
            "parent",
          );
        if (parent === id)
          throw new CommandError("rejected", "A clip cannot be its own parent", "parent");
        const above = parentChain(byId, parent);
        if (above.chain.includes(id))
          throw new CommandError(
            "rejected",
            `That would make a cycle of parents: ${[id, parent, ...above.chain.slice(0, above.chain.indexOf(id) + 1)].join(" → ")}`,
            "parent",
          );
        const depth = above.chain.length + 1 + depthBelow(sequence, id);
        if (depth > MAX_PARENT_DEPTH)
          throw new CommandError(
            "rejected",
            `That would make a chain of ${depth} parents (at most ${MAX_PARENT_DEPTH}): ${[id, parent, ...above.chain].join(" → ")} and the clips below ${id}`,
            "parent",
          );
      }
      const components = clip.components as Record<string, unknown>[];
      let transform = placementOf(clip);
      if (!transform) {
        transform = componentDefaults("transform");
        components.push(transform);
      }
      if (keepPlace) {
        const reason = keepPlaceUnder(
          sequence as unknown as Sequence,
          clip as unknown as Clip,
          parent,
          time,
        );
        if (reason)
          throw new CommandError("rejected", `${id} cannot keep its place: ${reason}`, "keepPlace");
      }
      if (parent === null) delete transform["parent"];
      else transform["parent"] = parent;
    }
  },
});

const EffectLayer = {
  sequence: Id,
  /** The new clip's id (made by the caller, so the command is deterministic). */
  id: Id,
  /** The id of the effect track made when none is free. */
  track: Id,
  start: Flicks,
  duration: z.int().positive(),
};

/**
 * Adds a sourceless clip on the top unlocked effect track, when it is free over the clip's span,
 * else on a new effect track (`track`) above every track.
 */
function addEffectLayer(
  project: DProject,
  payload: { sequence: string; id: string; track: string; start: number; duration: number },
  components: Record<string, unknown>[],
) {
  const { sequence: sequenceId, id, track, start, duration } = payload;
  const sequence = project.sequences.find((s) => s.id === sequenceId);
  if (!sequence) throw new CommandError("not-found", `No sequence ${sequenceId}`, "sequence");
  const frame = flicksPerFrame(sequence.fps);
  const from = Math.round(start / frame) * frame;
  const length = Math.max(frame, Math.round(duration / frame) * frame);
  const top = [...sequence.tracks].reverse().find((t) => t.kind === "effect" && !t.locked);
  const free =
    top && top.clips.every((c) => c.start + c.duration <= from || c.start >= from + length)
      ? top
      : undefined;
  if (!free)
    AddTrack.apply(
      project,
      AddTrack.payload.parse({ sequence: sequenceId, id: track, kind: "effect" }),
    );
  AddClips.apply(
    project,
    AddClips.payload.parse({
      track: free?.id ?? track,
      clips: [{ id, start: from, duration: length, components }],
    }),
  );
}

/** Adds a null (S7.3): a sourceless clip with a `null` component (see `addEffectLayer`). */
export const AddNull = defineCommand({
  type: "null.add",
  payload: z.strictObject(EffectLayer),
  label: () => "Add null",
  apply: (project, payload) =>
    addEffectLayer(project, payload, [componentDefaults("transform"), { type: "null" }]),
});

/**
 * Adds a camera (S7.4, decision 0043) that shows the frame as it is, filming every track below
 * (see `addEffectLayer`).
 */
export const AddCamera = defineCommand({
  type: "camera.add",
  payload: z.strictObject(EffectLayer),
  label: () => "Add camera",
  apply: (project, payload) => addEffectLayer(project, payload, [componentDefaults("camera")]),
});

/** Picture and text clips take mattes and masks, and are matte sources (decision 0042). */
const matteable = canMatte;
/** A compound clip (S7.2): no media and no sticker, a nested sequence. */
const isCompound = (clip: { sequence?: string | undefined }) => clip.sequence !== undefined;

/**
 * Sets a clip's track matte (S7.5): `source`, another picture or text clip of its sequence, read
 * by its `channel`, or none (`null`). Cycles and chains past 4 are refused with the chain named.
 */
export const SetMatte = defineCommand({
  type: "matte.set",
  payload: z.strictObject({
    clip: Id,
    source: Id.nullable(),
    channel: z.enum(["alpha", "luma"]).default("alpha"),
    invert: z.boolean().default(false),
  }),
  label: ({ source }) => (source === null ? "Remove matte" : "Set matte"),
  apply: (project, { clip: id, source, channel, invert }) => {
    const { sequence, track, clip } = locate(project, id, "clip");
    if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clip");
    if (!matteable(referenceRole(track, clip)))
      throw new CommandError("rejected", "Only picture and text clips take a matte", "clip");
    const components = clip.components as Record<string, unknown>[];
    const at = components.findIndex((c) => c["type"] === "matte");
    if (source === null) {
      if (at >= 0) components.splice(at, 1);
      return;
    }
    if (source === id)
      throw new CommandError("rejected", "A clip cannot be its own matte", "source");
    const target = sequence.tracks
      .flatMap((t) => t.clips.map((c) => ({ t, c })))
      .find(({ c }) => c.id === source);
    if (!target)
      throw new CommandError("not-found", `No clip ${source} in the clip's sequence`, "source");
    if (!matteable(referenceRole(target.t, target.c)))
      throw new CommandError("rejected", "A matte comes from a picture or text clip", "source");
    if (isCompound(target.c))
      throw new CommandError(
        "rejected",
        "A compound clip cannot be a matte source yet: make the matte inside the compound",
        "source",
      );
    const above = matteChain(places(sequence), source);
    if (above.chain.includes(id) || above.cycle)
      throw new CommandError(
        "rejected",
        `That would make a cycle of mattes: ${[id, source, ...above.chain.slice(0, above.chain.indexOf(id) + 1)].join(" → ")}`,
        "source",
      );
    const depth = above.chain.length + 1 + matteDepthBelow(sequence, id);
    if (depth > MAX_MATTE_DEPTH)
      throw new CommandError(
        "rejected",
        `That would make a chain of ${depth} mattes (at most ${MAX_MATTE_DEPTH})`,
        "source",
      );
    const matte = { type: "matte", source, channel, invert };
    if (at >= 0) components[at] = matte;
    else components.push(matte);
  },
});

/** How deep the clips matted by `id` go (0 when none uses it). */
function matteDepthBelow(sequence: DSequence, id: string, seen = new Set<string>()): number {
  if (seen.has(id)) return 0;
  seen.add(id);
  let deepest = 0;
  for (const track of sequence.tracks)
    for (const clip of track.clips) {
      const matte = (clip.components as Record<string, unknown>[]).find(
        (c) => c["type"] === "matte",
      );
      if (matte?.["source"] === id)
        deepest = Math.max(deepest, 1 + matteDepthBelow(sequence, clip.id, seen));
    }
  return deepest;
}

/** A clip's mask components, in order. */
const masksOf = (clip: { components: unknown[] }) =>
  (clip.components as Record<string, unknown>[]).filter((c) => c["type"] === "mask");

/** An unlocked picture or text clip that can hold masks. */
function maskable(project: DProject, id: string) {
  const { track, clip } = locate(project, id, "clip");
  if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clip");
  if (!matteable(referenceRole(track, clip)))
    throw new CommandError("rejected", "Only picture and text clips have masks", "clip");
  return clip;
}

/**
 * Adds a mask after a clip's others (S7.5), with its id (made by the caller) and how it combines.
 * A clip's one unnamed mask is named first, so every mask of a clip with several has an id.
 */
export const AddMask = defineCommand({
  type: "mask.add",
  payload: z.strictObject({
    clip: Id,
    id: Id,
    shape: z.enum(MASK_SHAPES).exclude(["none"]).default("rectangle"),
    mode: z.enum(MASK_MODES).default("add"),
  }),
  label: () => "Add mask",
  apply: (project, { clip: clipId, id, shape, mode }) => {
    const clip = maskable(project, clipId);
    const masks = masksOf(clip);
    if (masks.some((m) => m["id"] === id))
      throw new CommandError("rejected", `The clip already has a mask ${id}`, "id");
    for (const mask of masks) if (mask["id"] === undefined) mask["id"] = newMaskId(clip);
    // A clip whose only mask has no shape yet takes the new one in its place.
    const empty = masks.length === 1 && (masks[0]?.["shape"] ?? "none") === "none";
    const made = { ...componentDefaults("mask"), id, mode, shape };
    const components = clip.components as Record<string, unknown>[];
    if (empty) components[components.indexOf(masks[0] as Record<string, unknown>)] = made;
    else components.push(made);
  },
});

/** Removes one of a clip's masks by its id (S7.5). */
export const RemoveMask = defineCommand({
  type: "mask.remove",
  payload: z.strictObject({ clip: Id, mask: Id }),
  label: () => "Remove mask",
  apply: (project, { clip: clipId, mask }) => {
    const clip = maskable(project, clipId);
    const components = clip.components as Record<string, unknown>[];
    const at = components.findIndex((c) => c["type"] === "mask" && c["id"] === mask);
    if (at < 0) throw new CommandError("not-found", `The clip has no mask ${mask}`, "mask");
    components.splice(at, 1);
  },
});

/** Moves one of a clip's masks to place `to` among its masks (S7.5): masks combine in order. */
export const MoveMask = defineCommand({
  type: "mask.move",
  payload: z.strictObject({ clip: Id, mask: Id, to: z.int().min(0) }),
  label: () => "Move mask",
  apply: (project, { clip: clipId, mask, to }) => {
    const clip = maskable(project, clipId);
    const components = clip.components as Record<string, unknown>[];
    const masks = masksOf(clip);
    const from = masks.findIndex((m) => m["id"] === mask);
    if (from < 0) throw new CommandError("not-found", `The clip has no mask ${mask}`, "mask");
    if (to >= masks.length)
      throw new CommandError("rejected", `The clip has ${masks.length} masks`, "to");
    // The masks' slots in the component list stay; the masks move between them.
    const slots = masks.map((m) => components.indexOf(m));
    const order = [...masks];
    const [moved] = order.splice(from, 1);
    order.splice(to, 0, moved as Record<string, unknown>);
    slots.forEach((slot, i) => (components[slot] = order[i] as Record<string, unknown>));
  },
});

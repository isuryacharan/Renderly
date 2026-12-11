// Commands for clip references (S7.3, decision 0042): parenting and nulls.

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { componentDefaults } from "./components";
import { MAX_PARENT_DEPTH } from "./evaluate";
import { canParent, keepPlaceUnder, parentChain, referenceRole } from "./references";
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
      const transform = (clip.components as Record<string, unknown>[]).find(
        (c) => c["type"] === "transform",
      );
      if (transform?.["parent"] === id)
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
      let transform = components.find((c) => c["type"] === "transform");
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

/**
 * Adds a null (S7.3): a sourceless clip with a `null` component on the top unlocked effect track
 * that is free over its span, else on a new effect track (`track`) above every track.
 */
export const AddNull = defineCommand({
  type: "null.add",
  payload: z.strictObject({
    sequence: Id,
    /** The new clip's id (made by the caller, so the command is deterministic). */
    id: Id,
    /** The id of the effect track made when none is free. */
    track: Id,
    start: Flicks,
    duration: z.int().positive(),
  }),
  label: () => "Add null",
  apply: (project, { sequence: sequenceId, id, track, start, duration }) => {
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
        clips: [
          {
            id,
            start: from,
            duration: length,
            components: [componentDefaults("transform"), { type: "null" }],
          },
        ],
      }),
    );
  },
});

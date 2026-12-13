// Shape commands (S10.3, decision 0058), one undo step each:
// - `shape.add` puts a shape clip on a video track (overwrite or insert, snapped like any clip);
// - `shape.addNodes` adds nodes to a shape, at a place in its tree;
// - `shape.removeNode` takes a node out with everything under it, its keys and expressions;
// - `shape.moveNode` gives a node another place, in its group or another.
// A node's own fields are plain fields, set and keyed through `component.setMany` and the keyframe
// commands with `component: "shape"` and the field's path ("nodes.<id>.size").

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { componentDefaults } from "./components";
import { Flicks, Id, type Project } from "./schema";
import { shapePathParts, shapeProblems, subtreeOf, type ShapeComponent } from "./shape";
import { ShapeTree } from "./shape-schema";
import { AddClips } from "./timeline-commands";

/** A shape clip's component, on an unlocked track. */
export function shapeOn(project: Draft<Project>, id: string): ShapeComponent {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (!clip) continue;
      if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clip");
      const shape = (clip.components as { type: string }[]).find((c) => c.type === "shape");
      if (!shape) throw new CommandError("rejected", `Clip ${id} is not a shape`, "clip");
      return shape as unknown as ShapeComponent;
    }
  throw new CommandError("not-found", `No clip ${id}`, "clip");
}

/** The list a node sits in: a group's children, or the root for null. */
function listOf(shape: ShapeComponent, parent: string | null): string[] {
  if (parent === null) return shape.root;
  const node = Object.hasOwn(shape.nodes, parent) ? shape.nodes[parent] : undefined;
  if (!node) throw new CommandError("not-found", `The shape has no node ${parent}`, "parent");
  if (node.kind !== "group")
    throw new CommandError("rejected", "Only groups hold other nodes", "parent");
  return node.children;
}

function checked(shape: ShapeComponent): void {
  const [problem] = shapeProblems(shape);
  if (problem) throw new CommandError("rejected", `${problem.path.join(".")} ${problem.message}`);
}

export const AddShape = defineCommand({
  type: "shape.add",
  payload: z.strictObject({
    track: Id,
    mode: z.enum(["overwrite", "insert"]).default("overwrite"),
    /** The new clip's id (made by the caller, so the command is deterministic). */
    id: Id,
    start: Flicks,
    duration: z.int().positive(),
    shape: ShapeTree,
    /** Where the shape's origin sits, as the transform's position (a fraction of the frame). */
    position: z.tuple([z.number(), z.number()]).optional(),
  }),
  label: () => "Add shape",
  apply: (project, input) => {
    const track = project.sequences.flatMap((s) => s.tracks).find((t) => t.id === input.track);
    if (track && track.kind !== "video")
      throw new CommandError("rejected", "A shape goes on a video track", "track");
    const shape = { ...componentDefaults("shape"), ...input.shape };
    checked(shape as unknown as ShapeComponent);
    const transform = {
      ...componentDefaults("transform"),
      ...(input.position ? { position: [...input.position] } : {}),
    };
    AddClips.apply(
      project,
      AddClips.payload.parse({
        track: input.track,
        mode: input.mode,
        clips: [
          {
            id: input.id,
            start: input.start,
            duration: input.duration,
            components: [transform, shape],
          },
        ],
      }),
    );
  },
});

export const AddShapeNodes = defineCommand({
  type: "shape.addNodes",
  payload: z.strictObject({
    clip: Id,
    /** The group they go in; null is the top of the tree. */
    parent: Id.nullable().default(null),
    /** Their place in it, from the top; its end when left out. */
    index: z.int().min(0).optional(),
    /** The new nodes: a tree of their own, its ids new to the shape. */
    shape: ShapeTree,
  }),
  label: () => "Add to shape",
  apply: (project, { clip, parent, index, shape: added }) => {
    const shape = shapeOn(project, clip);
    const list = listOf(shape, parent);
    if (added.root.length === 0)
      throw new CommandError("rejected", "There is nothing to add", "shape");
    for (const id of Object.keys(added.nodes))
      if (Object.hasOwn(shape.nodes, id))
        throw new CommandError("rejected", `The shape has a node ${id} already`, "shape");
    Object.assign(shape.nodes, JSON.parse(JSON.stringify(added.nodes)));
    list.splice(Math.min(index ?? list.length, list.length), 0, ...added.root);
    checked(shape);
  },
});

const without = <T>(record: Record<string, T>, goes: (name: string) => boolean) =>
  Object.fromEntries(Object.entries(record).filter(([name]) => !goes(name)));

/** Takes a node out of the list it is in. */
function detach(shape: ShapeComponent, node: string): void {
  if (!Object.hasOwn(shape.nodes, node))
    throw new CommandError("not-found", `The shape has no node ${node}`, "node");
  for (const list of [
    shape.root,
    ...Object.values(shape.nodes).flatMap((n) => (n.kind === "group" ? [n.children] : [])),
  ]) {
    const at = list.indexOf(node);
    if (at >= 0) list.splice(at, 1);
  }
}

export const RemoveShapeNode = defineCommand({
  type: "shape.removeNode",
  payload: z.strictObject({ clip: Id, node: Id }),
  label: () => "Remove from shape",
  apply: (project, { clip, node }) => {
    const shape = shapeOn(project, clip);
    detach(shape, node);
    const gone = new Set(subtreeOf(shape, node));
    // Whole new records rather than deletions: undo then puts the old ones back as they were, in
    // their order, which a project's bytes have.
    shape.nodes = without(shape.nodes, (id) => gone.has(id));
    // Expressions that drove a number of it go by themselves (`settleLinks`), and those that
    // read one are baked.
    if (shape.keys) {
      const keys = without(shape.keys, (path) => gone.has(shapePathParts(path)?.node ?? ""));
      if (Object.keys(keys).length > 0) shape.keys = keys;
      else delete shape.keys;
    }
  },
});

export const MoveShapeNode = defineCommand({
  type: "shape.moveNode",
  payload: z.strictObject({
    clip: Id,
    node: Id,
    parent: Id.nullable().default(null),
    /** Its place in the new list, counted with the node taken out. */
    index: z.int().min(0),
  }),
  label: () => "Reorder shape",
  apply: (project, { clip, node, parent, index }) => {
    const shape = shapeOn(project, clip);
    if (parent !== null && subtreeOf(shape, node).includes(parent))
      throw new CommandError("rejected", "A group cannot go inside itself", "parent");
    const target = listOf(shape, parent);
    detach(shape, node);
    target.splice(Math.min(index, target.length), 0, node);
    checked(shape);
  },
});

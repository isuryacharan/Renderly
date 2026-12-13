// Shape actions (S10.3): add a shape clip at the playhead, and add a part to the selected shape.
// A new shape goes on the top free video track that is not magnetic (so nothing moves), or a new
// one above everything, in one undo step, and is selected.

import {
  createId,
  flicksPerFrame,
  FLICKS_PER_SECOND,
  isShape,
  isShapeSource,
  type Clip,
  type ShapeNodeInput,
} from "@renderly/core";
import { t } from "../i18n";
import { ADDED_KINDS, newNode, newShape, shapeOf, type AddedKind } from "../shapes/shape";
import type { Action, ActionContext } from "./registry";

/** How long a new shape lasts. */
export const SHAPE_SECONDS = 5;
/** The shapes a person can start from. */
export const NEW_SHAPES = ["rectangle", "ellipse", "star", "polygon", "line"] as const;
type NewShape = (typeof NEW_SHAPES)[number];

/** The action that adds a shape clip; the one that adds a part to the selected shape. */
export const addShapeId = (kind: NewShape) => `shape.add.${kind}`;
export const addPartId = (kind: AddedKind) => `shape.part.${kind}`;

const sequenceOf = (ctx: ActionContext) => {
  const id = ctx.view.get().sequence;
  return ctx.store.project.sequences.find((s) => s.id === id) ?? ctx.store.project.sequences[0];
};

/** The one selected shape clip, when it can be changed. */
export function selectedShape(ctx: ActionContext): Clip | null {
  const [id, ...more] = ctx.view.get().selection;
  if (!id || more.length > 0 || ctx.readOnly) return null;
  const track = sequenceOf(ctx)?.tracks.find((tr) => tr.clips.some((c) => c.id === id));
  const clip = track?.clips.find((c) => c.id === id);
  return clip && !track?.locked && isShape(clip) ? clip : null;
}

/** Adds a shape at the playhead; the new clip's id, or null. */
export function addShape(ctx: ActionContext, kind: NewShape): string | null {
  const sequence = sequenceOf(ctx);
  if (!sequence) return null;
  const frame = flicksPerFrame(sequence.fps);
  const start = Math.round(ctx.view.get().playhead / frame) * frame;
  const duration = Math.round((SHAPE_SECONDS * FLICKS_PER_SECOND) / frame) * frame;
  const free = [...sequence.tracks]
    .reverse()
    .find(
      (track) =>
        track.kind === "video" &&
        !track.locked &&
        !track.magnetic &&
        track.clips.every((c) => c.start + c.duration <= start || c.start >= start + duration),
    );
  const track = free?.id ?? createId();
  const id = createId();
  let problem: string | null = null;
  const dispatch = (command: Parameters<typeof ctx.store.dispatch>[0]) => {
    const result = ctx.store.dispatch(command);
    if (!result.ok) problem = result.error.message;
    return result.ok;
  };
  const ok = ctx.store.transaction(t("shape.addStep"), () => {
    if (
      !free &&
      !dispatch({ type: "track.add", payload: { sequence: sequence.id, id: track, kind: "video" } })
    )
      return false;
    return dispatch({
      type: "shape.add",
      payload: { track, id, start, duration, shape: newShape(kind) },
    });
  });
  if (!ok) {
    if (problem) ctx.notify?.(problem, "danger");
    return null;
  }
  ctx.view.set({ selection: [id] });
  return id;
}

/**
 * Adds a part to the selected shape beside the node `near` (inside it, when it is a group): an
 * outline above it, a paint under it, so a paint covers what it was added to. Without `near` an
 * outline goes to the top and a paint to the bottom. Returns the new node's id, or null.
 */
export function addPart(ctx: ActionContext, kind: AddedKind, near?: string): string | null {
  const clip = selectedShape(ctx);
  const shape = clip && shapeOf(clip);
  if (!clip || !shape) return null;
  const node: ShapeNodeInput = newNode(kind);
  const paint = node.kind === "fill" || node.kind === "stroke";
  const beside = near === undefined ? undefined : shape.nodes[near];
  let parent: string | null = null;
  let index = paint ? shape.root.length : 0;
  if (near !== undefined && beside?.kind === "group") {
    parent = near;
    index = paint ? beside.children.length : 0;
  } else if (near !== undefined && beside) {
    parent =
      Object.entries(shape.nodes).find(
        ([, n]) => n.kind === "group" && n.children.includes(near),
      )?.[0] ?? null;
    const held = parent === null ? undefined : shape.nodes[parent];
    const list = held?.kind === "group" ? held.children : shape.root;
    index = list.indexOf(near) + (paint && isShapeSource(beside.kind) ? 1 : 0);
  }
  const id = createId();
  const result = ctx.store.dispatch({
    type: "shape.addNodes",
    payload: { clip: clip.id, parent, index, shape: { root: [id], nodes: { [id]: node } } },
  });
  if (result.ok) return id;
  ctx.notify?.(result.error.message, "danger");
  return null;
}

const SHAPE_LABELS: Record<NewShape, string> = {
  rectangle: "Add a rectangle",
  ellipse: "Add an ellipse",
  star: "Add a star",
  polygon: "Add a polygon",
  line: "Add a line",
};
const PART_LABELS: Record<AddedKind, string> = {
  rectangle: "Add a rectangle to the shape",
  ellipse: "Add an ellipse to the shape",
  star: "Add a star to the shape",
  polygon: "Add a polygon to the shape",
  line: "Add a line to the shape",
  group: "Add a group to the shape",
  fill: "Add a fill to the shape",
  stroke: "Add a stroke to the shape",
};
const PART_ICONS = { star: "polystar", polygon: "polystar", line: "path" } as const;
const iconOf = (kind: AddedKind) =>
  kind === "star" || kind === "polygon" || kind === "line" ? PART_ICONS[kind] : kind;

export const SHAPE_ACTIONS: readonly Action[] = [
  ...NEW_SHAPES.map((kind): Action => ({
    id: addShapeId(kind),
    label: SHAPE_LABELS[kind],
    group: "Timeline",
    icon: iconOf(kind),
    enabled: (ctx) => !ctx.readOnly && sequenceOf(ctx) !== undefined,
    run: (ctx) => void addShape(ctx, kind),
  })),
  ...ADDED_KINDS.map((kind): Action => ({
    id: addPartId(kind),
    label: PART_LABELS[kind],
    group: "Edit",
    icon: iconOf(kind),
    enabled: (ctx) => selectedShape(ctx) !== null,
    run: (ctx, args) => {
      const near = args?.["near"];
      const id = addPart(ctx, kind, typeof near === "string" ? near : undefined);
      const added = args?.["onAdded"];
      if (id && typeof added === "function") (added as (id: string) => void)(id);
    },
  })),
];

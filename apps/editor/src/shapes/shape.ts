// What the editor says of a shape clip (S10.3): its nodes' names, the nodes a new shape starts
// with, and how much of the frame it covers.

import {
  componentDefaults,
  createId,
  isShapeSource,
  shapeRows,
  type Clip,
  type ContentShare,
  type Sequence,
  type ShapeComponent,
  type ShapeNode,
  type ShapeNodeInput,
} from "@renderly/core";
import { shapeBounds } from "@renderly/engine";
import type { IconName } from "@renderly/ui/react";
import { t } from "../i18n";
import { shownClip } from "../links/properties";

/** A clip's shape component, every field it does not set at its default. */
export function shapeOf(clip: Clip): ShapeComponent | undefined {
  const found = clip.components.find((c) => (c as { type: string }).type === "shape");
  return found === undefined
    ? undefined
    : ({ ...componentDefaults("shape"), ...found } as unknown as ShapeComponent);
}

export const NODE_ICONS: Record<ShapeNode["kind"], IconName> = {
  group: "group",
  rectangle: "rectangle",
  ellipse: "ellipse",
  polystar: "polystar",
  path: "path",
  fill: "fill",
  stroke: "stroke",
};

/** A node's name: the one it was given, else what it is. */
export const nodeName = (node: ShapeNode): string =>
  node.name || t(node.kind === "polystar" ? `shape.kind.${node.shape}` : `shape.kind.${node.kind}`);

/** A shape clip's name: the one thing it draws, or "Shape" for several. */
export function shapeLabel(clip: Clip): string {
  const shape = shapeOf(clip);
  const sources = shape ? shapeRows(shape).filter((row) => isShapeSource(row.node.kind)) : [];
  return sources.length === 1 && sources[0] ? nodeName(sources[0].node) : t("shape.name");
}

/** The kinds of node a person can add. */
export const ADDED_KINDS = [
  "rectangle",
  "ellipse",
  "star",
  "polygon",
  "line",
  "group",
  "fill",
  "stroke",
] as const;
export type AddedKind = (typeof ADDED_KINDS)[number];

/** A new node of a kind, as the shape commands take it. */
export function newNode(kind: AddedKind): ShapeNodeInput {
  switch (kind) {
    case "star":
      return { kind: "polystar", shape: "star" };
    case "polygon":
      return { kind: "polystar", shape: "polygon", points: 6 };
    case "line":
      return {
        kind: "path",
        vertices: [
          [-200, 0, 0, 0, 0, 0],
          [200, 0, 0, 0, 0, 0],
        ],
      };
    default:
      return { kind };
  }
}

/** A new shape's tree: the outline and what paints it (a line is stroked, the rest filled). */
export function newShape(kind: AddedKind): {
  root: string[];
  nodes: Record<string, ShapeNodeInput>;
} {
  const [source, paint] = [createId(), createId()];
  return {
    root: [source, paint],
    nodes: { [source]: newNode(kind), [paint]: { kind: kind === "line" ? "stroke" : "fill" } },
  };
}

/** The share of the frame a shape clip's paints cover at `playhead`; null when they paint nothing. */
export function shapeShare(clip: Clip, sequence: Sequence, playhead: number): ContentShare | null {
  const shape = shapeOf(shownClip(sequence, clip));
  const local = Math.min(clip.duration - 1, Math.max(0, playhead - clip.start));
  const box = shape && shapeBounds(shape, local);
  if (!box) return null;
  // Style units to shares of the frame.
  const unit = Math.min(sequence.width, sequence.height) / 1080;
  const [x0, y0, x1, y1] = box;
  const [w, h] = [((x1 - x0) * unit) / sequence.width, ((y1 - y0) * unit) / sequence.height];
  if (!(w > 0 && h > 0)) return null;
  return [
    w,
    h,
    ((x0 + x1) / 2) * (unit / sequence.width),
    ((y0 + y1) / 2) * (unit / sequence.height),
  ];
}

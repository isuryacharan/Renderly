// A shape clip's tree (core shape.ts, decision 0058) → the paints the rasteriser draws
// (shape-scene.ts). Pure. A paint covers every source before it in its group, those of groups
// before it included; its stroke and its gradient are made in its group's space, and placed with
// it. A group's opacity goes into each of its paints.
//
// Outlines are flattened for the size they are drawn at, in steps of a power of two, so a picture
// depends on its own placement only, never on the frames drawn before it. Outlines of sources
// that did not change are kept: a source's node is the same object from frame to frame unless it
// is keyed (core `shapeAt`).

import {
  placedMatrix,
  shapeAt,
  type GraphShape,
  type ShapeNode,
  type ShapeTree,
} from "@renderly/core";
import {
  arcStep,
  boundsOf,
  dashes,
  ellipse,
  flatten,
  IDENTITY,
  maxScale,
  multiply,
  placement,
  polystar,
  rectangle,
  strokeOutline,
  transformContour,
  type Affine,
  type Bounds,
  type Contour,
  type Polyline,
} from "@renderly/vector";
import type { Size } from "./layout";
import { Ramps, shapePaint, type Ink, type ShapePaint, type ShapeScene } from "./shape-scene";
import type { Transform } from "./timeline";

type Node<K extends ShapeNode["kind"]> = Extract<ShapeNode, { kind: K }>;
type PaintNode = Node<"fill" | "stroke">;
type SourceNode = Node<"rectangle" | "ellipse" | "polystar" | "path">;

/** How far, in output pixels, a flattened curve may be from the curve. */
const TOLERANCE = 0.05;

/** Style units → frame pixels: the shape's origin is the layer's centre. */
export function shapeView(t: Transform, size: Size): Affine {
  const m = placedMatrix(t, size.width, size.height);
  const unit = Math.min(size.width, size.height) / 1080;
  return [m[0] * unit, m[3] * unit, m[1] * unit, m[4] * unit, m[2], m[5]];
}

export function sourceContour(node: SourceNode): Contour {
  switch (node.kind) {
    case "rectangle":
      return rectangle(node.position, node.size, node.radius);
    case "ellipse":
      return ellipse(node.position, node.size);
    case "polystar":
      return polystar({ ...node, star: node.shape === "star", points: Math.floor(node.points) });
    case "path":
      return { closed: node.closed, vertices: node.vertices };
  }
}

/** A source as a paint sees it: the groups between them, outermost first, and their placement. */
interface Placed {
  node: SourceNode;
  path: readonly Node<"group">[];
  matrix: Affine;
}

interface Kept {
  from: readonly unknown[];
  lines: Polyline[];
}
/** Outlines by their first source's node: gone with it. */
const kept = new WeakMap<object, Kept[]>();
const MAX_KEPT = 8;

/** `make()`, or what it made the last time for the same `from` (compared one by one). */
function keep(owner: object, from: readonly unknown[], make: () => Polyline[]): Polyline[] {
  const list = kept.get(owner);
  const found = list?.find(
    (k) => k.from.length === from.length && k.from.every((v, i) => v === from[i]),
  );
  if (found) return found.lines;
  const made = { from, lines: make() };
  if (!list) kept.set(owner, [made]);
  else {
    list.unshift(made);
    if (list.length > MAX_KEPT) list.pop();
  }
  return made.lines;
}

/**
 * The outlines a paint fills, in its group's space; `scale` is that space's in the frame. `still`:
 * none of the nodes it is made of was made for this frame, so it is worth keeping (keeping the
 * others would never be used, and cost the collector more than making them).
 */
function outlinesOf(
  paint: PaintNode,
  sources: readonly Placed[],
  scale: number,
  still: (node: ShapeNode) => boolean,
): Polyline[] {
  const first = sources[0];
  if (!first || !(scale > 0) || !Number.isFinite(scale)) return [];
  // Less a hair: a turned shape's scale can round to just above 1, which is not twice the size.
  const tolerance = TOLERANCE / 2 ** Math.ceil(Math.log2(scale) - 1e-6);
  const stroke = paint.kind === "stroke" ? paint : null;
  if (stroke && !(stroke.width > 0)) return [];
  const style = stroke
    ? [
        stroke.width,
        stroke.cap,
        stroke.join,
        stroke.miterLimit,
        stroke.dashOffset,
        ...stroke.dashes,
      ]
    : [];
  const make = () => {
    const turn = stroke ? arcStep(stroke.width / 2, tolerance) : undefined;
    const lines = sources.map(({ node, path, matrix }) => {
      const contour = sourceContour(node);
      return flatten(
        path.length > 0 ? transformContour(contour, matrix) : contour,
        tolerance,
        turn,
      );
    });
    if (!stroke) return lines;
    const dashed = stroke.dashes.some((d) => d > 0)
      ? lines.flatMap((line) => dashes(line, stroke.dashes, stroke.dashOffset))
      : lines;
    return dashed.flatMap((line) => strokeOutline(line, stroke, tolerance));
  };
  if (!sources.every((s) => still(s.node) && s.path.every(still))) return make();
  const from = [tolerance, ...style, ...sources.flatMap((s) => [s.node, ...s.path])];
  return keep(first.node, from, make);
}

const inkOf = (paint: PaintNode): Ink =>
  paint.paint === "solid"
    ? { kind: "solid", color: paint.color }
    : {
        kind: paint.paint,
        stops: paint.stops,
        start: paint.start,
        end: paint.end,
        highlight: paint.highlight,
        highlightAngle: paint.highlightAngle,
      };

/**
 * A shape's tree placed by `view` (its units to the frame's pixels). `stored` holds the nodes as
 * they are kept from frame to frame, when `tree` was made from them for a time (core `shapeAt`).
 */
export function treeScene(
  tree: ShapeTree,
  view: Affine,
  size: Size,
  stored: ShapeTree["nodes"] = tree.nodes,
): ShapeScene {
  const made = new Set(
    Object.keys(tree.nodes).flatMap((id) => {
      const node = tree.nodes[id];
      return node && node !== stored[id] ? [node] : [];
    }),
  );
  const still = (node: ShapeNode) => !made.has(node);
  const ramps = new Ramps();
  // Top first, as the tree lists them.
  const paints: ShapePaint[] = [];
  const walk = (ids: readonly string[], place: Affine, opacity: number): Placed[] => {
    const sources: Placed[] = [];
    for (const id of ids) {
      const node = tree.nodes[id];
      if (!node?.enabled) continue;
      if (node.kind === "group") {
        const own = placement(node);
        for (const s of walk(node.children, multiply(place, own), opacity * node.opacity))
          sources.push({ node: s.node, path: [node, ...s.path], matrix: multiply(own, s.matrix) });
      } else if (node.kind === "fill" || node.kind === "stroke") {
        const alpha = opacity * node.opacity;
        if (alpha <= 0) continue;
        const paint = shapePaint(
          outlinesOf(node, sources, maxScale(place), still),
          place,
          node.kind === "fill" ? node.rule : "nonzero",
          inkOf(node),
          alpha,
          size,
          ramps,
        );
        if (paint) paints.push(paint);
      } else sources.push({ node, path: [], matrix: IDENTITY });
    }
    return sources;
  };
  walk(tree.root, view, 1);
  return { paints: paints.reverse(), ...ramps.finish() };
}

/**
 * The box around what a shape paints at clip time `time`, in its own units (the tangents' ends and
 * a stroke's miters aside): x0, y0, x1, y1, or null when it paints nothing.
 */
export function shapeBounds(shape: GraphShape, time: number): Bounds | null {
  const tree = shapeAt(shape, time);
  let box: Bounds | null = null;
  const walk = (ids: readonly string[], place: Affine): Contour[] => {
    const sources: Contour[] = [];
    for (const id of ids) {
      const node = tree.nodes[id];
      if (!node?.enabled) continue;
      if (node.kind === "group")
        sources.push(...walk(node.children, multiply(place, placement(node))));
      else if (node.kind === "fill" || node.kind === "stroke") {
        const b = node.opacity > 0 ? boundsOf(sources) : null;
        if (!b) continue;
        const grow = node.kind === "stroke" ? (node.width / 2) * maxScale(place) : 0;
        box = [
          Math.min(box?.[0] ?? Infinity, b[0] - grow),
          Math.min(box?.[1] ?? Infinity, b[1] - grow),
          Math.max(box?.[2] ?? -Infinity, b[2] + grow),
          Math.max(box?.[3] ?? -Infinity, b[3] + grow),
        ];
      } else sources.push(transformContour(sourceContour(node), place));
    }
    return sources;
  };
  walk(tree.root, IDENTITY);
  return box;
}

/** A shape clip's scene at clip time `time`, placed in a frame of `size`. */
export const shapeSceneAt = (
  shape: GraphShape,
  time: number,
  transform: Transform,
  size: Size,
): ShapeScene => treeScene(shapeAt(shape, time), shapeView(transform, size), size, shape.nodes);

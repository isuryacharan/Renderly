// Shapes (S10.3, decision 0058): reading the tree, and what it looks like at a time. Pure.

import { drivableRange } from "./components";
import { isHexColour, keyToColour, valueAt, type Key } from "./keyframes";
import { getPath, hasPath, pathParts, setPath } from "./paths";
import {
  MAX_SHAPE_DEPTH,
  MAX_SHAPE_NODES,
  type ShapeNode,
  type ShapeNodeKind,
  type ShapeTree,
} from "./shape-schema";
import { isAnimatable } from "./text";

/** A shape clip's `shape` component. */
export interface ShapeComponent extends ShapeTree {
  type: "shape";
  keys?: Record<string, Key[]>;
}

/** A shape clip's shape as the graph keeps it; `frameAt` resolves it into a `ShapeTree`. */
export interface GraphShape extends ShapeTree {
  keys?: Record<string, Key[]>;
}

export const SHAPE_SOURCES: readonly ShapeNodeKind[] = ["rectangle", "ellipse", "polystar", "path"];
export const isShapeSource = (kind: ShapeNodeKind) => SHAPE_SOURCES.includes(kind);
export const isShapePaint = (kind: ShapeNodeKind) => kind === "fill" || kind === "stroke";

/** The path of a node's field, as keys, expressions and `component.setMany` name it. */
export const shapePath = (node: string, field: string) => `nodes.${node}.${field}`;

/** The node a path is about, and the field inside it; null for another path. */
export function shapePathParts(path: string): { node: string; field: string } | null {
  const [head, node, ...rest] = pathParts(path);
  return head === "nodes" && node !== undefined && rest.length > 0
    ? { node, field: rest.join(".") }
    : null;
}

export interface ShapeRow {
  id: string;
  node: ShapeNode;
  /** 0 at the root. */
  depth: number;
  /** Null at the root. */
  parent: string | null;
  /** Its place among its parent's children. */
  index: number;
}

/** Every node in the order they are listed, top first, groups before their children. */
export function shapeRows(tree: ShapeTree): ShapeRow[] {
  const rows: ShapeRow[] = [];
  const walk = (ids: readonly string[], parent: string | null, depth: number) =>
    ids.forEach((id, index) => {
      const node = tree.nodes[id];
      if (!node || depth > MAX_SHAPE_DEPTH) return;
      rows.push({ id, node, depth, parent, index });
      if (node.kind === "group") walk(node.children, id, depth + 1);
    });
  walk(tree.root, null, 0);
  return rows;
}

/** A node's id and those of everything under it. */
export function subtreeOf(tree: ShapeTree, id: string): string[] {
  const node = tree.nodes[id];
  return [id, ...(node?.kind === "group" ? node.children.flatMap((c) => subtreeOf(tree, c)) : [])];
}

const limits = new Map<string, ReturnType<typeof drivableRange>>();

/** The range of a node's field, whichever its node (fields of one name share their range). */
function limitOf(path: string) {
  const field = pathParts(path).slice(2).join(".");
  let limit = limits.get(field);
  if (limit === undefined) {
    limit =
      drivableRange("shape", path) ??
      drivableRange("shape", `${path}.x`) ?? // a pair's elements
      null;
    limits.set(field, limit);
  }
  return limit;
}

/** The tree at clip time `t`: keyed values applied, kept in their ranges. */
export function shapeAt(shape: GraphShape, t: number): ShapeTree {
  const { keys, root, nodes: stored } = shape;
  const entries = Object.entries(keys ?? {});
  if (entries.length === 0) return { root, nodes: stored };
  const nodes = { ...stored };
  const copied = new Set<string>();
  for (const [path, list] of entries) {
    const at = shapePathParts(path);
    const node = at && nodes[at.node];
    if (!at || !node || list.length === 0) continue;
    if (!copied.has(at.node)) {
      // The vertices are only read: a path with many is not copied for a moving width.
      const vertices = node.kind === "path" && !at.field.startsWith("vertices");
      nodes[at.node] = vertices ? { ...node } : (JSON.parse(JSON.stringify(node)) as ShapeNode);
      copied.add(at.node);
    }
    const value = valueAt(list, t);
    if (isHexColour(getPath(nodes[at.node], at.field))) {
      setPath(nodes[at.node], at.field, keyToColour(Array.isArray(value) ? value : [value]));
      continue;
    }
    const limit = limitOf(path);
    const fix = (v: number) =>
      Number.isFinite(v)
        ? Math.min(limit?.max ?? Infinity, Math.max(limit?.min ?? -Infinity, v))
        : 0;
    setPath(nodes[at.node], at.field, Array.isArray(value) ? value.map(fix) : fix(value));
  }
  return { root, nodes };
}

/** What the schema cannot say about a shape: a tree, each node in one place, keys that work. */
export function shapeProblems(shape: GraphShape): { path: (string | number)[]; message: string }[] {
  const problems: { path: (string | number)[]; message: string }[] = [];
  const count = Object.keys(shape.nodes).length;
  if (count > MAX_SHAPE_NODES)
    problems.push({ path: ["nodes"], message: `holds more than ${MAX_SHAPE_NODES} nodes` });
  const seen = new Set<string>();
  const walk = (ids: readonly string[], path: (string | number)[], depth: number) => {
    if (depth > MAX_SHAPE_DEPTH) {
      problems.push({ path, message: `nests more than ${MAX_SHAPE_DEPTH} groups deep` });
      return;
    }
    ids.forEach((id, i) => {
      const node = Object.hasOwn(shape.nodes, id) ? shape.nodes[id] : undefined;
      if (!node) problems.push({ path: [...path, i], message: "names no node" });
      else if (seen.has(id))
        problems.push({ path: [...path, i], message: "names a node that has a place already" });
      else {
        seen.add(id);
        if (node.kind === "group") walk(node.children, ["nodes", id, "children"], depth + 1);
      }
    });
  };
  walk(shape.root, ["root"], 0);
  for (const id of Object.keys(shape.nodes))
    if (!seen.has(id)) problems.push({ path: ["nodes", id], message: "has no place in the tree" });
  for (const path of Object.keys(shape.keys ?? {}))
    if (!shapePathParts(path) || !hasPath(shape, path))
      problems.push({ path: ["keys", path], message: "names nothing of the shape" });
    else if (!isAnimatable(getPath(shape, path)))
      problems.push({ path: ["keys", path], message: "cannot be animated" });
  return problems;
}

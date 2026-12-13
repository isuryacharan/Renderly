// The shape model's schema (S10.3, decision 0058). Pure Zod, so components.ts can register the
// `shape` component from it.
//
// A shape is a tree kept flat: `nodes` by id, `root` and each group's `children` listing ids, the
// first drawn on top. Keeping nodes by id is what lets keys, expressions and links name one
// ("nodes.<id>.size") and go on naming it when it moves in the tree.
//
// A paint fills or strokes every source before it in its group, those of groups before it
// included. Lengths are style units, as a text's: 1/1080 of the frame's shorter side, from the
// layer's centre, x right and y down. Angles are degrees clockwise.

import { z } from "./zod";
import { ID_PATTERN } from "./ids";
import { Colour } from "./text-schema";

/** The most nodes one shape holds, and the deepest its groups nest. */
export const MAX_SHAPE_NODES = 2000;
export const MAX_SHAPE_DEPTH = 16;
/** The most vertices of one path. */
export const MAX_VERTICES = 10_000;

const NodeId = z.string().regex(ID_PATTERN, "must be a 16-character id");
const Point = z.tuple([z.number(), z.number()]);
const Length = z.number().min(0).max(40_000);
const Share = z.number().min(0).max(1);

const common = {
  /** "" for none: what the node is. */
  name: z.string().max(128).default(""),
  enabled: z.boolean().default(true),
};

/**
 * Groups nodes under one placement: `anchor` goes to `position`, scaled (1 is no change, below 0
 * mirrors), skewed along `skewAxis` and turned about it. `opacity` multiplies into each paint.
 */
const Group = z.strictObject({
  kind: z.literal("group"),
  ...common,
  children: z.array(NodeId).default([]),
  position: Point.default([0, 0]),
  anchor: Point.default([0, 0]),
  scale: Point.default([1, 1]),
  rotation: z.number().default(0),
  skew: z.number().min(-89).max(89).default(0),
  skewAxis: z.number().default(0),
  opacity: Share.default(1),
});

const Rectangle = z.strictObject({
  kind: z.literal("rectangle"),
  ...common,
  /** Its centre. */
  position: Point.default([0, 0]),
  size: z.tuple([Length, Length]).default([400, 400]),
  /** Of its corners; at most half its shorter side counts. */
  radius: Length.default(0),
});

const Ellipse = z.strictObject({
  kind: z.literal("ellipse"),
  ...common,
  position: Point.default([0, 0]),
  size: z.tuple([Length, Length]).default([400, 400]),
});

export const POLYSTAR_SHAPES = ["star", "polygon"] as const;

const Polystar = z.strictObject({
  kind: z.literal("polystar"),
  ...common,
  shape: z.enum(POLYSTAR_SHAPES).default("star"),
  position: Point.default([0, 0]),
  /** A fraction is dropped. */
  points: z.number().min(3).max(200).default(5),
  rotation: z.number().default(0),
  outerRadius: Length.default(220),
  /** Stars only, as is its roundness. */
  innerRadius: Length.default(100),
  /** 0 sharp; 1 as round as a circle through the points; more or less bulges. */
  outerRoundness: z.number().min(-5).max(5).default(0),
  innerRoundness: z.number().min(-5).max(5).default(0),
});

/** One contour: [x, y, in x, in y, out x, out y] per vertex, tangents relative to the point. */
const Path = z.strictObject({
  kind: z.literal("path"),
  ...common,
  closed: z.boolean().default(false),
  vertices: z
    .array(z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()]))
    .max(MAX_VERTICES)
    .default([]),
});

export const PAINT_KINDS = ["solid", "linear", "radial"] as const;
export const FILL_RULE_NAMES = ["nonzero", "evenodd"] as const;
export const STROKE_CAPS = ["butt", "round", "square"] as const;
export const SHAPE_JOINS = ["miter", "round", "bevel"] as const;

const paint = {
  ...common,
  paint: z.enum(PAINT_KINDS).default("solid"),
  /** Of a solid paint. */
  color: Colour.default("#ffffff"),
  stops: z
    .array(z.strictObject({ at: Share, color: Colour }))
    .min(2)
    .max(32)
    .default(() => [
      { at: 0, color: "#ffffff" },
      { at: 1, color: "#808080" },
    ]),
  /** A gradient's ends (linear), or its centre and a point of its edge (radial). */
  start: Point.default([-200, 0]),
  end: Point.default([200, 0]),
  /** Radial: how far its bright point is from the centre, as a share of the radius, ... */
  highlight: z.number().min(-1).max(1).default(0),
  /** ... and which way, from the line start to end. */
  highlightAngle: z.number().default(0),
  opacity: Share.default(1),
};

const FillNode = z.strictObject({
  kind: z.literal("fill"),
  ...paint,
  rule: z.enum(FILL_RULE_NAMES).default("nonzero"),
});

const StrokeNode = z.strictObject({
  kind: z.literal("stroke"),
  ...paint,
  width: Length.default(12),
  cap: z.enum(STROKE_CAPS).default("round"),
  join: z.enum(SHAPE_JOINS).default("round"),
  /** The longest miter, in stroke widths. */
  miterLimit: z.number().min(1).max(100).default(4),
  /** Lengths on and off in turn; none is a solid line. */
  dashes: z.array(Length).max(16).default([]),
  dashOffset: z.number().default(0),
});

export const ShapeNode = z.discriminatedUnion("kind", [
  Group,
  Rectangle,
  Ellipse,
  Polystar,
  Path,
  FillNode,
  StrokeNode,
]);
export type ShapeNode = z.output<typeof ShapeNode>;
export type ShapeNodeInput = z.input<typeof ShapeNode>;
export type ShapeNodeKind = ShapeNode["kind"];
export type ShapeGroup = Extract<ShapeNode, { kind: "group" }>;
export type ShapeSource = Extract<
  ShapeNode,
  { kind: "rectangle" | "ellipse" | "polystar" | "path" }
>;
export type ShapePaintNode = Extract<ShapeNode, { kind: "fill" | "stroke" }>;

export const shapeFields = {
  root: z.array(NodeId).default([]),
  nodes: z.record(NodeId, ShapeNode).default({}),
};
export const ShapeTree = z.strictObject(shapeFields);
export type ShapeTree = z.output<typeof ShapeTree>;

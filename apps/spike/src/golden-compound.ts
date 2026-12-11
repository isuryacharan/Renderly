// Golden frames of compound clips (S7.2, decision 0041): nested layers inlined through their
// chain of placements, or isolated into an intermediate picture when the compound's own stages
// need the group, against the CPU reference.

import {
  groupDraws,
  isGroup,
  nestAt,
  type ChainLink,
  type DrawGroup,
  type Nest,
  type Placement,
} from "@renderly/core";
import { toTransform, type Image, type ReferenceLayer, type Transform } from "@renderly/engine";

type TransformInput = Parameters<typeof toTransform>[0];

export interface CompoundCase {
  layers: ReferenceLayer[];
  /** What the frame must equal, when not the reference of `layers` (the same layers un-nested). */
  reference?: ReferenceLayer[];
}

/** A layer as the evaluator lowers it: its own picture and transform, and its chain. */
interface Placed {
  layer: ReferenceLayer;
  chain?: ChainLink[];
}

/** A compound clip as a chain link, at the identity clock, in a frame of `size` like its own. */
function link(id: string, input: TransformInput, size: readonly [number, number]): ChainLink {
  return {
    id,
    transform: toTransform(input) as ChainLink["transform"],
    clock: { from: 0, at: 0, rate: 1 },
    frame: size,
    nested: size,
    start: 0,
    end: 705_600_000,
  };
}

/** The frame's layers as the engine groups them (core `groupDraws`, as `frameDraws` does). */
function frame(placed: Placed[]): ReferenceLayer[] {
  const t = 0;
  const grouped = groupDraws(
    placed,
    (p) => p.chain,
    (p) => ({ blend: p.layer.transform.blend, adjustment: p.layer.adjustment === true }),
    (p, k) => ({
      ...p,
      layer: {
        ...p.layer,
        transform: { ...p.layer.transform, opacity: p.layer.transform.opacity * k },
      },
    }),
    t,
  );
  const lower = (item: Placed | DrawGroup<Placed>): ReferenceLayer => {
    if (isGroup(item)) {
      const members = item.members.map(lower);
      return {
        image: members[0]?.image as Image,
        transform: item.transform as Transform,
        box: item.box,
        group: { layers: members, depth: item.depth },
      };
    }
    const nest = nestAt(item.chain, t);
    return nest ? { ...item.layer, transform: { ...item.layer.transform, nest } } : item.layer;
  };
  return grouped.map(lower);
}

/** The 800% zoom of the first compound case as a nest, for layers drawn by others (texts). */
export function zoomNest(width: number, height: number) {
  return nestAt([link("zoom", { x: -0.7, scale: 8 }, [width, height])], 0) as Nest;
}

export function compoundCases(
  base: Image,
  overlay: Image,
  negative: Image,
  width: number,
  height: number,
): Record<string, CompoundCase> {
  const size = [width, height] as const;
  const layer = (image: Image, input: TransformInput = {}): ReferenceLayer => ({
    image,
    transform: toTransform(input),
  });
  const zoom = link("zoom", { x: -0.7, scale: 8 }, size);
  const half = link("half", { opacity: 0.5, scale: 0.9, rotation: 4 }, size);
  const multiply = link("mul", { scale: 0.8, x: 0.05 }, size);
  const cropped = link(
    "crop",
    { scale: 0.9, rotation: 8, cropLeft: 0.2, cropTop: 0.1, cropRight: 0.05 },
    size,
  );
  const a = link("a", { rotation: 6, scale: 0.85 }, size);
  const b = link("a/b", { x: 0.08, cropRight: 0.15, opacity: 0.6 }, size);
  const c = link("a/b/c", { scale: 0.9, rotation: -12 }, size);
  const turned = link("turn", { scale: 0.85, rotation: 9, x: 0.04 }, size);
  // A compound with a matte of its own (its link carries it, so it is drawn isolated).
  const mattedLink: ChainLink = {
    ...link("matted", { scale: 0.9, rotation: -5 }, size),
    matte: { source: "src", channel: "alpha", invert: false, start: 0, end: 705_600_000 },
  };
  // A parent's placement at the frame's time (what core's `withParents` gives the layer).
  const parent = (input: TransformInput): Placement => {
    const t = toTransform(input);
    const { x, y, scaleX, scaleY, rotation, anchorX, anchorY, flipX, flipY } = t;
    return { x, y, scaleX, scaleY, rotation, anchorX, anchorY, flipX, flipY };
  };
  return {
    // The layer inside is sampled once, at its final size: like the same layer placed directly.
    "compound: a picture under an 800% zoom, as the same layer un-nested": {
      layers: frame([
        { layer: layer(base) },
        { layer: layer(overlay, { x: 0.1, scale: 0.25 }), chain: [zoom] },
      ]),
      reference: [layer(base), layer(overlay, { x: 0.1, scale: 2 })],
    },
    "compound: opacity 0.5 over two overlapping layers, isolated": {
      layers: frame([
        { layer: layer(base) },
        { layer: layer(overlay, { x: -0.1, scale: 0.7 }), chain: [half] },
        { layer: layer(negative, { x: 0.15, scale: 0.6, rotation: 10 }), chain: [half] },
      ]),
    },
    "compound: a nested multiply layer stops at the compound's bottom": {
      layers: frame([
        { layer: layer(base) },
        { layer: layer(negative, { scale: 0.7 }), chain: [multiply] },
        { layer: layer(overlay, { x: 0.1, scale: 0.8, blend: "multiply" }), chain: [multiply] },
      ]),
    },
    "compound: cropped and turned, its layers clipped to its box": {
      layers: frame([
        { layer: layer(base) },
        { layer: layer(overlay, { x: -0.15, scale: 0.8 }), chain: [cropped] },
        { layer: layer(negative, { x: 0.3, scale: 0.5 }), chain: [cropped] },
      ]),
    },
    // S7.3 inside S7.2: the world matrix is O · F · P · L, the parent inside the chain.
    "compound: a parented clip inside a turned compound": {
      layers: frame([
        { layer: layer(base) },
        {
          layer: {
            image: overlay,
            transform: {
              ...toTransform({ x: 0.1, scaleX: 0.5, scaleY: 0.6, rotation: 12 }),
              parents: [parent({ x: -0.08, y: 0.05, scale: 1.2, rotation: -30, flipX: true })],
            },
          },
          chain: [turned],
        },
      ]),
    },
    // S7.5 inside S7.2: the source is inlined through the same chain and not drawn itself.
    "compound: a luma matte inside a turned compound": {
      layers: frame([
        { layer: layer(base) },
        {
          layer: {
            image: negative,
            transform: toTransform({ x: 0.03, scaleX: 0.9, scaleY: 0.85, rotation: -6 }),
            matte: {
              source: {
                image: base,
                transform: {
                  ...toTransform({ x: 0.08, scale: 0.75, rotation: -20, flipX: true }),
                  nest: nestAt([turned], 0) as Nest,
                },
              },
              channel: "luma",
              invert: false,
            },
          },
          chain: [turned],
        },
      ]),
    },
    // A compound's own matte isolates it (decision 0041): the group is matted as a whole.
    "compound: a compound's own alpha matte, isolated": {
      layers: frame([
        { layer: layer(base) },
        { layer: layer(overlay, { x: -0.1, scale: 0.7 }), chain: [mattedLink] },
        { layer: layer(negative, { x: 0.15, scale: 0.6, rotation: 10 }), chain: [mattedLink] },
      ]).map((l) =>
        l.group
          ? {
              ...l,
              matte: {
                source: layer(overlay, { x: 0.05, scaleX: 0.8, scaleY: 0.7, rotation: 14 }),
                channel: "alpha" as const,
                invert: false,
              },
            }
          : l,
      ),
    },
    "compound: three levels of nesting": {
      layers: frame([
        { layer: layer(base) },
        { layer: layer(negative, { x: -0.2, scale: 0.6 }), chain: [b, a] },
        { layer: layer(overlay, { x: 0.15, scale: 0.7 }), chain: [c, b, a] },
      ]),
    },
  };
}

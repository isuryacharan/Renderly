/**
 * Compound clips (S7.2, decision 0041). A compound clip's sequence is inlined into its parent: each
 * nested clip is drawn through a chain of outer placements, innermost first. A link is the
 * compound clip's transform and keys, the clock that gives its clip time at a timeline time of the
 * sequence being played, and the fit that maps the nested frame into the parent's frame-sized
 * layer. At a time the chain multiplies into one matrix (`nestAt`), carried on the nested layer's
 * transform (`LayerTransform.nest`), and every drawing path places a layer through
 * `placedMatrix`, so a source is resampled once, at its final size.
 *
 * Parenting (decision 0042) adds links inside the chain; cameras (decision 0043, camera.ts) put
 * their view in front of each level.
 */

import { viewAt, type CameraLink } from "./camera";
import { ADJUST_FIELDS, type BlendMode } from "./components";
import {
  placementAt,
  transformAt,
  withParents,
  type Fit,
  type GraphMatte,
  type ParentLink,
  type LayerTransform,
  type Placement,
  type TransformKeys,
} from "./evaluate";
import {
  applyMatrix,
  composeMatrices,
  layerMatrix,
  matrixScale,
  multiplyMatrices,
  scalingMatrix,
  translationMatrix,
  IDENTITY_MATRIX,
  type Mat3,
} from "./matrix";
import { motionMatrices } from "./motion";

/** How deep compound clips may nest (a sequence at depth 8 may hold no compound). */
export const MAX_NESTING = 8;

/** The most clip planes a layer program tests: four nesting levels of boxes. */
export const MAX_CLIP_PLANES = 16;

/**
 * A clock: a clip's own time at timeline time `t` of the sequence being played is
 * `at + round(rate × (t − from))`. Speed 1 throughout gives `t − start` exactly; `rate` 0 is a
 * freeze (the time is `at` throughout).
 */
export interface Clock {
  from: number;
  at: number;
  rate: number;
}

export const clockAt = (clock: Clock, t: number) =>
  Math.round(clock.rate === 0 ? clock.at : clock.at + clock.rate * (t - clock.from));

/** One outer placement of an inlined layer: a compound clip as it sits in its parent. */
export interface ChainLink {
  /** Stable for this use of the compound clip: its path of compound clip ids, outermost first. */
  id: string;
  /** The compound clip's transform (placement, crop, opacity, blend, effects, mask...). */
  transform: LayerTransform;
  keys?: TransformKeys;
  /**
   * The compound clip's parents (S7.3, decision 0042), in its own sequence, their times counted
   * from its start: it is placed through them at its own time, inside the links outside it.
   */
  parents?: ParentLink[];
  /**
   * The compound clip's track matte (S7.5), its span on the played timeline: the compound is
   * then drawn isolated and the matte applied to its picture (decision 0041).
   */
  matte?: GraphMatte;
  /** The cameras filming the compound clip in its own sequence (S7.4), lowest first. */
  cameras?: readonly CameraLink[];
  /** The compound clip's own time at a timeline time of the played sequence. */
  clock: Clock;
  /** The frame the compound sits in (its parent sequence's size) and the nested sequence's. */
  frame: readonly [number, number];
  nested: readonly [number, number];
  /** The compound's start and end on the played sequence's timeline (its clip effects' time). */
  start: number;
  end: number;
}

/**
 * A nested layer's outer placement at one time: `outer` maps the innermost nested frame (pixels
 * from its top-left) to the played frame (pixels of `frame`, from its top-left). `planes` keep
 * what lies inside every enclosing compound's box less its crop: each (a, b, c) keeps
 * a x + b y + c ≥ 0 in pixels of `frame`.
 */
export interface Nest {
  outer: Mat3;
  size: readonly [number, number];
  frame: readonly [number, number];
  planes: number[];
}

/** How a nested frame of `nested` fills a parent layer of `frame`: scale per axis. */
export function fitScale(
  fit: Fit,
  nested: readonly [number, number],
  frame: readonly [number, number],
): [number, number] {
  const kx = frame[0] / nested[0];
  const ky = frame[1] / nested[1];
  if (fit === "stretch") return [kx, ky];
  const k = fit === "fill" ? Math.max(kx, ky) : Math.min(kx, ky);
  return [k, k];
}

/** The share of a compound's frame-sized layer its nested frame covers (its picture box). */
export function compoundBox(link: Pick<ChainLink, "transform" | "nested" | "frame">) {
  const [kx, ky] = fitScale(link.transform.fit, link.nested, link.frame);
  return [(link.nested[0] * kx) / link.frame[0], (link.nested[1] * ky) / link.frame[1]] as const;
}

/** Nested frame pixels (from the top-left) to the parent's layer pixels (from its centre). */
function fitMatrix(link: Pick<ChainLink, "transform" | "nested" | "frame">): Mat3 {
  const [kx, ky] = fitScale(link.transform.fit, link.nested, link.frame);
  return composeMatrices(
    scalingMatrix(kx, ky),
    translationMatrix(-link.nested[0] / 2, -link.nested[1] / 2),
  );
}

/** Planes keeping the inside of the convex quad `corners` (in order around it). */
function quadPlanes(corners: readonly (readonly [number, number])[]): number[] {
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const [x0, y0] = corners[i] as [number, number];
    const [x1, y1] = corners[(i + 1) % 4] as [number, number];
    area += x0 * y1 - x1 * y0;
  }
  // A flattened box keeps nothing.
  if (!(Math.abs(area) > 1e-9) || !Number.isFinite(area)) return [0, 0, -1];
  const sign = area > 0 ? 1 : -1;
  const planes: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x0, y0] = corners[i] as [number, number];
    const [x1, y1] = corners[(i + 1) % 4] as [number, number];
    // Inward normal of the edge: for a positive (clockwise in y-down) quad, (-(y1-y0), x1-x0).
    const a = -(y1 - y0) * sign;
    const b = (x1 - x0) * sign;
    const len = Math.hypot(a, b) || 1;
    planes.push(a / len, b / len, -(a * x0 + b * y0) / len);
  }
  return planes;
}

/** A link's transform at time `t` of the played sequence (keys evaluated at its clip time). */
export const linkTransformAt = (link: ChainLink, t: number): LayerTransform =>
  withParents(
    transformAt(link.transform, link.keys, clockAt(link.clock, t)),
    link.parents,
    clockAt(link.clock, t),
  );

/**
 * The outer placement at timeline time `t` (see `Nest`) of a layer inlined through `chain` and
 * filmed by `cameras` in its own sequence: `V₀ · O₀ · F₀ · V₁ · O₁ · … · V`, outermost first
 * (decision 0043). Undefined when neither changes anything. `at` is the time each camera's
 * movement is read at (motion blur).
 */
export function nestAt(
  chain: readonly ChainLink[] | undefined,
  t: number,
  cameras?: readonly CameraLink[],
  at?: (camera: CameraLink) => number,
): Nest | undefined {
  const own = viewAt(cameras, t, at);
  if (!chain || chain.length === 0) {
    const frame = cameras?.[0]?.frame;
    return own && frame ? { outer: own, size: frame, frame, planes: [] } : undefined;
  }
  let m: Mat3 = IDENTITY_MATRIX;
  const planes: number[] = [];
  for (let i = chain.length - 1; i >= 0; i--) {
    const link = chain[i] as ChainLink;
    const placed = linkTransformAt(link, t);
    const view = viewAt(link.cameras, t, at);
    if (view) m = multiplyMatrices(m, view);
    m = composeMatrices(m, layerMatrix(placed, link.frame[0], link.frame[1]), fitMatrix(link));
    const [w, h] = link.nested;
    const x0 = placed.cropLeft * w;
    const x1 = (1 - placed.cropRight) * w;
    const y0 = placed.cropTop * h;
    const y1 = (1 - placed.cropBottom) * h;
    planes.push(
      ...quadPlanes([
        applyMatrix(m, x0, y0),
        applyMatrix(m, x1, y0),
        applyMatrix(m, x1, y1),
        applyMatrix(m, x0, y1),
      ]),
    );
  }
  const outer = chain[chain.length - 1] as ChainLink;
  const inner = chain[0] as ChainLink;
  if (own) m = multiplyMatrices(m, own);
  return { outer: m, size: inner.nested, frame: outer.frame, planes };
}

/** Frame pixels of a `width` × `height` picture of the played frame per pixel of `nest.frame`. */
const frameScale = (nest: Nest, width: number, height: number) =>
  [width / nest.frame[0], height / nest.frame[1]] as const;

/**
 * Where a layer sits in a frame of `width` × `height`: core `layerMatrix`, after its chain of
 * outer placements when it is inlined from a compound. Layer pixels (from the layer's centre, the
 * layer the size of the frame drawn into, as every layer program reads it) to frame pixels.
 */
export function placedMatrix(
  t: Pick<LayerTransform, keyof Placement | "nest" | "parents">,
  width: number,
  height: number,
): Mat3 {
  const nest = t.nest;
  if (!nest) return layerMatrix(t, width, height);
  const [kx, ky] = frameScale(nest, width, height);
  const [w, h] = nest.size;
  return composeMatrices(
    scalingMatrix(kx, ky),
    nest.outer,
    layerMatrix(t, w, h),
    scalingMatrix(w / width, h / height),
  );
}

/**
 * `placedMatrix` for each of a frame's motion blur placements (core `motionMatrices`). A sample
 * with an outer placement of its own (a camera moves, S7.4) goes through that one.
 */
export function placedMatrices(
  t: Pick<LayerTransform, "nest">,
  placements: readonly Placement[],
  width: number,
  height: number,
): Mat3[] {
  const nest = t.nest;
  if (!nest && !placements.some((p) => p.nest)) return motionMatrices(placements, width, height);
  return placements.map((p) => {
    const own = p.nest ?? nest;
    return placedMatrix(own ? { ...p, nest: own } : p, width, height);
  });
}

/** A nest's clip planes for a picture of `width` × `height` (planes as `Nest` gives them). */
export function scaledPlanes(nest: Nest | undefined, width: number, height: number): number[] {
  if (!nest) return [];
  const [kx, ky] = frameScale(nest, width, height);
  const out: number[] = [];
  for (let i = 0; i + 2 < nest.planes.length; i += 3)
    out.push(
      (nest.planes[i] as number) / kx,
      (nest.planes[i + 1] as number) / ky,
      nest.planes[i + 2] as number,
    );
  return out;
}

/** True when point (x, y) of a `width` × `height` picture lies inside every plane. */
export function insidePlanes(planes: readonly number[], x: number, y: number): boolean {
  for (let i = 0; i + 2 < planes.length; i += 3)
    if ((planes[i] as number) * x + (planes[i + 1] as number) * y + (planes[i + 2] as number) < 0)
      return false;
  return true;
}

/**
 * The scale added above a layer's own transform, by cameras, compounds and parents: pack effects'
 * `u_layerScale` (decision 0043), `matrixScale(M · L⁻¹)` with `M` the layer's whole matrix and `L`
 * its own. Exactly 1 for a layer placed by its own transform alone.
 */
export function outerScale(
  t: Pick<LayerTransform, keyof Placement | "nest" | "parents">,
  width: number,
  height: number,
): number {
  if (!t.nest && !t.parents?.length) return 1;
  const own = matrixScale(layerMatrix({ ...t, parents: [] }, width, height));
  const scale = matrixScale(placedMatrix(t, width, height)) / own;
  return Number.isFinite(scale) ? scale : 1;
}

/** The scale a chain adds above a clip's own transform, in the nested frame's pixels. */
export function nestScale(nest: Nest | undefined): number {
  if (!nest) return 1;
  const k = nest.frame[0] / nest.size[0];
  const m = multiplyMatrices(nest.outer, scalingMatrix(1 / k, 1 / k));
  return Math.sqrt(Math.abs(m[0] * m[4] - m[1] * m[3]));
}

/** True when a transform's grade changes the picture (its colour stages are not all off). */
export function gradeChanges(t: LayerTransform): boolean {
  if (t.lut !== "") return true;
  if (ADJUST_FIELDS.some((f) => t.grade[f] !== 0)) return true;
  return t.grade.curves !== undefined || t.grade.hsl !== undefined || t.grade.wheels !== undefined;
}

/** What `needsIsolation` needs of a draw inside a compound. */
export interface GroupMember {
  blend: BlendMode;
  adjustment: boolean;
  /** Its own enclosing compound is drawn isolated, a picture of its own. */
  group?: boolean;
}

/**
 * True when a compound at one time must be drawn into an intermediate rather than inlined
 * (decision 0041): its own stages need the group as a whole, or inlining would change the
 * picture. `t` is the compound clip's transform at that time; `members` are what draws inside it
 * then (an isolated nested compound counts once); `planes` the clip planes its layers carry.
 */
export function needsIsolation(
  t: LayerTransform,
  members: readonly GroupMember[],
  planes: number,
  inTransition = false,
): boolean {
  return (
    inTransition ||
    t.effects.length > 0 ||
    t.mask !== null ||
    t.key !== null ||
    gradeChanges(t) ||
    t.blend !== "normal" ||
    (t.opacity < 1 && members.length > 1) ||
    members.some((m) => m.adjustment || m.blend !== "normal") ||
    planes > MAX_CLIP_PLANES * 3
  );
}

/** A compound drawn isolated: its link, its members (draws or nested groups), bottom first. */
export interface DrawGroup<D> {
  link: ChainLink;
  /** The compound's transform at the time, placed by the links outside it. */
  transform: LayerTransform;
  /** Its nested frame's share of its frame-sized layer. */
  box: readonly [number, number];
  /** Its clip time (what its effects animate with). */
  clipTime: number;
  /** How deep it sits: 0 for a compound on the played sequence. */
  depth: number;
  members: (D | DrawGroup<D>)[];
}

export const isGroup = <D>(x: D | DrawGroup<D>): x is DrawGroup<D> =>
  typeof x === "object" && x !== null && "members" in x && "link" in x;

/**
 * Groups a frame's draws (bottom first) by the compounds they are inlined from and decides, per
 * compound, whether it is drawn isolated. Compounds drawn inlined disappear: their members stay
 * in the list, an opacity below 1 (one member drawing) multiplied into that member by `fade`.
 * The order of draws is kept: a compound's layers are consecutive in the list.
 */
export function groupDraws<D>(
  draws: readonly D[],
  chainOf: (draw: D) => readonly ChainLink[] | undefined,
  member: (draw: D) => GroupMember,
  fade: (draw: D, opacity: number) => D,
  t: number,
): (D | DrawGroup<D>)[] {
  return build(draws, chainOf, member, fade, t, 0, 0);
}

/** Numbers of `Nest.planes` per compound: four planes of three numbers. */
export const PLANES_PER_LINK = 12;

/**
 * Clip planes a draw inside isolated compounds still tests: those of the links inside the
 * innermost isolated one (whose picture is drawn clipped by its own and outer boxes).
 */
export const planesWithin = (planes: readonly number[], isolatedDepth: number) =>
  planes.slice(PLANES_PER_LINK * isolatedDepth);

function build<D>(
  draws: readonly D[],
  chainOf: (draw: D) => readonly ChainLink[] | undefined,
  member: (draw: D) => GroupMember,
  fade: (draw: D, opacity: number) => D,
  t: number,
  depth: number,
  /** Links (outermost first) whose planes an isolated ancestor's picture already applies. */
  skip: number,
): (D | DrawGroup<D>)[] {
  const out: (D | DrawGroup<D>)[] = [];
  // The link a draw belongs to at this depth: its chain's (length − 1 − depth)th entry.
  const linkOf = (draw: D) => {
    const chain = chainOf(draw);
    return chain && chain.length > depth ? (chain[chain.length - 1 - depth] as ChainLink) : null;
  };
  for (let i = 0; i < draws.length;) {
    const draw = draws[i] as D;
    const link = linkOf(draw);
    if (!link) {
      out.push(draw);
      i++;
      continue;
    }
    let j = i + 1;
    while (j < draws.length && linkOf(draws[j] as D)?.id === link.id) j++;
    const at = linkTransformAt(link, t);
    const chain = chainOf(draws[i] as D) ?? [];
    // The deepest chain among the members decides how many planes they test.
    const deepest = draws.slice(i, j).reduce((n, d) => Math.max(n, chainOf(d)?.length ?? 0), 0);
    const remaining = PLANES_PER_LINK * (deepest - skip);
    const shallow = build(draws.slice(i, j), chainOf, member, fade, t, depth + 1, skip);
    const members = shallow.map((m) =>
      isGroup(m) ? { blend: "normal" as const, adjustment: false, group: true } : member(m),
    );
    // A compound with a track matte of its own is a picture the matte multiplies (0041).
    if (link.matte !== undefined || needsIsolation(at, members, remaining)) {
      // Isolated: its members test only the planes of links inside it (its picture is clipped
      // by its own box and the outer ones when drawn).
      const inner =
        skip === depth + 1
          ? shallow
          : build(draws.slice(i, j), chainOf, member, fade, t, depth + 1, depth + 1);
      const outerChain = chain.slice(chain.length - depth);
      const own = nestAt(chain.slice(chain.length - depth - 1), t) as Nest;
      const placed = nestAt(outerChain, t, link.cameras);
      const nest: Nest = placed
        ? { ...placed, planes: own.planes }
        : { outer: IDENTITY_MATRIX, size: link.frame, frame: link.frame, planes: own.planes };
      out.push({
        link,
        transform: { ...at, nest },
        box: compoundBox(link),
        clipTime: clockAt(link.clock, t),
        depth,
        members: inner,
      });
    } else {
      const inner = shallow;
      for (const m of inner)
        out.push(
          at.opacity < 1 ? (isGroup(m) ? fadeGroup(m, at.opacity) : fade(m, at.opacity)) : m,
        );
    }
    i = j;
  }
  return out;
}

function fadeGroup<D>(group: DrawGroup<D>, opacity: number): DrawGroup<D> {
  return {
    ...group,
    transform: { ...group.transform, opacity: group.transform.opacity * opacity },
  };
}

/** The compound clip chain's matrix for a frame's draw without blur. Exposed for tests. */
export const chainMatrix = (chain: readonly ChainLink[], t: number): Mat3 =>
  nestAt(chain, t)?.outer ?? IDENTITY_MATRIX;

/** Placement of a link at `t`: what auto-orient and motion paths of a compound read. */
export const linkPlacementAt = (link: ChainLink, t: number): Placement =>
  placementAt(link.transform, link.keys, clockAt(link.clock, t));

// Clip references (S7.3 and S7.5, decision 0042): a clip may name another clip of its sequence as
// its parent (placement) or its matte source (picture). One place keeps the rules every edit
// follows: what the whole-project check refuses, how a split repoints referrers so no frame
// changes, what a delete leaves behind, how copies are remapped and how a child keeps its place.

import { isDraft, original, type Draft } from "immer";
import {
  MAX_PARENT_DEPTH,
  parentLinks,
  parentOf,
  parentPlacements,
  PLACEMENT_KEYS,
  placesClip,
  type Placement,
} from "./evaluate";
import { bindingsOf, readerCut, remapLinks, repointLinks } from "./links";
import {
  decomposePlacement,
  IDENTITY_MATRIX,
  invertMatrix,
  layerMatrix,
  multiplyMatrices,
  withOuter,
  type Mat3,
} from "./matrix";
import type { Clip, Project, Sequence, Track } from "./schema";

type AnyClip = { id: string; start: number; duration: number; components: readonly unknown[] };
type AnyTrack = { kind: string; captions?: boolean | undefined; clips: readonly AnyClip[] };
type AnySequence = { tracks: readonly AnyTrack[] };
type Component = Record<string, unknown>;

/** The deepest a matte chain may go (decision 0042). */
export const MAX_MATTE_DEPTH = 4;

/**
 * Components a null may not hold beside its transform, nor a camera beside its viewfinder: both
 * draw, grade and run nothing.
 */
const NOT_ON_NULLS = [
  "adjust",
  "lut",
  "effect",
  "mask",
  "chromaKey",
  "cutout",
  "crop",
  "blend",
  "curves",
  "hsl",
  "wheels",
  "matte",
  "transitionOut",
  "speed",
];
/** What a camera (S7.4) may not hold: its own component is all of its placement. */
const NOT_ON_CAMERAS = [...NOT_ON_NULLS, "transform", "null", "text", "textAnimation"];

const componentsOf = (clip: { components: readonly unknown[] }) =>
  clip.components as readonly Component[];
const find = (clip: { components: readonly unknown[] }, type: string) =>
  componentsOf(clip).find((c) => c["type"] === type);

/** The component that places a clip: a camera's viewfinder, else its transform. */
export const placementOf = (clip: {
  components: readonly unknown[];
}): Record<string, unknown> | undefined => find(clip, "camera") ?? find(clip, "transform");

/** What a clip is, for the reference rules. */
export type ReferenceRole =
  "picture" | "text" | "null" | "camera" | "adjustment" | "caption" | "audio";

export function referenceRole(
  track: Pick<AnyTrack, "kind" | "captions">,
  clip: AnyClip,
): ReferenceRole {
  if (track.kind === "audio") return "audio";
  if (track.kind === "text") return track.captions ? "caption" : "text";
  if (track.kind === "effect")
    return find(clip, "camera") ? "camera" : find(clip, "null") ? "null" : "adjustment";
  return "picture";
}

/** Whether a clip of this role may have a parent or be one (adjustment layers and captions not). */
export const canParent = (role: ReferenceRole) =>
  role === "picture" || role === "text" || role === "null" || role === "camera";

/** Whether a clip of this role may take a track matte or be one (S7.5): pictures and texts. */
export const canMatte = (role: ReferenceRole) => role === "picture" || role === "text";

/** A reference a clip holds: its parent, or its matte's source (S7.5). */
export interface ClipReference {
  kind: "parent" | "matte";
  target: string;
}

/** The references `clip` holds. */
export function referencesOf(clip: { components: readonly unknown[] }): ClipReference[] {
  const refs: ClipReference[] = [];
  const parent = parentOf(clip);
  if (parent !== undefined) refs.push({ kind: "parent", target: parent });
  const matte = find(clip, "matte")?.["source"];
  if (typeof matte === "string") refs.push({ kind: "matte", target: matte });
  return refs;
}

/** Points `clip`'s references to `from` at `to` instead (on a draft or a fresh copy). */
function repoint(clip: { components: unknown[] | readonly unknown[] }, from: string, to: string) {
  for (const c of clip.components as Component[]) {
    if (placesClip(c["type"]) && c["parent"] === from) c["parent"] = to;
    if (c["type"] === "matte" && c["source"] === from) c["source"] = to;
  }
}

/** Every clip of a sequence by id, with its track. */
function placesOf<C extends AnyClip, T extends AnyTrack>(sequence: { tracks: readonly T[] }) {
  const byId = new Map<string, { clip: C; track: T }>();
  for (const track of sequence.tracks)
    for (const clip of track.clips) byId.set(clip.id, { clip: clip as C, track });
  return byId;
}

/**
 * The chain of parents above `id` (nearest first), as far as it resolves. `cycle` when it comes
 * back to a clip already on it.
 */
export function parentChain(
  byId: ReadonlyMap<string, { clip: AnyClip }>,
  id: string,
): { chain: string[]; cycle: boolean } {
  const chain: string[] = [];
  const seen = new Set([id]);
  for (let next = parentOf(byId.get(id)?.clip ?? { components: [] }); next !== undefined;) {
    if (seen.has(next)) return { chain: [...chain, next], cycle: true };
    chain.push(next);
    seen.add(next);
    const at = byId.get(next);
    if (!at) break;
    next = parentOf(at.clip);
  }
  return { chain, cycle: false };
}

/** The matte sources above `id`, nearest first; `cycle` when the chain comes back. */
export function matteChain(byId: ReadonlyMap<string, { clip: AnyClip }>, id: string) {
  const chain: string[] = [];
  const seen = new Set([id]);
  for (
    let next = find(byId.get(id)?.clip ?? { components: [] }, "matte")?.["source"];
    typeof next === "string";
  ) {
    if (seen.has(next)) return { chain: [...chain, next], cycle: true };
    chain.push(next);
    seen.add(next);
    const at = byId.get(next);
    if (!at) break;
    next = find(at.clip, "matte")?.["source"];
  }
  return { chain, cycle: false };
}

export interface ReferenceProblem {
  /** Below the sequence: `["tracks", t, "clips", c, ...]`. */
  path: (string | number)[];
  message: string;
}

/**
 * What the whole-project check refuses in one sequence: references to clips that are not in it,
 * roles that cannot take part, cycles, and chains past their limits. Nulls hold nothing that
 * draws.
 */
export function referenceProblems(sequence: AnySequence): ReferenceProblem[] {
  const problems: ReferenceProblem[] = [];
  const byId = placesOf(sequence);
  sequence.tracks.forEach((track, t) => {
    track.clips.forEach((clip, c) => {
      const path = ["tracks", t, "clips", c] as (string | number)[];
      const role = referenceRole(track, clip);
      componentsOf(clip).forEach((component, k) => {
        const at = [...path, "components", k];
        if (component["type"] === "camera") {
          if (track.kind !== "effect")
            problems.push({
              path: [...at, "type"],
              message: "is a camera: it goes on an effect track",
            });
          const extra = componentsOf(clip).find((other) =>
            NOT_ON_CAMERAS.includes(String(other["type"])),
          );
          if (extra)
            problems.push({
              path: [...at, "type"],
              message: `is a camera: it cannot also hold a ${String(extra["type"])} component`,
            });
        }
        if (component["type"] === "null") {
          if (track.kind !== "effect")
            problems.push({
              path: [...at, "type"],
              message: "is a null: it goes on an effect track",
            });
          const extra = componentsOf(clip).find((other) =>
            NOT_ON_NULLS.includes(String(other["type"])),
          );
          if (extra)
            problems.push({
              path: [...at, "type"],
              message: `is a null: it cannot also hold a ${String(extra["type"])} component`,
            });
        }
        if (placesClip(component["type"]) && typeof component["parent"] === "string") {
          const parent = component["parent"];
          const where = [...at, "parent"];
          const target = byId.get(parent);
          if (parent === clip.id) problems.push({ path: where, message: "names the clip itself" });
          else if (!target)
            problems.push({ path: where, message: "refers to no clip of this sequence" });
          else if (!canParent(role))
            problems.push({
              path: where,
              message: `is on ${role === "adjustment" ? "an adjustment layer" : `a ${role} clip`}, which cannot have a parent`,
            });
          else if (!canParent(referenceRole(target.track, target.clip)))
            problems.push({ path: where, message: "names a clip that cannot be a parent" });
          else {
            const { chain, cycle } = parentChain(byId, clip.id);
            if (cycle)
              problems.push({
                path: where,
                message: `makes a cycle of parents: ${[clip.id, ...chain].join(" → ")}`,
              });
            else if (chain.length > MAX_PARENT_DEPTH)
              problems.push({
                path: where,
                message: `has a chain of ${chain.length} parents (at most ${MAX_PARENT_DEPTH})`,
              });
          }
        }
        if (component["type"] === "matte" && typeof component["source"] === "string") {
          const source = component["source"];
          const where = [...at, "source"];
          const target = byId.get(source);
          if (source === clip.id) problems.push({ path: where, message: "names the clip itself" });
          else if (!target)
            problems.push({ path: where, message: "refers to no clip of this sequence" });
          else if (role !== "picture" && role !== "text")
            problems.push({ path: where, message: "is on a clip that cannot be matted" });
          else if (!["picture", "text"].includes(referenceRole(target.track, target.clip)))
            problems.push({ path: where, message: "names a clip that draws no picture" });
          else if (typeof (target.clip as { sequence?: unknown }).sequence === "string")
            problems.push({
              path: where,
              message: "names a compound clip (not a matte source yet)",
            });
          else {
            const { chain, cycle } = matteChain(byId, clip.id);
            if (cycle)
              problems.push({
                path: where,
                message: `makes a cycle of mattes: ${[clip.id, ...chain].join(" → ")}`,
              });
            else if (chain.length > MAX_MATTE_DEPTH)
              problems.push({
                path: where,
                message: `has a chain of ${chain.length} mattes (at most ${MAX_MATTE_DEPTH})`,
              });
          }
        }
      });
    });
  });
  return problems;
}

// --- split ---

/**
 * After `left` was cut at `t` into `left` and `right` (decision 0042): referrers that start at or
 * after `t` point at `right`; referrers that straddle `t` are cut at `t` too (by `split`, which
 * cascades to their own referrers) and their right halves point at `right`. Referrers that end
 * at or before `t` keep `left`. So every frame reads the same clips as before.
 */
export function splitReferences<C extends AnyClip, T extends AnyTrack>(
  sequence: { tracks: readonly T[] },
  left: C,
  right: C,
  t: number,
  split: (track: T, clip: C, t: number) => C,
  frame: number,
): void {
  // Where a reader is cut: at `t`, or for a delayed link (S7.6, decision 0044) that much later.
  const cut = (delay: number) => readerCut(t, delay, frame);
  const referrers: { clip: C; track: T; cuts: number[] }[] = [];
  for (const track of sequence.tracks)
    for (const clip of track.clips) {
      if (clip === left || clip === right) continue;
      const cuts = [
        ...(referencesOf(clip).some((r) => r.target === left.id) ? [t] : []),
        ...bindingsOf(clip)
          .filter((b) => b.clip === left.id)
          .map((b) => cut(b.delay)),
      ];
      if (cuts.length > 0)
        referrers.push({
          clip: clip as C,
          track,
          cuts: [...new Set(cuts)].sort((a, b) => a - b),
        });
    }
  const wasSource = referrers.some(({ clip }) => find(clip, "matte")?.["source"] === left.id);
  for (const { clip, track, cuts } of referrers) {
    let rest = clip;
    for (const at of cuts) {
      // A cascade may have cut it here already: go on in the part that covers the next cut.
      rest =
        (track.clips as readonly C[]).find(
          (c) => c.start < at && at < c.start + c.duration && (c === rest || c.start > clip.start),
        ) ?? rest;
      if (rest.start < at && at < rest.start + rest.duration) rest = split(track, rest, at);
    }
  }
  // Every half that starts at or after its cut reads the right half, those a cascade made (a
  // referrer cut because its own parent was) included, and so does a link to the clip itself.
  for (const track of sequence.tracks)
    for (const clip of track.clips) {
      if (clip === left) continue;
      if (clip !== right && clip.start >= t) repoint(clip, left.id, right.id);
      repointLinks(clip, left.id, right.id, cut);
    }
  // A matte source is hidden over its whole span. A half no clip reads as its matte any more
  // would be drawn, so it is disabled in the same step and no frame changes (owner, 2026-12-11).
  if (!wasSource) return;
  const used = new Set<string>();
  for (const track of sequence.tracks)
    for (const clip of track.clips) {
      const source = find(clip, "matte")?.["source"];
      if (typeof source === "string") used.add(source);
    }
  for (const half of [left, right])
    if (!used.has(half.id)) (half as unknown as { enabled: boolean }).enabled = false;
}

/** Points every reference to `from` in the sequence at `to` (a rejoin keeps the left clip). */
export function repointReferences(sequence: AnySequence, from: string, to: string): void {
  for (const track of sequence.tracks)
    for (const clip of track.clips) {
      repoint(clip, from, to);
      repointLinks(clip, from, to);
    }
}

// --- placement ---

/** A clip's own placement from its stored transform or viewfinder (keys left out). */
export function storedPlacement(clip: { components: readonly unknown[] }): Placement {
  const t = (placementOf(clip) ?? {}) as {
    position?: number[];
    scale?: number[];
    rotation?: number;
    anchor?: number[];
    flipX?: boolean;
    flipY?: boolean;
  };
  return {
    x: t.position?.[0] ?? 0,
    y: t.position?.[1] ?? 0,
    scaleX: t.scale?.[0] ?? 1,
    scaleY: t.scale?.[1] ?? 1,
    rotation: t.rotation ?? 0,
    anchorX: t.anchor?.[0] ?? 0,
    anchorY: t.anchor?.[1] ?? 0,
    flipX: t.flipX ?? false,
    flipY: t.flipY ?? false,
  };
}

/** Whether a clip's placement has keys or an expression (it moves over time). */
export function hasPlacementKeys(clip: { components: readonly unknown[] }): boolean {
  const keys = placementOf(clip)?.["keys"] as Record<string, unknown[]> | undefined;
  return (
    PLACEMENT_KEYS.some((field) => (keys?.[field]?.length ?? 0) > 0) || hasPlacementLinks(clip)
  );
}

/** Whether an expression drives a clip's placement (S7.6). */
const hasPlacementLinks = (clip: { components: readonly unknown[] }) =>
  Object.keys((placementOf(clip)?.["exprs"] as object | undefined) ?? {}).some((path) =>
    (PLACEMENT_KEYS as readonly string[]).includes(path.split(".")[0] as string),
  );

/**
 * Writes a solved own matrix into a clip's transform (anchor kept). False, changing nothing, when
 * the matrix needs a skew or a value the transform cannot hold.
 */
function writePlacement(
  clip: { components: unknown[] | readonly unknown[] },
  own: Mat3,
  width: number,
  height: number,
): boolean {
  const transform = placementOf(clip);
  if (!transform) return false;
  const placement = storedPlacement(clip);
  const solved = decomposePlacement(
    own,
    [placement.anchorX, placement.anchorY],
    placement,
    width,
    height,
    1e-7,
  );
  if (!solved) return false;
  const values = [solved.x, solved.y, solved.scaleX, solved.scaleY, solved.rotation];
  if (!values.every(Number.isFinite) || !(solved.scaleX > 0) || !(solved.scaleY > 0)) return false;
  const camera = transform["type"] === "camera";
  // A viewfinder has no flips to hold a mirrored parent's.
  if (camera && (solved.flipX || solved.flipY)) return false;
  transform["position"] = [solved.x, solved.y];
  transform["scale"] = [solved.scaleX, solved.scaleY];
  transform["rotation"] = solved.rotation;
  if (camera) return true;
  if (solved.scaleX !== solved.scaleY) transform["uniform"] = false;
  transform["flipX"] = solved.flipX;
  transform["flipY"] = solved.flipY;
  return true;
}

/** The matrix that places a clip's frame (its parents, nearest first) at timeline time `t`. */
function outerMatrix(parents: readonly Placement[], width: number, height: number) {
  return withOuter(IDENTITY_MATRIX, parents, width, height);
}

/**
 * Solves `child`'s own values so it sits where it sits now at timeline time `t` once its parent is
 * `parent` (or none): own' = outer'⁻¹ · world. A reason when it cannot: the child moves, or the
 * result needs a skew.
 */
export function keepPlaceUnder(
  sequence: Pick<Sequence, "tracks" | "width" | "height" | "fps">,
  child: Clip,
  parent: string | null,
  t: number,
): string | null {
  if (hasPlacementKeys(child))
    return "it has keys that move it, so it cannot keep its place under another parent";
  const { width, height } = sequence;
  const before = parentLinks(sequence, child);
  const world = layerMatrix(
    { ...storedPlacement(child), ...(before ? { parents: parentPlacements(before, t) } : {}) },
    width,
    height,
  );
  const probe = {
    ...child,
    components: [{ type: "transform", ...(parent ? { parent } : {}) }],
  } as unknown as Clip;
  const after = parentLinks(sequence, probe);
  const outer = outerMatrix(after ? parentPlacements(after, t) : [], width, height);
  const inverse = invertMatrix(outer);
  if (!inverse) return "its new parent is scaled to nothing";
  const own = multiplyMatrices(inverse, world);
  return writePlacement(child, own, width, height)
    ? null
    : "keeping its place would need a skew, which a clip's transform cannot hold";
}

// --- delete ---

/**
 * Releases references to clips that are gone from their sequence (decision 0042), after any
 * command: children move to the nearest ancestor of the deleted clip that is still there (or
 * none), keeping their place when that is exact (the deleted links and the child do not move and
 * no skew is needed), else keeping their own values; matte users lose their matte. Runs on the
 * draft, reading the project before the command for the deleted clips' chains.
 */
export function settleReferences(project: Draft<Project>): void {
  let before: Project | undefined;
  for (const sequence of project.sequences) {
    let ids: Set<string> | undefined;
    for (const track of sequence.tracks)
      for (const clip of track.clips) {
        const refs = referencesOf(clip);
        if (refs.length === 0) continue;
        ids ??= new Set(sequence.tracks.flatMap((tr) => tr.clips.map((c) => c.id)));
        for (const ref of refs) {
          if (ids.has(ref.target)) continue;
          before ??= isDraft(project) ? (original(project) as Project) : undefined;
          if (ref.kind === "matte") {
            const list = clip.components as Component[];
            list.splice(
              list.findIndex((c) => c["type"] === "matte"),
              1,
            );
          } else releaseParent(sequence as unknown as Sequence, clip as Clip, ids, before);
        }
      }
  }
}

function releaseParent(
  sequence: Sequence,
  clip: Clip,
  ids: ReadonlySet<string>,
  before: Project | undefined,
): void {
  const transform = placementOf(clip) as Component;
  const old = before?.sequences.find((s) => s.id === sequence.id);
  const oldById = old
    ? placesOf<Clip, Track>(old)
    : new Map<string, { clip: Clip; track: Track }>();
  // The deleted links, nearest first, up to the first ancestor still in the sequence.
  const removed: Clip[] = [];
  let known = true;
  let next: string | undefined = transform["parent"] as string;
  while (next !== undefined && !ids.has(next)) {
    const gone = oldById.get(next)?.clip;
    if (!gone || removed.includes(gone)) {
      known = false;
      next = undefined;
      break;
    }
    removed.push(gone);
    next = parentOf(gone);
  }
  const exact =
    known &&
    removed.length > 0 &&
    !hasPlacementKeys(clip) &&
    removed.every((c) => !hasPlacementKeys(c));
  if (next === undefined) delete transform["parent"];
  else transform["parent"] = next;
  if (!exact) return;
  const own = withOuter(
    layerMatrix(storedPlacement(clip), sequence.width, sequence.height),
    removed.map(storedPlacement),
    sequence.width,
    sequence.height,
  );
  writePlacement(clip, own, sequence.width, sequence.height);
}

// --- copies ---

/**
 * References of copied clips (decision 0042): references to clips inside the copied set take the
 * copies' ids (`ids`: old id → new id); references to clips outside it are kept when `sequence`
 * (where they are pasted) still holds that clip, otherwise dropped (a parent keeps its own values,
 * a matte is removed, a link is baked from `origin`, the sequence the clips were copied from, or
 * its expression dropped without it: decision 0044). Pure: returns new clips, the input untouched.
 */
export function remapReferences<C extends { components: readonly unknown[] }>(
  clips: readonly C[],
  ids: ReadonlyMap<string, string>,
  sequence: AnySequence | null,
  origin: AnySequence | null = null,
): C[] {
  const there = new Set(sequence?.tracks.flatMap((t) => t.clips.map((c) => c.id)) ?? []);
  return clips.map((copied) => {
    const clip = remapLinks(copied, ids, there, origin);
    const refs = referencesOf(clip);
    if (refs.length === 0) return clip;
    const components: Component[] = [];
    for (const c of componentsOf(clip)) {
      if (placesClip(c["type"]) && typeof c["parent"] === "string") {
        const next = ids.get(c["parent"]) ?? (there.has(c["parent"]) ? c["parent"] : undefined);
        const copy = { ...c };
        if (next === undefined) delete copy["parent"];
        else copy["parent"] = next;
        components.push(copy);
      } else if (c["type"] === "matte" && typeof c["source"] === "string") {
        const next = ids.get(c["source"]) ?? (there.has(c["source"]) ? c["source"] : undefined);
        if (next !== undefined) components.push({ ...c, source: next });
      } else components.push(c);
    }
    return { ...clip, components } as C;
  });
}

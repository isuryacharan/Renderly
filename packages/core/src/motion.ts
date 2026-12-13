/**
 * Motion blur on transforms (S5.6, decision 0039). A clip with motion blur on is drawn at several
 * placements within its frame's exposure and the pictures are averaged. The placements are its
 * keys evaluated at sub-frame times, all whole flicks, so the blur is a pure function of time: a
 * frame rendered cold equals the same frame after playing up to it.
 */

import {
  parentPlacements,
  placementAt,
  placesClip,
  type LayerTransform,
  type ParentLink,
  type Placement,
  type TransformKeys,
} from "./evaluate";
import { layerMatrix, type Mat3 } from "./matrix";
import type { Nest } from "./compound";
import type { Sequence } from "./schema";
import type { Flicks } from "./time";

/** The most placements a frame averages: the layer programs hold this many matrices. */
export const MAX_MOTION_SAMPLES = 16;

/**
 * The sample times of a frame, as offsets in flicks from the frame's time: `samples` times spread
 * evenly over `shutter` degrees of a frame `frame` flicks long, centred on the frame. Sample i of
 * N sits at round(frame × shutter × (2i + 1 − N) / (720 N)), halves away from zero: integers, one
 * rounding.
 */
export function motionOffsets(frame: Flicks, shutter: number, samples: number): Flicks[] {
  const n = Math.max(1, Math.min(MAX_MOTION_SAMPLES, Math.floor(samples)));
  return Array.from({ length: n }, (_, i) => {
    // Halves round away from zero, so the samples stay symmetric about the frame.
    const v = (frame * shutter * (2 * i + 1 - n)) / (720 * n);
    return v < 0 ? -Math.round(-v) : Math.round(v);
  });
}

/**
 * How many samples the preview takes at preview `scale` (1, 1/2 or 1/4) for a sequence that
 * exports with `samples`: all of them at full quality, else that share of them, rounded up, at
 * least 2. Export always takes `samples`.
 */
export function previewSamples(samples: number, scale: number): number {
  if (scale >= 1) return samples;
  return Math.max(2, Math.min(samples, Math.ceil(samples * scale)));
}

const sameNest = (a: Placement["nest"], b: Placement["nest"]): boolean =>
  a === b || (a?.outer ?? []).every((v, i) => v === b?.outer[i]);

const samePlacement = (a: Placement, b: Placement): boolean =>
  (a.parents?.length ?? 0) === (b.parents?.length ?? 0) &&
  (a.parents ?? []).every((p, i) => samePlacement(p, (b.parents as Placement[])[i] as Placement)) &&
  sameNest(a.nest, b.nest) &&
  a.x === b.x &&
  a.y === b.y &&
  a.scaleX === b.scaleX &&
  a.scaleY === b.scaleY &&
  a.rotation === b.rotation &&
  a.anchorX === b.anchorX &&
  a.anchorY === b.anchorY;

/**
 * Where a clip sits at each sample of the frame at clip time `clipTime`: its keys evaluated at
 * `clipTime + offset` for each offset, and its parents (S7.3) at timeline time `parents.time +
 * offset`. With `view` (S7.4: cameras move it) each sample also has its own outer placement; `fixed`
 * then keeps the clip itself where the frame has it, for a blur that is the camera's alone. Null when it sits in the same place at every sample (it does not move in this frame):
 * it is then drawn once, unblurred.
 */
export function motionPlacements(
  transform: LayerTransform,
  keys: TransformKeys | undefined,
  clipTime: Flicks,
  offsets: readonly Flicks[],
  parents?: { links: readonly ParentLink[]; time: Flicks },
  view?: { at: (offset: Flicks) => Nest | undefined; fixed?: boolean },
): Placement[] | null {
  const linked = parents !== undefined && parents.links.length > 0;
  if ((!keys && !linked && !view) || offsets.length < 2) return null;
  const placements = offsets.map((offset): Placement => {
    const by = view?.fixed ? 0 : offset;
    const own = placementAt(transform, keys, clipTime + by);
    const nest = view?.at(offset);
    return {
      ...own,
      ...(linked ? { parents: parentPlacements(parents.links, parents.time + by) } : {}),
      ...(nest ? { nest } : {}),
    };
  });
  const first = placements[0] as Placement;
  return placements.every((p) => samePlacement(p, first)) ? null : placements;
}

/** The matrices of `placements` in a frame of `width` × `height` pixels (core `layerMatrix`). */
export const motionMatrices = (
  placements: readonly Placement[],
  width: number,
  height: number,
): Mat3[] => placements.map((p) => layerMatrix(p, width, height));

/**
 * Whether any clip or camera of the sequence has motion blur switched on (the viewer says when it
 * is cut).
 */
export function motionBlurOn(sequence: Sequence): boolean {
  return sequence.tracks.some((track) =>
    track.clips.some((clip) =>
      (clip.components as { type: string; motionBlur?: unknown }[]).some(
        (c) => placesClip(c.type) && c.motionBlur === true,
      ),
    ),
  );
}

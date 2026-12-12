/**
 * The camera layer (S7.4, decision 0043). A camera clip sits on an effect track and describes a
 * viewfinder: the frame-sized rectangle, placed as a layer would be, whose content fills the
 * output. While it covers the time, every layer on the tracks below it is placed by
 * `V · (its chain) · L`, with `V = T(centre) · K⁻¹` and `K` the viewfinder's own `layerMatrix`.
 *
 * The evaluator gives each layer the cameras above its track (`GraphClip.cameras`) and each
 * compound link those above the compound's (`ChainLink.cameras`); `nestAt` (compound.ts)
 * multiplies them into the layer's one outer matrix, so a source is still resampled once, at its
 * final size.
 */

import { clockAt, type Clock } from "./compound";
import {
  camerasByTrack,
  IDENTITY_TRANSFORM,
  parentLinks,
  parentPlacements,
  placementAt,
  type LayerTransform,
  type ParentLink,
  type Placement,
  type TransformKeys,
} from "./evaluate";
import {
  composeMatrices,
  IDENTITY_MATRIX,
  invertMatrix,
  layerMatrix,
  multiplyMatrices,
  translationMatrix,
  withOuter,
  type Mat3,
} from "./matrix";
import type { Key } from "./keyframes";
import type { Clip, Sequence } from "./schema";

/** One camera as the graph keeps it: its viewfinder, and when it films. */
export interface CameraLink {
  clip: string;
  /** The viewfinder's placement (nothing else of the transform is a camera's). */
  transform: LayerTransform;
  keys?: TransformKeys;
  /** Its parents (decision 0042), their times counted from the camera's start. */
  parents?: ParentLink[];
  /** The camera clip's own time at a timeline time of the played sequence. */
  clock: Clock;
  /** The span of the played timeline it films. */
  start: number;
  end: number;
  /** The size of the sequence it is in: the frame it looks at. */
  frame: readonly [number, number];
  /** Its movement blurs every layer it moves (whatever their own switches). */
  motionBlur?: true;
}

/** The camera component's fields, as stored. */
interface CameraFields {
  position?: [number, number];
  scale?: [number, number];
  rotation?: number;
  anchor?: [number, number];
  motionBlur?: boolean;
  keys?: Record<string, Key[]>;
}

/** The keyframable fields of a camera. */
export const CAMERA_ANIMATABLE = ["position", "scale", "rotation", "anchor"] as const;

/** A clip's camera component, if it has one. */
export const cameraOf = (clip: { components: readonly unknown[] }): CameraFields | undefined =>
  (clip.components as ({ type: string } & CameraFields)[]).find((c) => c.type === "camera");

/** A camera's viewfinder as a layer's transform, and its keys. */
export function viewfinderOf(camera: CameraFields): {
  transform: LayerTransform;
  keys?: TransformKeys;
} {
  const keys: TransformKeys = {};
  for (const field of CAMERA_ANIMATABLE) {
    const list = camera.keys?.[field];
    if (list && list.length > 0) keys[field] = list;
  }
  return {
    transform: {
      ...IDENTITY_TRANSFORM,
      x: camera.position?.[0] ?? 0,
      y: camera.position?.[1] ?? 0,
      scaleX: camera.scale?.[0] ?? 1,
      scaleY: camera.scale?.[1] ?? 1,
      rotation: camera.rotation ?? 0,
      anchorX: camera.anchor?.[0] ?? 0,
      anchorY: camera.anchor?.[1] ?? 0,
    },
    ...(Object.keys(keys).length > 0 ? { keys } : {}),
  };
}

/** What a viewfinder placed by `k` shows, filling the frame: frame pixels to frame pixels. */
export function viewMatrix(k: Placement, width: number, height: number): Mat3 {
  const inverse = invertMatrix(layerMatrix(k, width, height));
  return inverse
    ? multiplyMatrices(translationMatrix(width / 2, height / 2), inverse)
    : IDENTITY_MATRIX;
}

/** A camera's viewfinder at time `t` of the played sequence. */
export function viewfinderAt(camera: CameraLink, t: number): Placement {
  const own = clockAt(camera.clock, t);
  const placement = placementAt(camera.transform, camera.keys, own);
  return camera.parents
    ? { ...placement, parents: parentPlacements(camera.parents, own) }
    : placement;
}

/** True while a camera films timeline time `t`. */
export const filmsAt = (camera: CameraLink, t: number) => camera.start <= t && t < camera.end;

/**
 * The cameras' view at time `t`, the lowest applied first (`V_high · V_low`), or null when none
 * films it. `at` gives the time each camera's movement is read at (motion blur's samples): which
 * cameras film is always decided at `t`, so a blur never crosses a cut between cameras.
 */
export function viewAt(
  cameras: readonly CameraLink[] | undefined,
  t: number,
  at: (camera: CameraLink) => number = () => t,
): Mat3 | null {
  let view: Mat3 | null = null;
  for (const camera of cameras ?? []) {
    if (!filmsAt(camera, t)) continue;
    const [w, h] = camera.frame;
    const own = viewMatrix(viewfinderAt(camera, at(camera)), w, h);
    view = view ? composeMatrices(own, view) : own;
  }
  return view;
}

/** True when a camera moves: it or a parent has keys. */
export const cameraMoves = (camera: CameraLink) =>
  camera.keys !== undefined || (camera.parents ?? []).some((p) => p.keys !== undefined);

/** Every camera a layer is seen through: its own sequence's, then each enclosing compound's. */
export const camerasOver = (layer: {
  cameras?: readonly CameraLink[] | undefined;
  chain?: readonly { cameras?: readonly CameraLink[] }[] | undefined;
}): CameraLink[] => [
  ...(layer.cameras ?? []),
  ...(layer.chain ?? []).flatMap((link) => link.cameras ?? []),
];

/**
 * Everything above a clip's own transform at timeline time `t` of its sequence, its parents and the
 * cameras filming its track: frame pixels of its own placement to frame pixels on screen. Null when
 * there is none. Viewer handles and the layout tools (S5.5) measure and solve through it.
 */
export function outerAt(
  sequence: Pick<Sequence, "tracks" | "width" | "height" | "fps">,
  clip: Clip,
  t: number,
): Mat3 | null {
  const { width, height } = sequence;
  const track = sequence.tracks.findIndex((tr) => tr.clips.some((c) => c.id === clip.id));
  const links = parentLinks(sequence, clip);
  const parents = links
    ? withOuter(IDENTITY_MATRIX, parentPlacements(links, t), width, height)
    : null;
  const view = viewAt(camerasByTrack(sequence)[track], t);
  return view && parents ? multiplyMatrices(view, parents) : (view ?? parents);
}

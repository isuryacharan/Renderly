// Text masks (schema version 18): the mask's words are drawn by the text engine (text-runtime.ts on
// the GPU, `textPicture` in the CPU reference) as a white text placed in the frame where the mask
// sits on its clip, and the picture's alpha is the mask's coverage. Drawing from the distance
// fields keeps the edges sharp at any size.
//
// Placement: the mask's centre (`x`, `y`, a fraction of the clip's fitted picture from its centre)
// is carried through the clip's transform into the frame, as the compositor maps a layer
// forwards; the words turn by the clip's rotation plus the mask's (the other way round on a
// mirrored clip) and scale with the clip. Their em is `height` of the picture's height. With a
// clip scaled unevenly the mask's own turn is only approximate (the words are drawn with the
// clip's scale after their turn).

import {
  applyMatrix,
  placedMatrix,
  TextStyle,
  type GraphText,
  type MaskValues,
} from "@renderly/core";
import type { Size } from "./layout";
import type { Timeline, Transform } from "./timeline";

/** Style units per frame's shorter side (core text: 1/1080 of it). */
const UNITS = 1080;
/** The largest size a text style takes. */
const MAX_SIZE = 4000;

/**
 * The text a text mask draws and the transform that places it in a frame of `size`, for a clip
 * whose picture covers `box` of its layer; null when the mask is not a text mask or has no words.
 */
export function textMaskDraw(
  mask: MaskValues,
  t: Transform,
  box: readonly [number, number],
  size: Size,
): { text: GraphText; transform: Transform } | null {
  if (mask.shape !== "text" || mask.text.trim() === "") return null;
  const { width: W, height: H } = size;
  // The mask's centre in the layer (pixels from its centre) taken into the frame by the layer's
  // matrix: the text is drawn there with the clip's turn, scale and mirroring, anchored at it.
  const fx = t.flipX ? -1 : 1;
  const fy = t.flipY ? -1 : 1;
  // A parented clip's chain (S7.3) stays on the text's transform: the centre is the clip's own.
  const own = t.parents ? { ...t, parents: [] } : t;
  const [cx, cy] = applyMatrix(placedMatrix(own, W, H), mask.x * box[0] * W, mask.y * box[1] * H);
  const em = mask.height * box[1] * H;
  const style = TextStyle.parse({
    font: { family: mask.font.family, weight: mask.font.weight, italic: mask.font.italic },
    size: Math.min(MAX_SIZE, (em * UNITS) / Math.min(W, H)),
    fill: { kind: "solid", color: "#ffffff" },
  });
  return {
    text: {
      content: mask.text,
      style,
      runs: [],
      boxMode: "auto",
      width: UNITS,
      duration: 1,
    },
    transform: {
      ...t,
      x: cx / W - 0.5,
      y: cy / H - 0.5,
      anchorX: 0,
      anchorY: 0,
      rotation: t.rotation + fx * fy * mask.rotation,
      mask: null,
      key: null,
      effects: [],
      opacity: 1,
    },
  };
}

/**
 * Every text `timeline` draws, for waiting on their fonts before a frame is read or written: text
 * clips' words and text masks' words (time 0: the fonts matter, not the moment).
 */
export function timelineWords(timeline: Timeline, size: Size): { text: GraphText; time: number }[] {
  return timeline.runs.flatMap((run) => {
    const words: { text: GraphText; time: number }[] = [];
    if (run.text) words.push({ text: run.text, time: 0 });
    const mask = run.transform.mask;
    const placed = mask && textMaskDraw(mask, run.transform, [1, 1], size);
    if (placed) words.push({ text: placed.text, time: 0 });
    return words;
  });
}

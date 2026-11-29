// FPS lag (builtin.effects/fps-lag, S3.4), its time half: while a clip has the effect, the
// picture holds each frame for 1 / fps seconds, and some holds (by the stutter's chance) show the
// hold before them again, so the picture judders while the sound runs on. Pure: the frame shown at
// any time is a function of that time, the effect's frame rate, stutter and seed (AGENTS rule 4),
// never of what was shown before. The effect's shader counts holds the same way for its jolt.
//
// Holds are counted in whole frames of the sequence from the clip's start, so a hold always begins
// on a frame of the sequence: export (one frame at a time) and the paused viewer show exactly the
// frame at the hold's start. Its frame rate and stutter are read as stored; keyframes on them are
// not followed (a hold's length must not depend on the motion of a parameter).

import { FLICKS_PER_SECOND, flicksPerFrame, type LayerTransform, type Rate } from "@renderly/core";
import { random01 } from "@renderly/packs";

export const FPS_LAG_PACK = "builtin.effects";
export const FPS_LAG_ITEM = "fps-lag";

export interface Hold {
  fps: number;
  stutter: number;
  seed: number;
  rate: Rate;
}

const number = (value: unknown, fallback: number, lo: number, hi: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(hi, Math.max(lo, value))
    : fallback;

/** The hold of a transform with FPS lag on, or undefined. Defaults are the item's (9 fps, 0.3). */
export function holdOf(transform: LayerTransform): Hold | undefined {
  const use = transform.effects.find((e) => e.pack === FPS_LAG_PACK && e.item === FPS_LAG_ITEM);
  if (!use) return undefined;
  return {
    fps: number(use.params["fps"], 9, 3, 24),
    stutter: number(use.params["stutter"], 0.3, 0, 1),
    seed: use.seed >>> 0,
    rate: [use.rate[0], use.rate[1]],
  };
}

/** The hold that clip frame `n` falls in, before the stutter (the shader's `floor(t × fps)`). */
function holdAt(hold: Hold, n: number): number {
  const seconds = (n * flicksPerFrame(hold.rate)) / FLICKS_PER_SECOND;
  return Math.floor(seconds * hold.fps + 0.0001);
}

/** The hold clip frame `n` shows: its own, or the one before on a double hold. */
export function shownHold(hold: Hold, n: number): number {
  const h = holdAt(hold, n);
  return h > 0 && random01(hold.seed, (h * 13 + 5) >>> 0) < hold.stutter ? h - 1 : h;
}

/** The clip frame whose picture clip frame `n` shows: the first frame of its hold. */
export function heldFrame(hold: Hold, n: number): number {
  const h = shownHold(hold, Math.max(0, n));
  const perFrame = flicksPerFrame(hold.rate);
  let m = Math.max(0, Math.ceil(((h - 0.0001) * FLICKS_PER_SECOND) / (perFrame * hold.fps)));
  // Float rounding at the edges: settle on the first frame whose hold is h.
  while (m > 0 && holdAt(hold, m - 1) >= h) m--;
  while (holdAt(hold, m) < h) m++;
  return Math.min(m, Math.max(0, n));
}

/** The timeline time whose picture shows at `t`, on a clip with FPS lag that starts at `start`. */
export function heldTime(hold: Hold, start: number, t: number): number {
  const perFrame = flicksPerFrame(hold.rate);
  const n = Math.floor((t - start) / perFrame);
  return start + heldFrame(hold, n) * perFrame;
}

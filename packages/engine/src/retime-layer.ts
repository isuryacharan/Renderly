// Retimed layers (S9.5, decision 0052) as the renderer and the exporter drive them: which frames
// a run reads at a time, how far between them the time is, and drawing the result into the
// layer's target. Both go through `drawRetimed`, so the preview's picture is the export's.

import type { DecodeClient, DecodedFrame, Flicks, ReadOptions } from "@renderly/media";
import { REVERSE_MARGIN } from "@renderly/media";
import type { Compositor } from "./compositor";
import type { FrameUploader } from "./frame-upload";
import type { Retimer, RetimeFrame } from "./retime";
import { sourceTime, type Run } from "./timeline";

/** How the decoder reads `run`: backwards when it is reversed, a frame further when retimed. */
export function readOf(run: Run, holdBytes?: number): ReadOptions | undefined {
  if (run.reverse === undefined && !run.retime) return undefined;
  return {
    ...(run.reverse !== undefined ? { reverse: run.reverse } : {}),
    ...(run.retime ? { extra: true } : {}),
    ...(run.reverse !== undefined && holdBytes !== undefined ? { holdBytes } : {}),
  };
}

/** The frame showing at `time` of `run`'s source. */
export const seekRun = (client: DecodeClient, run: Run, time: Flicks, mode: "exact" | "keyframe") =>
  client.seek(time, mode, run.reverse === undefined ? undefined : { reverse: run.reverse });

/** Where a frame truly starts in the run's source time (a reversed one is sent a little early). */
const startOf = (frame: DecodedFrame): Flicks => frame.start ?? frame.time;

export interface FramePair {
  a: DecodedFrame;
  /** The frame after it, or null at the end of the file. */
  b: DecodedFrame | null;
}

/** The frame showing at `time` of `run`'s source and the one after it, decoded in one go. */
export async function seekPair(
  client: DecodeClient,
  run: Run,
  time: Flicks,
): Promise<FramePair | null> {
  const frames: DecodedFrame[] = [];
  const play = client.play(time, time + 1, (frame) => frames.push(frame), 0, {
    ...(run.reverse !== undefined ? { reverse: run.reverse } : {}),
    extra: true,
  });
  await play.done;
  const [a, b, ...rest] = frames;
  for (const frame of rest) frame.release();
  return a ? { a, b: b ?? null } : null;
}

/**
 * How far `t` is from frame `a` to `b` (0 to 1), and how many output frames pass between them at
 * the speed the run has there (what the shutter is a share of).
 */
export function retimePhase(
  run: Run,
  t: Flicks,
  a: DecodedFrame,
  b: DecodedFrame | null,
): { phase: number; frames: number } {
  if (!b) return { phase: 0, frames: 0 };
  const span = Math.max(1, startOf(b) - startOf(a));
  const at = sourceTime(run, t) - startOf(a);
  // A cut within the decoder's margin of the frame's edge shows the frame itself.
  const phase = at <= REVERSE_MARGIN / 2 ? 0 : Math.min(1, at / span);
  const frame = run.retime?.frame ?? 0;
  const moving = { ...run };
  delete moving.hold;
  const from = Math.max(run.start, t - Math.floor(frame / 2));
  const to = Math.min(run.end, t + Math.ceil(frame / 2));
  const passed = to > from ? (sourceTime(moving, to) - sourceTime(moving, from)) / (to - from) : 0;
  return { phase, frames: passed > 0 ? span / (passed * frame) : 0 };
}

export interface RetimedDraw {
  retimer: Retimer;
  compositor: Compositor;
  uploader: FrameUploader;
  /** The layer whose target gets the picture. */
  layer: number;
  run: Run;
  /** The source's rotation. */
  rotation: number;
  t: Flicks;
  a: DecodedFrame;
  b: DecodedFrame | null;
}

/**
 * Draws a retimed run's picture at `t` into its layer's target. With no GPU memory for the work it
 * shows `a`, as the run without the setting. False when there is no target at all.
 */
export function drawRetimed(draw: RetimedDraw): boolean {
  const { retimer, compositor, uploader, layer, run, rotation, t, a, b } = draw;
  const target = compositor.layerTarget(layer);
  if (!target || !run.retime) return false;
  const fit = run.transform.fit;
  const frame = (decoded: DecodedFrame): RetimeFrame => ({
    id: `${run.source}|${run.reverse ?? ""}|${fit}|${startOf(decoded)}`,
    upload: (into) => uploader.upload(decoded.frame, rotation, into, fit),
  });
  const { phase, frames } = retimePhase(run, t, a, b);
  const share =
    retimer.draw(layer, run.retime, frame(a), b && frame(b), phase, frames, target) ??
    uploader.upload(a.frame, rotation, target, fit);
  compositor.setPictureBox(layer, [share[0], share[1]]);
  return true;
}

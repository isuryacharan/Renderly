// From a project's evaluated sequence (core `evaluateSequence`) to the engine's edit list. The
// editor and the benchmark both go through here, so the benchmark measures what the editor plays.

import {
  cameraMoves,
  camerasOver,
  flicksPerFrame,
  type GraphClip,
  type SequenceGraph,
} from "@renderly/core";
import { mediaImageKey } from "./image-frames";
import type { Cut, MotionBlurUse } from "./timeline";

/** A clip's track matte (S7.5), and its id when it is a matte's source (found by it). */
const refsOf = (clip: GraphClip): Pick<Cut, "clip" | "matte" | "matteSource"> => ({
  ...(clip.matte ? { matte: clip.matte } : {}),
  // Inside a compound a source is known by its path (core `GraphClip.ref`).
  ...(clip.matteSource ? { clip: clip.ref ?? clip.clip, matteSource: true as const } : {}),
});

/**
 * The reverse copy of a media item holding source time [from, to) (decision 0052): its index in
 * the source list and the source time it begins at; null when there is none. Preview only.
 */
export type QuickCopies = (
  media: string,
  from: number,
  to: number,
) => { source: number; start: number } | null;

/**
 * One cut per clip on every drawing layer; layer numbers are the graph's (0 is the bottom), and
 * layer 0's sound is muted when its track is. `source` gives a media item's index in the engine's
 * source list, or null to leave its clips out (the file cannot be read). A transition's pieces
 * (S3.3) go on layer `graph.layers.length + i` for the transition on layer i, muted.
 */
export function cutsFromGraph(
  graph: SequenceGraph,
  source: (media: string) => number | null,
  quick?: QuickCopies,
): Cut[] {
  const cuts: Cut[] = [];
  const use: MotionBlurUse = { frame: flicksPerFrame(graph.fps), ...graph.motionBlur };
  // Reversed footage, and pictures made between frames (S9.5).
  const quickOf = (clip: GraphClip, reverse: number): Pick<Cut, "quick"> => {
    const copy = quick?.(clip.media, Math.max(0, reverse - clip.out), reverse - clip.in);
    return copy ? { quick: { source: copy.source, reverse: reverse - copy.start } } : {};
  };
  const footage = (clip: GraphClip): Pick<Cut, "reverse" | "quick" | "retime"> => ({
    ...(clip.reverse !== undefined
      ? { reverse: clip.reverse, ...quickOf(clip, clip.reverse) }
      : {}),
    ...(clip.retime ? { retime: { ...clip.retime, frame: use.frame } } : {}),
  });
  // Motion blur (S5.6): clips that move with it on carry the sequence's shutter and samples, and so
  // do those a camera with it on moves (S7.4), texts included, for that camera's movement alone.
  const blur = (clip: GraphClip) =>
    clip.motionBlur
      ? { motionBlur: use }
      : camerasOver(clip).some((c) => c.motionBlur === true && cameraMoves(c))
        ? { motionBlur: { ...use, cameraOnly: true as const } }
        : {};
  /** What places a clip above its own transform: its parents (S7.3) and the cameras (S7.4). */
  const placed = (clip: GraphClip) => ({
    ...(clip.parents ? { parents: clip.parents } : {}),
    ...(clip.cameras ? { cameras: clip.cameras } : {}),
  });
  // Inlined from compound clips (S7.2): the chain, the clock and the window's length. A stretch of
  // a remapped clip (S9.6) has the clock too, and its source time outright.
  const nest = (clip: GraphClip) =>
    clip.chain || clip.clock
      ? {
          ...(clip.chain ? { chain: clip.chain } : {}),
          ...(clip.source ? { sourceClock: clip.source } : {}),
          ...(clip.clock ? { clock: clip.clock, length: clip.duration } : {}),
          ...(clip.base !== undefined ? { base: clip.base } : {}),
        }
      : {};
  graph.layers.forEach((layer, index) => {
    for (const clip of layer.clips) {
      if (clip.adjustment) {
        cuts.push({
          source: -1,
          in: 0,
          out: clip.duration,
          start: clip.start,
          layer: index,
          transform: clip.transform,
          muted: true,
          adjustment: true,
          ...(clip.keys ? { keys: clip.keys } : {}),
          ...placed(clip),
          ...refsOf(clip),
          ...nest(clip),
        });
        continue;
      }
      if (clip.text) {
        // A text clip (S4.3): nothing to decode; the compositor draws its text.
        cuts.push({
          source: -1,
          in: 0,
          out: clip.duration,
          start: clip.start,
          layer: index,
          transform: clip.transform,
          muted: true,
          text: clip.text,
          ...(clip.keys ? { keys: clip.keys } : {}),
          ...placed(clip),
          ...refsOf(clip),
          ...blur(clip),
          ...nest(clip),
        });
        continue;
      }
      if (clip.shape) {
        // A shape clip (S10.3): nothing to decode; the compositor draws its shape.
        cuts.push({
          source: -1,
          in: 0,
          out: clip.duration,
          start: clip.start,
          layer: index,
          transform: clip.transform,
          muted: true,
          shape: clip.shape,
          ...(clip.keys ? { keys: clip.keys } : {}),
          ...placed(clip),
          ...refsOf(clip),
          ...blur(clip),
          ...nest(clip),
        });
        continue;
      }
      if (clip.sticker || clip.image || clip.generator) {
        // A sticker (S3.10), an image file (decision 0064) or a generator (S12.1): nothing to
        // decode; the compositor draws it.
        cuts.push({
          source: -1,
          in: clip.in,
          out: clip.out,
          start: clip.start,
          layer: index,
          transform: clip.transform,
          muted: true,
          ...(clip.generator
            ? { generator: clip.generator }
            : { sticker: clip.sticker ?? mediaImageKey(clip.media) }),
          ...(clip.keys ? { keys: clip.keys } : {}),
          ...placed(clip),
          ...refsOf(clip),
          ...blur(clip),
          ...(clip.freeze ? { freeze: true } : {}),
          ...(clip.timing ? { timing: clip.timing } : {}),
          ...nest(clip),
        });
        continue;
      }
      const i = source(clip.media);
      if (i === null) continue;
      cuts.push({
        source: i,
        in: clip.in,
        out: clip.out,
        start: clip.start,
        layer: index,
        transform: clip.transform,
        // A freeze frame is silent.
        muted: layer.muted || clip.freeze === true,
        media: clip.media,
        ...footage(clip),
        ...(clip.keys ? { keys: clip.keys } : {}),
        ...placed(clip),
        ...refsOf(clip),
        ...blur(clip),
        ...(clip.freeze ? { freeze: true } : {}),
        ...(clip.timing ? { timing: clip.timing } : {}),
        ...(clip.source && clip.origin !== undefined ? { origin: clip.origin } : {}),
        ...nest(clip),
      });
    }
    // A transition's pieces play on a layer of their own above every real layer (timeline.ts).
    for (const transition of layer.transitions ?? []) {
      const pair = {
        layer: index,
        start: transition.start,
        at: transition.at,
        end: transition.end,
        use: transition.use,
      };
      for (const clip of transition.pieces) {
        const i = clip.image ? -1 : source(clip.media);
        if (i === null) continue;
        cuts.push({
          source: i,
          ...(clip.image ? { sticker: mediaImageKey(clip.media) } : {}),
          in: clip.in,
          out: clip.out,
          start: clip.start,
          layer: graph.layers.length + index,
          transform: clip.transform,
          muted: true,
          media: clip.media,
          ...footage(clip),
          ...(clip.keys ? { keys: clip.keys } : {}),
          ...placed(clip),
          ...blur(clip),
          ...(clip.freeze ? { freeze: true } : {}),
          ...(clip.origin !== undefined ? { origin: clip.origin } : {}),
          ...nest(clip),
          pair,
        });
      }
    }
  });
  return cuts;
}

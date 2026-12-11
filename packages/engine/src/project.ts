// From a project's evaluated sequence (core `evaluateSequence`) to the engine's edit list. The
// editor and the benchmark both go through here, so the benchmark measures what the editor plays.

import { flicksPerFrame, type GraphClip, type SequenceGraph } from "@renderly/core";
import type { Cut, MotionBlurUse } from "./timeline";

/** A clip's track matte (S7.5), and its id when it is a matte's source (found by it). */
const refsOf = (clip: GraphClip): Pick<Cut, "clip" | "matte" | "matteSource"> => ({
  ...(clip.matte ? { matte: clip.matte } : {}),
  ...(clip.matteSource ? { clip: clip.clip, matteSource: true as const } : {}),
});

/**
 * One cut per clip on every drawing layer; layer numbers are the graph's (0 is the bottom), and
 * layer 0's sound is muted when its track is. `source` gives a media item's index in the engine's
 * source list, or null to leave its clips out (the file cannot be read). A transition's pieces
 * (S3.3) go on layer `graph.layers.length + i` for the transition on layer i, muted.
 */
export function cutsFromGraph(
  graph: SequenceGraph,
  source: (media: string) => number | null,
): Cut[] {
  const cuts: Cut[] = [];
  const use: MotionBlurUse = { frame: flicksPerFrame(graph.fps), ...graph.motionBlur };
  // Motion blur (S5.6): clips that move with it on carry the sequence's shutter and samples.
  const blur = (clip: GraphClip) => (clip.motionBlur ? { motionBlur: use } : {});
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
          ...(clip.parents ? { parents: clip.parents } : {}),
          ...refsOf(clip),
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
          ...(clip.parents ? { parents: clip.parents } : {}),
          ...refsOf(clip),
        });
        continue;
      }
      if (clip.sticker) {
        // A sticker (S3.10): nothing to decode; the compositor draws it from its item.
        cuts.push({
          source: -1,
          in: clip.in,
          out: clip.out,
          start: clip.start,
          layer: index,
          transform: clip.transform,
          muted: true,
          sticker: clip.sticker,
          ...(clip.keys ? { keys: clip.keys } : {}),
          ...(clip.parents ? { parents: clip.parents } : {}),
          ...refsOf(clip),
          ...blur(clip),
          ...(clip.freeze ? { freeze: true } : {}),
          ...(clip.timing ? { timing: clip.timing } : {}),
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
        ...(clip.keys ? { keys: clip.keys } : {}),
        ...(clip.parents ? { parents: clip.parents } : {}),
        ...refsOf(clip),
        ...blur(clip),
        ...(clip.freeze ? { freeze: true } : {}),
        ...(clip.timing ? { timing: clip.timing } : {}),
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
        const i = source(clip.media);
        if (i === null) continue;
        cuts.push({
          source: i,
          in: clip.in,
          out: clip.out,
          start: clip.start,
          layer: graph.layers.length + index,
          transform: clip.transform,
          muted: true,
          ...(clip.keys ? { keys: clip.keys } : {}),
          ...(clip.parents ? { parents: clip.parents } : {}),
          ...blur(clip),
          ...(clip.freeze ? { freeze: true } : {}),
          ...(clip.origin !== undefined ? { origin: clip.origin } : {}),
          pair,
        });
      }
    }
  });
  return cuts;
}

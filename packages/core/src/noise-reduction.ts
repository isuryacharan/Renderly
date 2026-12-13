// What a noise reduction listens to when it learns its noise (S8.3, decision 0053): exactly the
// sound that reaches the node, so the profile fits whatever comes before it. The listening itself
// runs over the export path's mix (packages/audio noise.ts); here is only which mix.

import { evaluateAudio, type AudioEffectUse, type EvaluateAudioOptions } from "./evaluate-audio";
import { clipSubject, masterSubject, type LoudnessSubject } from "./loudness";
import type { Project } from "./schema";

/** The chain the node is in: one clip's, a track's, or a sequence's master. */
export type NoiseTarget = { clip: string } | { track: string } | { master: string };

/** The nodes before `id`; none of them for a node not there yet, which goes first. */
function before(chain: readonly AudioEffectUse[] | undefined, id: string | null) {
  const at = chain?.findIndex((n) => n.id === id) ?? -1;
  return at > 0 ? (chain as readonly AudioEffectUse[]).slice(0, at) : [];
}

/**
 * The mix a noise reduction with `id` on `target` hears (`null`: one that will be added first):
 * - on a clip, the clip's own sound over its span, through the effects before the node;
 * - on a track, the sum of the track's clips from the first to the last, muted or not;
 * - on the master, the whole mix over the marked range.
 * Null when nothing there sounds.
 */
export function noiseSubject(
  project: Project,
  target: NoiseTarget,
  id: string | null,
  options: Pick<EvaluateAudioOptions, "available"> = {},
): LoudnessSubject | null {
  if ("clip" in target) {
    const sequence = project.sequences.find((s) =>
      s.tracks.some((t) => t.clips.some((c) => c.id === target.clip)),
    );
    const subject = sequence && clipSubject(project, sequence.id, target.clip, options);
    const voice = subject?.graph.voices[0];
    if (!subject || !voice) return null;
    const { effects, ...bare } = voice;
    const kept = before(effects, id);
    return {
      ...subject,
      graph: { ...subject.graph, voices: [{ ...bare, ...(kept.length ? { effects: kept } : {}) }] },
    };
  }
  if ("track" in target) {
    const sequence = project.sequences.find((s) => s.tracks.some((t) => t.id === target.track));
    if (!sequence) return null;
    const graph = evaluateAudio(project, sequence.id, {
      ...options,
      everyTrack: true,
      loudness: "clips",
      masterEffects: false,
    });
    const index = graph.tracks.findIndex((t) => t.id === target.track);
    const info = graph.tracks[index];
    const voices = graph.voices.filter((v) => v.track === index).map((v) => ({ ...v, track: 0 }));
    if (!info || voices.length === 0) return null;
    const { effects, ...bare } = info;
    const kept = before(effects, id);
    return {
      graph: {
        ...graph,
        tracks: [{ ...bare, ...(kept.length ? { effects: kept } : {}) }],
        voices,
      },
      from: Math.min(...voices.map((v) => v.start)),
      to: Math.max(...voices.map((v) => v.end)),
    };
  }
  const subject = masterSubject(project, target.master, options);
  if (subject.graph.voices.length === 0) return null;
  const kept = before(evaluateAudio(project, target.master, options).masterEffects, id);
  // The master's own loudness gain comes before its chain, so the node hears it.
  const master = project.sequences.find((s) => s.id === target.master)?.loudness?.gain ?? 0;
  return {
    ...subject,
    graph: {
      ...subject.graph,
      ...(master !== 0 ? { master } : {}),
      ...(kept.length ? { masterEffects: kept } : {}),
    },
  };
}

// Loudness normalisation (S8.1): the commands that store a normalisation, the rule that turns a
// measurement into a gain, and what is measured. The measuring itself (EBU R128) runs over the
// export path's mix in @renderly/audio; these commands only take its numbers, so the gain is
// stored data and preview and export apply the same one.
//
// - A clip is measured on its own, as it sounds at volume 0 dB: its own sound (channel mapping,
//   timing) over its span, with no volume keys, pan or fades and whether or not its track is
//   muted or soloed. Its gain then sits under the volume, so volume changes still work on top.
// - The master is measured as the sequence plays over its marked range (export's default), with
//   the clips' own normalisations and without the master's.
// - The gain is the target less the measured loudness, lowered when the true peak would pass the
//   ceiling: a gain, not a limiter, so a peaky sound ends under its target rather than clipped.

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { markedRange } from "./editing-commands";
import { evaluateAudio, type AudioGraph, type EvaluateAudioOptions } from "./evaluate-audio";
import { loudnessFields } from "./loudness-schema";
import { Id, type Clip, type Project } from "./schema";

/** Targets people pick, in LUFS, with the usual true-peak ceiling. */
export const LOUDNESS_PRESETS = [
  { id: "streaming", target: -14, ceiling: -1 },
  { id: "podcast", target: -16, ceiling: -1 },
  { id: "broadcast", target: -23, ceiling: -1 },
] as const;
export type LoudnessPresetId = (typeof LOUDNESS_PRESETS)[number]["id"];

/** What a measurement gives a normalisation. */
export interface LoudnessReading {
  /** Integrated loudness, LUFS; -Infinity when everything was under the gates. */
  integrated: number;
  /** True peak, dBTP. */
  truePeak: number;
  /** Loudness range, LU. */
  range: number;
}

/** Gains are stored to a thousandth of a decibel. */
const round = (db: number) => Math.round(db * 1000) / 1000;

/**
 * The gain, in dB, that brings `measured` LUFS to `target` while keeping the true peak at or
 * under `ceiling`, within the stored range (-60 to +60 dB).
 */
export function normalisationGain(
  measured: number,
  truePeak: number,
  target: number,
  ceiling: number,
): number {
  const gain = Math.min(target - measured, ceiling - truePeak);
  return round(Math.min(60, Math.max(-60, gain)));
}

const Measured = z.strictObject({
  measured: loudnessFields.measured.unwrap(),
  truePeak: loudnessFields.truePeak.unwrap(),
  range: loudnessFields.range.unwrap().optional(),
});
const Target = {
  target: loudnessFields.target.unwrap(),
  ceiling: loudnessFields.ceiling.unwrap(),
};

type DProject = Draft<Project>;

function locate(project: DProject, id: string) {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip) return { sequence, track, clip };
    }
  throw new CommandError("not-found", `No clip ${id}`, "clips");
}

function stored(reading: z.infer<typeof Measured>, target: number, ceiling: number) {
  return {
    gain: normalisationGain(reading.measured, reading.truePeak, target, ceiling),
    target,
    ceiling,
    measured: reading.measured,
    truePeak: reading.truePeak,
    range: reading.range ?? 0,
  };
}

/**
 * Normalises clips: each gets a `loudness` component whose gain brings its measured loudness to
 * the target under the ceiling. One undo step for all of them.
 */
export const NormalizeClips = defineCommand({
  type: "loudness.normalizeClips",
  payload: z.strictObject({
    clips: z
      .array(Measured.extend({ clip: Id }))
      .min(1)
      .refine((c) => new Set(c.map((x) => x.clip)).size === c.length, "lists a clip twice"),
    ...Target,
  }),
  label: ({ clips, target }) =>
    clips.length === 1
      ? `Normalise to ${target} LUFS`
      : `Normalise ${clips.length} clips to ${target} LUFS`,
  apply: (project, { clips, target, ceiling }) => {
    for (const reading of clips) {
      const { track, clip } = locate(project, reading.clip);
      if (track.locked) throw new CommandError("rejected", "The track is locked", "clips");
      if (clip.media === undefined)
        throw new CommandError("rejected", "Only clips with sound can be normalised", "clips");
      const list = clip.components as Record<string, unknown>[];
      const value = { type: "loudness", ...stored(reading, target, ceiling) };
      const at = list.findIndex((c) => c["type"] === "loudness");
      if (at >= 0) list[at] = value;
      else list.push(value);
    }
  },
});

/** Normalises a sequence's master: its mix is turned by a gain that brings it to the target. */
export const NormalizeMaster = defineCommand({
  type: "loudness.normalizeMaster",
  payload: Measured.extend({ sequence: Id, ...Target }),
  label: ({ target }) => `Normalise the mix to ${target} LUFS`,
  apply: (project, { sequence: id, target, ceiling, ...reading }) => {
    const sequence = project.sequences.find((s) => s.id === id);
    if (!sequence) throw new CommandError("not-found", `No sequence ${id}`, "sequence");
    sequence.loudness = stored(reading, target, ceiling);
  },
});

/** Takes normalisations off: of some clips, of the master, or both. */
export const ClearLoudness = defineCommand({
  type: "loudness.clear",
  payload: z
    .strictObject({
      sequence: Id,
      clips: z.array(Id).default([]),
      master: z.boolean().default(false),
    })
    .refine((p) => p.master || p.clips.length > 0, "names nothing to clear"),
  label: ({ clips, master }) =>
    master && clips.length === 0 ? "Clear the mix's normalisation" : "Clear normalisation",
  apply: (project, { sequence: id, clips, master }) => {
    const sequence = project.sequences.find((s) => s.id === id);
    if (!sequence) throw new CommandError("not-found", `No sequence ${id}`, "sequence");
    if (master) delete sequence.loudness;
    for (const clipId of clips) {
      const { track, clip } = locate(project, clipId);
      if (track.locked) throw new CommandError("rejected", "The track is locked", "clips");
      const list = clip.components as Record<string, unknown>[];
      const at = list.findIndex((c) => c["type"] === "loudness");
      if (at >= 0) list.splice(at, 1);
    }
  },
});

/** The clip's stored normalisation, if any. */
export function clipLoudness(clip: Clip): (z.infer<typeof Measured> & { gain: number }) | null {
  const found = (clip.components as { type: string }[]).find((c) => c.type === "loudness") as
    (z.infer<typeof Measured> & { gain: number }) | undefined;
  return found ?? null;
}

/** What to measure: a mix of one sequence over timeline [from, to). */
export interface LoudnessSubject {
  graph: AudioGraph;
  from: number;
  to: number;
}

/**
 * What a clip is measured over: its own sound alone at volume 0 dB (no volume keys, pan, fades
 * or normalisation; its own audio effects on, its track's off), over its span, muted or soloed tracks or not. Null when it has no sound that
 * plays (a picture without sound, a freeze frame, media that cannot be read, sound turned off).
 */
export function clipSubject(
  project: Project,
  sequenceId: string,
  clipId: string,
  options: Pick<EvaluateAudioOptions, "available"> = {},
): LoudnessSubject | null {
  const graph = evaluateAudio(project, sequenceId, {
    ...options,
    everyTrack: true,
    loudness: "none",
  });
  // One voice, or one for every stretch of a remapped clip (S9.6).
  const voices = graph.voices.filter((v) => v.clip === clipId && v.id === undefined);
  const from = Math.min(...voices.map((v) => v.start));
  const to = Math.max(...voices.map((v) => v.end));
  if (voices.length === 0) return null;
  const alone = voices.map((voice) => ({
    clip: voice.clip,
    track: 0,
    media: voice.media,
    stream: voice.stream,
    in: voice.in,
    start: voice.start,
    end: voice.end,
    ...(voice.reverse !== undefined ? { reverse: voice.reverse } : {}),
    ...(voice.timing ? { timing: voice.timing, keepPitch: voice.keepPitch ?? true } : {}),
    gain: 0,
    pan: 0,
    channels: voice.channels,
    fadeIn: 0,
    fadeOut: 0,
    fadeInCurve: "linear" as const,
    fadeOutCurve: "linear" as const,
    // Its own audio effects stay on (decision 0047): normalisation is a gain after them.
    ...(voice.effects ? { effects: voice.effects } : {}),
    ...(voice.keyStart !== undefined ? { keyStart: voice.keyStart } : {}),
  }));
  return {
    graph: {
      sequence: graph.sequence,
      // One track without the track's effects: the clip is measured alone.
      tracks: graph.tracks.slice(0, 1).map((track) => {
        const copy = { ...track };
        delete copy.effects;
        return copy;
      }),
      voices: alone,
      duration: to,
    },
    from,
    to,
  };
}

/**
 * What the master is measured over: the sequence as it plays, with the clips' normalisations and
 * without the master's own gain and audio effects, over its marked range (what an export renders by default).
 */
export function masterSubject(
  project: Project,
  sequenceId: string,
  options: Pick<EvaluateAudioOptions, "available"> = {},
): LoudnessSubject {
  const sequence = project.sequences.find((s) => s.id === sequenceId);
  if (!sequence) throw new RangeError(`No sequence ${sequenceId}`);
  const graph = evaluateAudio(project, sequenceId, {
    ...options,
    loudness: "clips",
    masterEffects: false,
  });
  const { from, to } = markedRange(sequence);
  return { graph, from, to };
}

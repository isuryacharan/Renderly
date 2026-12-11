// What a sequence sounds like (S2.4): every clip whose sound plays, as a voice the mixer reads.
// Pure, like `evaluateSequence`: preview and export mix the same answer.
//
// - Audio clips on audio tracks and video clips on video tracks both sound (a video clip's own
//   sound, unless it was detached). Hidden video tracks still sound; muted tracks do not.
// - When any track of the sequence is soloed, only soloed tracks sound.
// - Disabled clips, clips whose `audio` component is off, media without sound or that cannot be
//   read, and freeze frames (speed 0) are silent.
// - Clips at other speeds carry their timing (timemap.ts) and whether they keep their pitch.

import { AUDIO_EFFECT_TYPES, type AudioEffect, type AudioEffectType } from "./audio-effects-schema";
import type { ChannelMap, FadeCurve } from "./components";
import { stableHash } from "./evaluate";
import type { Key } from "./keyframes";
import type { Clip, Project, Sequence, Track } from "./schema";
import { clipEnd, clipTiming, sequenceDuration } from "./timeline";
import { trackTransitions } from "./transitions";
import type { ClipTiming } from "./timemap";

/**
 * One node of an audio effect chain as the mix reads it (S8.2): its stored values and, on a clip,
 * its keys in clip time.
 */
export interface AudioEffectUse {
  type: AudioEffectType;
  id: string;
  enabled: boolean;
  values: Record<string, number | boolean>;
  keys?: Record<string, Key[]>;
}

export interface AudioVoice {
  clip: string;
  /** Index into `AudioGraph.tracks`. */
  track: number;
  media: string;
  /** Which of the file's audio streams. */
  stream: number;
  /** Source time at `start`; the voice plays timeline [start, end), at speed 1 without `timing`. */
  in: number;
  start: number;
  end: number;
  /** How time runs when the speed is not 1, and whether the sound keeps its pitch then. */
  timing?: ClipTiming;
  keepPitch?: boolean;
  /** Decibels, and its keys in clip time when animated. */
  gain: number;
  gainKeys?: Key[];
  /** -1 left to 1 right, and its keys in clip time when animated. */
  pan: number;
  panKeys?: Key[];
  channels: ChannelMap;
  /** Fade lengths in flicks from the start and to the end, with their shapes. */
  fadeIn: number;
  fadeOut: number;
  fadeInCurve: FadeCurve;
  fadeOutCurve: FadeCurve;
  /** The clip's loudness normalisation (S8.1), in dB, applied under the volume; absent for 0. */
  trim?: number;
  /** The clip's audio effects (S8.2), in order, before the trim; absent for none. */
  effects?: AudioEffectUse[];
}

export interface AudioTrackInfo {
  id: string;
  name: string;
  kind: Track["kind"];
  /** The track's audio effects (S8.2), on the sum of its clips; absent for none. */
  effects?: AudioEffectUse[];
}

export interface AudioGraph {
  sequence: string;
  /** Tracks that sound, in the sequence's order: what the level meters show. */
  tracks: AudioTrackInfo[];
  /** Sorted by start. */
  voices: AudioVoice[];
  duration: number;
  /** The master's loudness normalisation (S8.1), in dB, over the whole mix; absent for 0. */
  master?: number;
  /** The master's audio effects (S8.2), after its loudness gain; absent for none. */
  masterEffects?: AudioEffectUse[];
}

export interface EvaluateAudioOptions {
  /** False for media that cannot be read now: its clips are silent. */
  available?: (media: string) => boolean;
  /** True gives every track a voice, muted, soloed or not (measuring one clip, S8.1). */
  everyTrack?: boolean;
  /**
   * Which loudness normalisations apply (S8.1): all of them (the default, what plays), the clips'
   * only (measuring the master), or none (measuring a clip).
   */
  loudness?: "all" | "clips" | "none";
  /** False leaves the master's own audio effects out (measuring the master, S8.1). */
  masterEffects?: boolean;
}

interface AudioComponent {
  enabled?: boolean;
  gain?: number;
  pan?: number;
  channels?: ChannelMap;
  stream?: number;
  keys?: Record<string, Key[]>;
}

interface FadeComponent {
  in?: number;
  out?: number;
  inCurve?: FadeCurve;
  outCurve?: FadeCurve;
}

const find = <T>(clip: Clip, type: string) =>
  (clip.components as { type: string }[]).find((c) => c.type === type) as T | undefined;

export function evaluateAudio(
  project: Project,
  sequenceId: string,
  options: EvaluateAudioOptions = {},
): AudioGraph {
  const sequence = project.sequences.find((s) => s.id === sequenceId);
  if (!sequence) throw new RangeError(`No sequence ${sequenceId}`);
  const available = options.available ?? (() => true);
  const every = options.everyTrack === true;
  const normalise = options.loudness ?? "all";
  const soloing =
    !every && sequence.tracks.some((t) => t.solo && (t.kind === "audio" || t.kind === "video"));
  const tracks: AudioTrackInfo[] = [];
  const voices: AudioVoice[] = [];
  for (const track of sequence.tracks) {
    if (track.kind !== "audio" && track.kind !== "video") continue;
    if (!every && (track.muted || (soloing && !track.solo))) continue;
    const index = tracks.length;
    const trackEffects = track.audioEffects?.map(chainUse) ?? [];
    tracks.push({
      id: track.id,
      name: track.name,
      kind: track.kind,
      ...(trackEffects.length ? { effects: trackEffects } : {}),
    });
    for (const clip of track.clips) {
      if (!clip.enabled || clip.media === undefined || clip.speed === 0) continue;
      const media = project.media.find((m) => m.id === clip.media);
      if (!media?.audio || !available(media.id)) continue;
      const sound = find<AudioComponent>(clip, "audio");
      if (sound?.enabled === false) continue;
      const fade = find<FadeComponent>(clip, "audioFade");
      const gainKeys = sound?.keys?.["gain"];
      const panKeys = sound?.keys?.["pan"];
      const timing = clipTiming(clip);
      const timed = timing.curve !== undefined || timing.span !== clip.duration;
      const speed = find<{ keepPitch?: boolean }>(clip, "speed");
      const trim =
        normalise === "none" ? 0 : (find<{ gain?: number }>(clip, "loudness")?.gain ?? 0);
      voices.push({
        clip: clip.id,
        track: index,
        media: media.id,
        stream: Math.min(sound?.stream ?? 0, media.audio.streams - 1),
        in: clip.in,
        start: clip.start,
        end: clipEnd(clip),
        ...(timed ? { timing, keepPitch: speed?.keepPitch ?? true } : {}),
        gain: sound?.gain ?? 0,
        ...(gainKeys?.length ? { gainKeys } : {}),
        pan: sound?.pan ?? 0,
        ...(panKeys?.length ? { panKeys } : {}),
        channels: sound?.channels ?? "stereo",
        fadeIn: Math.min(fade?.in ?? 0, clip.duration),
        fadeOut: Math.min(fade?.out ?? 0, clip.duration),
        fadeInCurve: fade?.inCurve ?? "linear",
        fadeOutCurve: fade?.outCurve ?? "linear",
        ...(trim !== 0 ? { trim } : {}),
        ...clipEffects(clip),
      });
    }
  }
  crossfadeTransitions(sequence, voices);
  voices.sort((a, b) => a.start - b.start || a.track - b.track);
  const master = normalise === "all" ? (sequence.loudness?.gain ?? 0) : 0;
  const masterEffects =
    options.masterEffects === false ? [] : (sequence.masterEffects?.map(chainUse) ?? []);
  return {
    sequence: sequence.id,
    tracks,
    voices,
    duration: sequenceDuration(sequence),
    ...(master !== 0 ? { master } : {}),
    ...(masterEffects.length ? { masterEffects } : {}),
  };
}

const values = (node: Record<string, unknown>) => {
  const out: Record<string, number | boolean> = {};
  for (const [key, value] of Object.entries(node))
    if (key !== "type" && key !== "id" && key !== "enabled" && key !== "keys")
      if (typeof value === "number" || typeof value === "boolean") out[key] = value;
  return out;
};

/** A track's or the master's node as the mix reads it. */
function chainUse(node: AudioEffect): AudioEffectUse {
  return { type: node.type, id: node.id, enabled: node.enabled, values: values(node) };
}

/** A clip's audio effects, in their order among its components, with their keys. */
function clipEffects(clip: Clip): { effects?: AudioEffectUse[] } {
  const effects: AudioEffectUse[] = [];
  for (const c of clip.components as Record<string, unknown>[]) {
    const type = c["type"] as AudioEffectType;
    if (!(AUDIO_EFFECT_TYPES as readonly string[]).includes(type)) continue;
    const keys = c["keys"] as Record<string, Key[]> | undefined;
    effects.push({
      type,
      id: c["id"] as string,
      enabled: c["enabled"] !== false,
      values: values(c),
      ...(keys && Object.keys(keys).length ? { keys } : {}),
    });
  }
  return effects.length ? { effects } : {};
}

/** How many limiters a chain holds: each delays it by the same lookahead (decision 0047). */
const limiters = (chain: readonly AudioEffectUse[] | undefined) =>
  chain?.filter((n) => n.type === "audioLimiter").length ?? 0;

/**
 * Overlap transitions crossfade the two clips' sounds (S3.3), with equal power over the window: the
 * outgoing clip fades out over its last `d`, and the incoming clip's sound starts `d` before its
 * start, read from its head handle, fading in. An incoming clip without the handle (or at another
 * speed) fades in from its start over `d` instead. The crossfade takes the place of the clips' own
 * fades at that cut. At-cut transitions leave the sound as it is: it cuts at the cut.
 */
function crossfadeTransitions(sequence: Sequence, voices: AudioVoice[]): void {
  for (const track of sequence.tracks) {
    for (const window of trackTransitions(sequence, track)) {
      if (window.end !== window.at) continue; // at the cut: no crossfade
      const a = voices.find((v) => v.clip === window.from);
      const b = voices.find((v) => v.clip === window.to);
      const d = window.at - window.start;
      if (a) {
        a.fadeOut = d;
        a.fadeOutCurve = "equalPower";
      }
      if (!b) continue;
      const clip = track.clips.find((c) => c.id === b.clip);
      if (clip && !b.timing && clip.speed === 1 && b.in >= d) {
        b.start -= d;
        b.in -= d;
      }
      b.fadeIn = d;
      b.fadeInCurve = "equalPower";
    }
  }
}

/** Changes exactly when what the mix plays changes (not the names of tracks). */
export function audioGraphHash(graph: AudioGraph): string {
  return stableHash([
    graph.duration,
    graph.tracks.length,
    graph.voices,
    graph.master ?? 0,
    graph.tracks.map((t) => t.effects ?? null),
    graph.masterEffects ?? null,
  ]);
}

/**
 * The part of the hash that decides which samples are decoded: media, streams and timing. When it
 * is unchanged, a playing mix can take new volumes, pans and fades without restarting.
 */
export function audioSourcesHash(graph: AudioGraph): string {
  return stableHash([
    graph.duration,
    graph.voices.map((v) => [
      v.media,
      v.stream,
      v.in,
      v.start,
      v.end,
      v.timing ?? null,
      v.keepPitch ?? null,
      limiters(v.effects),
    ]),
    // Limiters set how far the mix reads ahead (decision 0047): adding or removing one restarts.
    graph.tracks.map((t) => limiters(t.effects)),
    limiters(graph.masterEffects),
  ]);
}

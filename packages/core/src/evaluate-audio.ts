// What a sequence sounds like (S2.4): every clip whose sound plays, as a voice the mixer reads.
// Pure, like `evaluateSequence`: preview and export mix the same answer.
//
// - Audio clips on audio tracks and video clips on video tracks both sound (a video clip's own
//   sound, unless it was detached). Hidden video tracks still sound; muted tracks do not.
// - When any track of the sequence is soloed, only soloed tracks sound.
// - Disabled clips, clips whose `audio` component is off, media without sound or that cannot be
//   read, and freeze frames (speed 0) are silent.
// - Clips at other speeds carry their timing (timemap.ts) and whether they keep their pitch.

import type { ChannelMap, FadeCurve } from "./components";
import { stableHash } from "./evaluate";
import type { Key } from "./keyframes";
import type { Clip, Project, Sequence, Track } from "./schema";
import { clipEnd, clipTiming, sequenceDuration } from "./timeline";
import { trackTransitions } from "./transitions";
import type { ClipTiming } from "./timemap";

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
}

export interface AudioTrackInfo {
  id: string;
  name: string;
  kind: Track["kind"];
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
    tracks.push({ id: track.id, name: track.name, kind: track.kind });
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
      });
    }
  }
  crossfadeTransitions(sequence, voices);
  voices.sort((a, b) => a.start - b.start || a.track - b.track);
  const master = normalise === "all" ? (sequence.loudness?.gain ?? 0) : 0;
  return {
    sequence: sequence.id,
    tracks,
    voices,
    duration: sequenceDuration(sequence),
    ...(master !== 0 ? { master } : {}),
  };
}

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
  return stableHash([graph.duration, graph.tracks.length, graph.voices, graph.master ?? 0]);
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
    ]),
  ]);
}

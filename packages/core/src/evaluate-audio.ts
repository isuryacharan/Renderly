// What a sequence sounds like (S2.4): every clip whose sound plays, as a voice the mixer reads.
// Pure, like `evaluateSequence`: preview and export mix the same answer.
//
// - Audio clips on audio tracks and video clips on video tracks both sound (a video clip's own
//   sound, unless it was detached). Hidden video tracks still sound; muted tracks do not.
// - When any track of the sequence is soloed, only soloed tracks sound.
// - Disabled clips, clips whose `audio` component is off, media without sound or that cannot be
//   read, and freeze frames (speed 0) are silent.
// - Clips at other speeds carry their timing (timemap.ts) and whether they keep their pitch.
// - A compound clip (S7.2, decision 0041) sounds with the voices of its nested sequence, mapped
//   through its constant speed and trimmed to it, on the compound's track; the compound's own
//   volume, pan (a second balance), fades and normalisation apply over them as an outer stage.
//   A frozen or disabled compound, or one whose `audio` component is off, is silent.
// - A remapped clip or compound (S9.6, decision 0056) is a voice for every stretch that runs one
//   way, forwards or backwards; held stretches and those faster than FASTEST are silent.

import {
  AUDIO_EFFECT_TYPES,
  LOOKAHEAD_EFFECTS,
  type AudioEffect,
  type AudioEffectType,
} from "./audio-effects-schema";
import type { ChannelMap, FadeCurve } from "./components";
import { stableHash } from "./evaluate";
import type { Key } from "./keyframes";
import { drivenSequence } from "./links";
import type { Clip, Project, Sequence, Track } from "./schema";
import { reversedFrom } from "./reverse";
import {
  remapKeys,
  remapOf,
  remapPieces,
  remapStep,
  REVERSE_SLACK,
  type RemapComponent,
} from "./remap";
import { clockAt, thenClock, thenLine, thenStep, whenClock, type Clock } from "./clock";
import { clipEnd, clipTiming, sequenceDuration } from "./timeline";
import { trackTransitions } from "./transitions";
import { MAX_NESTING } from "./compound";
import { sliceCurve, sourceOffset, type ClipTiming } from "./timemap";

/**
 * The volume, balance and fades of a compound clip a voice plays inside (S7.2). Times are on the
 * timeline the voice plays on; its keys are in the compound's clip time, `(t - keyStart) ×
 * keyRate`.
 */
export interface AudioStage {
  gain: number;
  gainKeys?: Key[];
  /** A balance: -1 left to 1 right. */
  pan: number;
  panKeys?: Key[];
  keyStart: number;
  keyRate: number;
  /** As a voice's `clock`: the stage's times are counted in the time it gives (S9.6). */
  clock?: Clock;
  /** Where the compound starts and ends: its fades are measured from these. */
  start: number;
  end: number;
  fadeIn: number;
  fadeOut: number;
  fadeInCurve: FadeCurve;
  fadeOutCurve: FadeCurve;
  /** Loudness normalisation of the compound (S8.1), dB; absent for 0. */
  trim?: number;
}

/** A remapped stretch passing more source than this many times its length is silent (S9.6). */
export const FASTEST = 16;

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
  /** Noise reduction's learned profile (S8.3). */
  profile?: readonly number[];
}

export interface AudioVoice {
  clip: string;
  /**
   * Inside compounds (S7.2): the compound ids from this sequence down to the clip, `C1/C2/clip`,
   * telling apart one nested clip playing in two compounds; absent, `clip`.
   */
  id?: string;
  /** Index into `AudioGraph.tracks`. */
  track: number;
  media: string;
  /** Which of the file's audio streams. */
  stream: number;
  /** Source time at `start`; the voice plays timeline [start, end), at speed 1 without `timing`. */
  in: number;
  start: number;
  end: number;
  /**
   * The voice plays its media backwards (S9.5): `in`, `out` and every source time of this voice are
   * reversed source time, `reverse - real source time` (reverse.ts).
   */
  reverse?: number;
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
  /**
   * Inside a compound (S7.2): the clip's keys are at clip time `(t - keyStart) × keyRate` and its
   * fades measured from `fadeStart` and `fadeEnd` (the clip's own edges, which the compound's trim
   * may cut off); absent, `start`, 1 and `start`/`end`.
   */
  keyStart?: number;
  keyRate?: number;
  fadeStart?: number;
  fadeEnd?: number;
  /**
   * Inside a remapped compound (S9.6): the time `keyStart`, `fadeStart`, `fadeEnd` and the fades
   * are counted in, at a timeline time.
   */
  clock?: Clock;
  /** The compounds it plays inside, innermost first. */
  outer?: AudioStage[];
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
  const { tracks, voices } = sequenceVoices(project, sequence, options, new Set([sequence.id]));
  voices.sort((a, b) => a.start - b.start || a.track - b.track);
  const master = (options.loudness ?? "all") === "all" ? (sequence.loudness?.gain ?? 0) : 0;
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

/** A sequence's tracks that sound and its voices, in its own time (unsorted). */
function sequenceVoices(
  project: Project,
  stored: Sequence,
  options: EvaluateAudioOptions,
  seen: ReadonlySet<string>,
): { tracks: AudioTrackInfo[]; voices: AudioVoice[] } {
  // Expressions and links (S7.6) become data on the key lists, which the mix reads as any keys.
  const sequence = drivenSequence(stored);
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
      if (clip.sequence !== undefined && clip.media === undefined) {
        voices.push(...compoundVoices(project, clip, index, options, seen, normalise));
        continue;
      }
      if (!clip.enabled || clip.media === undefined || clip.speed === 0) continue;
      const media = project.media.find((m) => m.id === clip.media);
      if (!media?.audio || !available(media.id)) continue;
      const sound = find<AudioComponent>(clip, "audio");
      if (sound?.enabled === false) continue;
      const fade = find<FadeComponent>(clip, "audioFade");
      const gainKeys = sound?.keys?.["gain"];
      const panKeys = sound?.keys?.["pan"];
      const timing = clipTiming(clip);
      const remap = remapOf(clip);
      const timed = timing.curve !== undefined || timing.span !== clip.duration;
      const reverse = reversedFrom(project, clip);
      const speed = find<{ keepPitch?: boolean }>(clip, "speed");
      const trim =
        normalise === "none" ? 0 : (find<{ gain?: number }>(clip, "loudness")?.gain ?? 0);
      const voice: AudioVoice = {
        clip: clip.id,
        track: index,
        media: media.id,
        stream: Math.min(sound?.stream ?? 0, media.audio.streams - 1),
        in: clip.in,
        start: clip.start,
        end: clipEnd(clip),
        ...(reverse !== undefined ? { reverse } : {}),
        ...(timed && !remap ? { timing, keepPitch: speed?.keepPitch ?? true } : {}),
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
      };
      if (remap)
        voices.push(...remapVoices(voice, clip, remap, media.duration, speed?.keepPitch ?? true));
      else voices.push(voice);
    }
  }
  crossfadeTransitions(sequence, voices);
  return { tracks, voices };
}

/**
 * The timing and source start of a voice `duration` long whose source offset runs through `source`
 * (forwards, from its own time 0), or null when it runs too fast to be heard. A stretch at one
 * speed is told apart, so it sounds as a clip at that speed does.
 */
function soundTiming(source: Clock, duration: number): { in: number; timing?: ClipTiming } | null {
  // Less than a sample at 48 kHz: nothing to hear.
  if (duration < 14_700) return null;
  const first = clockAt(source, 0);
  const map = thenLine(source, 1, -first);
  const span = Math.max(1, clockAt(map, duration - 1) + 1);
  let steady = true;
  let before = 0;
  for (let k = 1; k <= 32; k++) {
    const t = Math.round(((duration - 1) * k) / 32);
    const at = clockAt(map, t);
    if (at - before > (FASTEST * duration) / 32 + REVERSE_SLACK) return null;
    if (Math.abs(at - (span * t) / duration) > 4) steady = false;
    before = at;
  }
  if (steady && Math.abs(span - duration) <= 4) return { in: first };
  return { in: first, timing: steady ? { duration, span } : { duration, span, map } };
}

/** A remapped clip's voices (S9.6): its own, once for every stretch that can be heard. */
function remapVoices(
  voice: AudioVoice,
  clip: Clip,
  remap: RemapComponent,
  length: number,
  keepPitch: boolean,
): AudioVoice[] {
  const keys = remapKeys(remap);
  const out: AudioVoice[] = [];
  for (const { from, to, direction } of remapPieces(keys, clip.duration, length, FASTEST)) {
    if (direction === 0) continue;
    const own = thenStep({ from: 0, at: from, rate: 1 }, remapStep(remap, length));
    const sound = soundTiming(direction > 0 ? own : thenLine(own, -1, length), to - from);
    if (!sound) continue;
    out.push({
      ...voice,
      in: sound.in,
      start: clip.start + from,
      end: clip.start + to,
      ...(direction < 0 ? { reverse: length } : {}),
      ...(sound.timing ? { timing: sound.timing, keepPitch } : {}),
      // Its keys and fades stay the clip's.
      ...(from > 0 ? { keyStart: clip.start, fadeStart: clip.start } : {}),
      ...(to < clip.duration ? { fadeEnd: clipEnd(clip) } : {}),
    });
  }
  return out;
}

/**
 * A compound clip's voices (S7.2): its nested sequence's, mapped onto this timeline through the
 * compound's constant speed (nested time `in + speed × (t − start)`), trimmed to the compound,
 * on its track, with the compound's own volume, balance and fades as an outer stage.
 */
function compoundVoices(
  project: Project,
  clip: Clip,
  track: number,
  options: EvaluateAudioOptions,
  seen: ReadonlySet<string>,
  normalise: "all" | "clips" | "none",
): AudioVoice[] {
  const inner = project.sequences.find((s) => s.id === clip.sequence);
  if (!inner || seen.has(inner.id) || seen.size > MAX_NESTING) return [];
  if (!clip.enabled || clip.speed === 0) return [];
  const sound = find<AudioComponent>(clip, "audio");
  if (sound?.enabled === false) return [];
  const fade = find<FadeComponent>(clip, "audioFade");
  const trim = normalise === "none" ? 0 : (find<{ gain?: number }>(clip, "loudness")?.gain ?? 0);
  const gainKeys = sound?.keys?.["gain"];
  const panKeys = sound?.keys?.["pan"];
  const own: AudioStage = {
    gain: sound?.gain ?? 0,
    ...(gainKeys?.length ? { gainKeys } : {}),
    pan: sound?.pan ?? 0,
    ...(panKeys?.length ? { panKeys } : {}),
    keyStart: clip.start,
    keyRate: 1,
    start: clip.start,
    end: clipEnd(clip),
    fadeIn: Math.min(fade?.in ?? 0, clip.duration),
    fadeOut: Math.min(fade?.out ?? 0, clip.duration),
    fadeInCurve: fade?.inCurve ?? "linear",
    fadeOutCurve: fade?.outCurve ?? "linear",
    ...(trim !== 0 ? { trim } : {}),
  };
  const nested = sequenceVoices(
    project,
    inner,
    { ...options, everyTrack: false },
    new Set([...seen, inner.id]),
  );
  const out: AudioVoice[] = [];
  const remap = remapOf(clip);
  const length = (media: string) => project.media.find((m) => m.id === media)?.duration ?? 0;
  for (const voice of nested.voices) {
    const all = remap
      ? mapRemapped(voice, clip, remap, length(voice.media))
      : [mapVoice(voice, clip)];
    for (const mapped of all)
      if (mapped)
        out.push({
          ...mapped,
          id: `${clip.id}/${voice.id ?? voice.clip}`,
          track,
          outer: [...(mapped.outer ?? []), own],
        });
  }
  return out;
}

/** A nested voice on the timeline of a remapped compound `clip` (S9.6), once for each stretch. */
function mapRemapped(
  voice: AudioVoice,
  clip: Clip,
  remap: RemapComponent,
  length: number,
): AudioVoice[] {
  const out: AudioVoice[] = [];
  /** The nested sequence's time at a timeline time of the compound. */
  const clock = thenStep({ from: clip.start, at: 0, rate: 1 }, remapStep(remap));
  const timing = voice.timing ?? {
    duration: voice.end - voice.start,
    span: voice.end - voice.start,
  };
  const through = (own: Clock | undefined) => (own ? thenClock(clock, own) : clock);
  for (const piece of remapPieces(remapKeys(remap), clip.duration, Infinity, FASTEST)) {
    if (piece.direction === 0) continue;
    const turned = piece.direction < 0;
    const [lo, hi] = [clip.start + piece.from, clip.start + piece.to];
    const a = whenClock(clock, lo, hi, turned ? voice.end : voice.start, piece.direction);
    const b = whenClock(clock, lo, hi, turned ? voice.start : voice.end, piece.direction);
    if (a >= b) continue;
    // From the voice's own time 0 at `a`: nested time, its offset in the voice, the source.
    const nested = thenLine({ ...clock, from: clock.from - a }, 1, -voice.start);
    const own = thenStep(nested, { timing, at: voice.in, rate: 1 });
    const sound = soundTiming(turned ? thenLine(own, -1, length) : own, b - a);
    if (!sound) continue;
    const rest: AudioVoice = { ...voice };
    delete rest.timing;
    delete rest.keepPitch;
    if (turned) {
      if (voice.reverse === undefined) rest.reverse = length;
      else delete rest.reverse;
    }
    out.push({
      ...rest,
      in: sound.in,
      start: a,
      end: b,
      ...(sound.timing ? { timing: sound.timing, keepPitch: voice.keepPitch ?? true } : {}),
      keyStart: voice.keyStart ?? voice.start,
      fadeStart: voice.fadeStart ?? voice.start,
      fadeEnd: voice.fadeEnd ?? voice.end,
      clock: through(voice.clock),
      ...(voice.outer
        ? { outer: voice.outer.map((stage) => ({ ...stage, clock: through(stage.clock) })) }
        : {}),
    });
  }
  return out;
}

/** A nested voice on the timeline of the compound `clip` plays on, or null when cut away. */
function mapVoice(voice: AudioVoice, clip: Clip): AudioVoice | null {
  const s = clip.speed;
  const S = clip.start;
  const I = clip.in;
  const played = (n: number) => S + (n - I) / s;
  const a = Math.max(S, S + Math.round((voice.start - I) / s));
  const b = Math.min(clipEnd(clip), S + Math.round((voice.end - I) / s));
  if (a >= b) return null;
  const timing: ClipTiming = voice.timing ?? {
    duration: voice.end - voice.start,
    span: voice.end - voice.start,
  };
  // Source offsets (from the voice's `in`) at the played window's ends.
  const at = (t: number) => sourceOffset(timing, I + s * (t - S) - voice.start);
  const s0 = at(a);
  const s1 = at(b);
  const first = voice.in + Math.round(s0);
  const span = Math.max(1, Math.round(s1) - Math.round(s0));
  let mapped: ClipTiming | null = null;
  if (timing.curve && timing.span > 0) {
    mapped = {
      duration: b - a,
      span,
      curve: sliceCurve(timing.curve, s0 / timing.span, s1 / timing.span),
    };
  } else if (timing.map) {
    const own = thenStep(
      { from: 0, at: I + s * (a - S) - voice.start, rate: s },
      {
        timing,
        at: 0,
        rate: 1,
      },
    );
    mapped = { duration: b - a, span, map: thenLine(own, 1, -clockAt(own, 0)) };
  } else if (span !== b - a) mapped = { duration: b - a, span };
  const rest: AudioVoice = { ...voice };
  delete rest.timing;
  delete rest.keepPitch;
  delete rest.keyStart;
  delete rest.keyRate;
  delete rest.fadeStart;
  delete rest.fadeEnd;
  delete rest.outer;
  const keyStart = voice.keyStart ?? voice.start;
  const fadeStart = voice.fadeStart ?? voice.start;
  const fadeEnd = voice.fadeEnd ?? voice.end;
  const keyRate = (voice.keyRate ?? 1) * s;
  /** Times counted in a clock of their own (S9.6) stay; the clock takes this timeline's time. */
  const clocked = (clock: Clock) => thenClock({ from: S, at: I, rate: s }, clock);
  const stage = (st: AudioStage): AudioStage =>
    st.clock
      ? { ...st, clock: clocked(st.clock) }
      : {
          ...st,
          keyStart: played(st.keyStart),
          keyRate: st.keyRate * s,
          start: played(st.start),
          end: played(st.end),
          fadeIn: st.fadeIn / s,
          fadeOut: st.fadeOut / s,
        };
  if (voice.clock)
    return {
      ...rest,
      in: first,
      start: a,
      end: b,
      ...(mapped ? { timing: mapped, keepPitch: voice.keepPitch ?? true } : {}),
      keyStart,
      fadeStart,
      fadeEnd,
      ...(voice.keyRate !== undefined ? { keyRate: voice.keyRate } : {}),
      clock: clocked(voice.clock),
      ...(voice.outer ? { outer: voice.outer.map(stage) } : {}),
    };
  return {
    ...rest,
    in: first,
    start: a,
    end: b,
    ...(mapped ? { timing: mapped, keepPitch: voice.keepPitch ?? true } : {}),
    fadeIn: voice.fadeIn / s,
    fadeOut: voice.fadeOut / s,
    ...(played(keyStart) !== a ? { keyStart: played(keyStart) } : {}),
    ...(keyRate !== 1 ? { keyRate } : {}),
    ...(played(fadeStart) !== a ? { fadeStart: played(fadeStart) } : {}),
    ...(played(fadeEnd) !== b ? { fadeEnd: played(fadeEnd) } : {}),
    ...(voice.outer ? { outer: voice.outer.map(stage) } : {}),
  };
}

const values = (node: Record<string, unknown>) => {
  const out: Record<string, number | boolean> = {};
  for (const [key, value] of Object.entries(node))
    if (key !== "type" && key !== "id" && key !== "enabled" && key !== "keys" && key !== "exprs")
      if (typeof value === "number" || typeof value === "boolean") out[key] = value;
  return out;
};

/** A track's or the master's node as the mix reads it. */
function chainUse(node: AudioEffect): AudioEffectUse {
  return {
    type: node.type,
    id: node.id,
    enabled: node.enabled,
    values: values(node),
    ...(node.type === "audioNoise" && node.profile ? { profile: node.profile } : {}),
  };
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
      ...(c["profile"] ? { profile: c["profile"] as number[] } : {}),
    });
  }
  return effects.length ? { effects } : {};
}

/** The nodes of a chain that read ahead, each by its type's lookahead (decisions 0047, 0053). */
const ahead = (chain: readonly AudioEffectUse[] | undefined) =>
  LOOKAHEAD_EFFECTS.map((type) => chain?.filter((n) => n.type === type).length ?? 0);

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
      // A remapped clip (S9.6) is several voices, all with the clip's fades.
      const mine = voices.filter((v) => v.clip === window.from);
      const theirs = voices.filter((v) => v.clip === window.to);
      const d = window.at - window.start;
      for (const a of mine) {
        a.fadeOut = d;
        a.fadeOutCurve = "equalPower";
      }
      const clip = track.clips.find((c) => c.id === window.to);
      for (const b of theirs) {
        if (clip && !remapOf(clip) && !b.timing && clip.speed === 1 && b.in >= d) {
          b.start -= d;
          b.in -= d;
        }
        b.fadeIn = d;
        b.fadeInCurve = "equalPower";
      }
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
      v.reverse ?? null,
      v.timing ?? null,
      v.keepPitch ?? null,
      ahead(v.effects),
    ]),
    // Limiters and noise reductions set how far the mix reads ahead (decision 0047): adding or removing one restarts.
    graph.tracks.map((t) => ahead(t.effects)),
    ahead(graph.masterEffects),
  ]);
}

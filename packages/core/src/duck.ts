// Ducking (S8.3, decision 0053): turning music down while somebody speaks, as ordinary volume
// keyframes. When somebody speaks comes from outside (packages/audio speech.ts finds it in the
// voices' files; `speechOnTimeline` puts it on the timeline); `audio.duck` writes the keys.
//
// - The volume from before is kept beside the keys (`unducked` on the `audio` component, its own
//   keys under `keys.unducked`), and every trim, split and speed change treats it like any other
//   keyed property. So ducking again starts from that volume, never from its own result, and
//   `audio.unduck` brings it back exactly.
// - The keys are the sum, in dB, of that volume and the ducking. Inside an eased span the sum is
//   again an eased span (the curves share their time, so their progresses add), so the person's
//   own volume moves keep their shape under the ducking.

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { componentDefaults } from "./components";
import { evaluateAudio, type AudioVoice } from "./evaluate-audio";
import { cycles, insertKey, spanCurve, type Curve, type Key } from "./keyframes";
import { Flicks, Id, type Clip, type Project } from "./schema";
import { FLICKS_PER_SECOND } from "./time";
import { clipOffset } from "./timemap";

/** A stretch of time, in flicks. */
export interface Span {
  from: number;
  to: number;
}

export interface DuckShape {
  /** dB the music is turned down while somebody speaks. */
  amount: number;
  /** How long the music takes to go down; it is down when the speech starts. */
  fadeDown: number;
  /** How long it takes to come back once the speech has ended. */
  fadeUp: number;
  /** A pause shorter than this keeps the music down. */
  hold: number;
}

const QUIETEST = -60;
const LOUDEST = 24;
/** A fade is never shorter than 5 ms: a jump in volume clicks. */
const SHORTEST = FLICKS_PER_SECOND / 200;

/** A ducking's corners in clip time: `by` dB (0 or less) at `t`, straight lines between. */
interface Corner {
  t: number;
  by: number;
}

/**
 * The corners of the ducking over a clip `duration` long, for speech in clip time (which may lie
 * partly or wholly outside the clip). Empty when the speech never reaches it.
 */
export function duckCorners(speech: readonly Span[], shape: DuckShape, duration: number): Corner[] {
  const down = Math.max(SHORTEST, Math.round(shape.fadeDown));
  const up = Math.max(SHORTEST, Math.round(shape.fadeUp));
  // A pause with no room to come up and go down again stays down.
  const pause = Math.max(shape.hold, down + up);
  const spans: Span[] = [];
  for (const { from, to } of [...speech].sort((a, b) => a.from - b.from)) {
    const last = spans[spans.length - 1];
    if (last && from - last.to <= pause) last.to = Math.max(last.to, to);
    else spans.push({ from, to });
  }
  const all: Corner[] = [];
  for (const { from, to } of spans) {
    if (to + up <= 0 || from - down >= duration) continue;
    all.push({ t: from - down, by: 0 }, { t: from, by: -shape.amount });
    all.push({ t: to, by: -shape.amount }, { t: to + up, by: 0 });
  }
  if (all.length === 0) return [];
  // What lies outside the clip is cut off, with a corner on its edge.
  const out = all.filter((c) => c.t >= 0 && c.t <= duration);
  if (out[0]?.t !== 0) out.unshift({ t: 0, by: duckAt(all, 0) });
  if (out[out.length - 1]?.t !== duration) out.push({ t: duration, by: duckAt(all, duration) });
  // An edge corner that only repeats its neighbour's level says nothing.
  if (out.length > 1 && out[0]?.by === 0 && out[1]?.by === 0) out.shift();
  if (out.length > 1 && out.at(-1)?.by === 0 && out.at(-2)?.by === 0) out.pop();
  return out.some((c) => c.by !== 0) ? out : [];
}

/** The ducking at clip time `t`, dB. */
function duckAt(corners: readonly Corner[], t: number): number {
  const next = corners.findIndex((c) => c.t >= t);
  if (next < 0) return corners.at(-1)?.by ?? 0;
  const b = corners[next] as Corner;
  const a = corners[next - 1];
  if (!a || b.t === t) return b.by;
  return a.by + ((b.by - a.by) * (t - a.t)) / (b.t - a.t);
}

const within = (db: number) => Math.min(LOUDEST, Math.max(QUIETEST, db));
const num = (key: Key) => key.v as number;

/**
 * A volume (a level, or its keys) with a ducking added to it, as keys. The person's keys stay
 * where they are; the corners are put in between without changing the volume's motion.
 */
export function duckedKeys(volume: number | readonly Key[], corners: readonly Corner[]): Key[] {
  if (typeof volume === "number" || volume.length === 0) {
    const level = typeof volume === "number" ? volume : 0;
    return corners.map((c) => ({ t: c.t, v: within(level + c.by), ease: "linear" }));
  }
  let base: Key[] = volume.map((k) => ({ ...k }));
  for (const c of corners) base = insertKey(base, c.t);
  const out: Key[] = base.map((k) => ({
    t: k.t,
    v: within(num(k) + duckAt(corners, k.t)),
    ease: k.ease,
  }));
  const added: Key[] = [];
  for (let i = 0; i + 1 < base.length; i++) {
    const a = base[i] as Key;
    const b = base[i + 1] as Key;
    const left = out[i] as Key;
    const right = out[i + 1] as Key;
    const duck = duckAt(corners, b.t) - duckAt(corners, a.t);
    if (a.ease === "linear") continue;
    if (a.ease === "hold") {
      if (duck === 0) continue;
      // The held level moves with the ducking, then jumps to the next key's as it did.
      left.ease = "linear";
      if (b.t - a.t > 1)
        added.push({ t: b.t - 1, v: within(num(a) + duckAt(corners, b.t - 1)), ease: "hold" });
      continue;
    }
    const curve = spanCurve(base, i);
    const summed = addLine(curve, num(b) - num(a), duck);
    if (!summed) {
      left.ease = "linear";
      continue;
    }
    const T = b.t - a.t;
    left.ease = "bezier";
    left.out = [Math.round(summed.x1 * T), summed.y1];
    right.in = [Math.round((summed.x2 - 1) * T), summed.y2 - 1];
  }
  for (const key of out) if (key.ease === "auto") key.ease = "bezier";
  return [...out, ...added].sort((x, y) => x.t - y.t);
}

/**
 * The curve of `change` eased by `curve` plus a straight `line` over the same time: at one curve
 * parameter both have the same time, so the sum's progress is the weighted mean of theirs. Null
 * when the two ends come out level, where a curve in progress cannot say what is between them.
 */
function addLine(curve: Curve, change: number, line: number): Curve | null {
  const total = change + line;
  if (Math.abs(total) < 1e-6) return null;
  const y = (eased: number, time: number) => (change * eased + line * time) / total;
  return { x1: curve.x1, y1: y(curve.y1, curve.x1), x2: curve.x2, y2: y(curve.y2, curve.x2) };
}

// --- speech on the timeline ---

/**
 * Where the speech found in a voice's file is heard on the timeline. `speech` is in the file's own
 * time; trims, speed, speed curves, reversed clips and compounds are all in the voice already.
 */
export function speechOnTimeline(
  voice: Pick<AudioVoice, "in" | "start" | "end" | "timing" | "reverse">,
  speech: readonly Span[],
): Span[] {
  const duration = voice.end - voice.start;
  const timing = voice.timing ?? { duration, span: duration };
  const out: Span[] = [];
  for (const { from, to } of speech) {
    const [a, b] =
      voice.reverse === undefined ? [from, to] : [voice.reverse - to, voice.reverse - from];
    const s0 = Math.max(0, a - voice.in);
    const s1 = Math.min(timing.span, b - voice.in);
    if (s1 <= s0) continue;
    const t0 = voice.start + Math.round(clipOffset(timing, s0));
    const t1 = voice.start + Math.round(clipOffset(timing, s1));
    if (t1 > t0) out.push({ from: t0, to: t1 });
  }
  return out.sort((x, y) => x.from - y.from);
}

// --- the commands ---

type DProject = Draft<Project>;
type DClip = Draft<Clip>;
type AudioComponent = Record<string, unknown> & {
  gain: number;
  unducked?: number;
  keys?: Record<string, Key[]>;
  exprs?: Record<string, unknown>;
};

const audioOf = (clip: DClip | Clip) =>
  (clip.components as Record<string, unknown>[]).find((c) => c["type"] === "audio") as
    AudioComponent | undefined;

/** Whether a clip's volume holds a ducking. */
export const isDucked = (clip: Clip): boolean => audioOf(clip)?.unducked !== undefined;

/** Why a clip cannot be ducked, in plain words; null when it can. */
export function duckProblem(clip: Clip, locked = false): string | null {
  if (locked) return "The track is locked";
  const audio = audioOf(clip);
  if ((clip.media === undefined && clip.sequence === undefined) || clip.speed === 0)
    return "Only clips with sound can be ducked";
  if (audio?.enabled === false) return "The clip's sound is turned off";
  if (audio?.exprs?.["gain"] !== undefined) return "The volume follows an expression";
  const keys = audio?.unducked !== undefined ? audio.keys?.["unducked"] : audio?.keys?.["gain"];
  if (keys && cycles(keys)) return "The volume's keyframes repeat or continue";
  return null;
}

function locate(project: DProject, id: string) {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip) return { track, clip };
    }
  throw new CommandError("not-found", `No clip ${id}`, "clips");
}

const ClipIds = z
  .array(Id)
  .min(1)
  .refine((ids) => new Set(ids).size === ids.length, "lists a clip twice");

/** Gives a clip back the volume it had before it was ducked. */
function restore(audio: AudioComponent): void {
  if (audio.unducked === undefined) return;
  audio.gain = audio.unducked;
  delete audio.unducked;
  const keys = audio.keys;
  if (!keys) return;
  delete keys["gain"];
  if (keys["unducked"]) {
    keys["gain"] = keys["unducked"];
    delete keys["unducked"];
  }
  if (Object.keys(keys).length === 0) delete audio.keys;
}

/**
 * Turns clips down while somebody speaks: `speech` (timeline time) as volume keyframes, one undo
 * step for all the clips. A clip already ducked starts again from its volume before that, so its
 * ducking is replaced, with any change made to the keys since. A clip no speech reaches is left
 * with the volume it had without ducking.
 */
export const Duck = defineCommand({
  type: "audio.duck",
  payload: z.strictObject({
    clips: ClipIds,
    speech: z.array(z.strictObject({ from: Flicks, to: Flicks }).refine((s) => s.to > s.from)),
    amount: z.number().min(1).max(40),
    fadeDown: Flicks,
    fadeUp: Flicks,
    hold: Flicks,
  }),
  label: ({ clips }) => (clips.length === 1 ? "Duck the clip" : `Duck ${clips.length} clips`),
  apply: (project, { clips, speech, ...shape }) => {
    let ducked = 0;
    for (const id of clips) {
      const { track, clip } = locate(project, id);
      const problem = duckProblem(clip as Clip, track.locked);
      if (problem) throw new CommandError("rejected", problem, "clips");
      const corners = duckCorners(
        speech.map((s) => ({ from: s.from - clip.start, to: s.to - clip.start })),
        shape,
        clip.duration,
      );
      let audio = audioOf(clip);
      if (audio) restore(audio);
      if (corners.length === 0) continue;
      ducked++;
      if (!audio) {
        audio = componentDefaults("audio") as AudioComponent;
        (clip.components as Record<string, unknown>[]).push(audio);
        audio = audioOf(clip) as AudioComponent;
      }
      const own = audio.keys?.["gain"];
      const keys = duckedKeys(
        own ? (JSON.parse(JSON.stringify(own)) as Key[]) : audio.gain,
        corners,
      );
      audio.unducked = audio.gain;
      audio.keys = { ...audio.keys, gain: keys, ...(own ? { unducked: own } : {}) };
    }
    if (ducked === 0)
      throw new CommandError("rejected", "Nobody speaks while these clips play", "speech");
  },
});

/** Takes the ducking off clips: their volume is what it was before, keyframes and all. */
export const Unduck = defineCommand({
  type: "audio.unduck",
  payload: z.strictObject({ clips: ClipIds }),
  label: () => "Remove ducking",
  apply: (project, { clips }) => {
    let restored = 0;
    for (const id of clips) {
      const { track, clip } = locate(project, id);
      if (track.locked) throw new CommandError("rejected", "The track is locked", "clips");
      const audio = audioOf(clip);
      if (audio?.unducked === undefined) continue;
      restore(audio);
      restored++;
    }
    if (restored === 0) throw new CommandError("rejected", "These clips are not ducked", "clips");
  },
});

/** Whose speech turns the music down: every other track, one track, or chosen clips. */
export type DuckVoice = { others: true } | { track: string } | { clips: readonly string[] };

/**
 * The sounds to look for speech in when ducking `music` (clips of the sequence): those of `voice`
 * that play while the music does. Muted tracks and silenced clips are left out, since nobody hears
 * them; solo is not, since it is for listening. A chosen compound stands for everything in it.
 */
export function duckingVoices(
  project: Project,
  sequenceId: string,
  music: readonly string[],
  voice: DuckVoice,
  options: { available?: (media: string) => boolean } = {},
): AudioVoice[] {
  const sequence = project.sequences.find((s) => s.id === sequenceId);
  if (!sequence) return [];
  const ducked = new Set(music);
  const clips = sequence.tracks.flatMap((t) => t.clips).filter((c) => ducked.has(c.id));
  const withMusic = new Set(
    sequence.tracks.filter((t) => t.clips.some((c) => ducked.has(c.id))).map((t) => t.id),
  );
  const muted = new Set(sequence.tracks.filter((t) => t.muted).map((t) => t.id));
  const graph = evaluateAudio(project, sequenceId, { ...options, everyTrack: true });
  return graph.voices.filter((v) => {
    const track = graph.tracks[v.track]?.id ?? "";
    // A voice inside a compound is named by its path, the compound first.
    const clip = (v.id ?? v.clip).split("/")[0] as string;
    if (muted.has(track) || ducked.has(clip)) return false;
    if ("others" in voice && withMusic.has(track)) return false;
    if ("track" in voice && voice.track !== track) return false;
    if ("clips" in voice && !voice.clips.includes(clip)) return false;
    return clips.some((c) => v.start < c.start + c.duration && v.end > c.start);
  });
}

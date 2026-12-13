// Timeline editing commands: tracks, and adding, moving, trimming, splitting and deleting clips.
// The rules in timeline.ts hold after every one of them:
// - Times are snapped to the sequence's frame grid (nearest frame).
// - Trims stop at the source's ends and at neighbouring clips instead of failing.
// - On a magnetic track clips stay contiguous: removing, trimming or inserting ripples the
//   clips after it, and a clip placed on it goes in at the nearest clip boundary.
// - Clips on locked tracks cannot be edited.
//
// Commands that create clips without being told their ids (the right half of a split or an
// overwrite) derive them from the original clip's id and the cut time, so replays match.
//
// Linked clips (a `link` component with the same group: a video clip and its detached sound)
// move, trim, split and delete together unless the payload says `linked: false`. A moved clip's
// partners take the same time offset but stay on their tracks; each trims within its own limits.

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { deriveId } from "./ids";
import {
  Flicks,
  Id,
  LABEL_COLORS,
  StickerRef,
  type Clip,
  type Project,
  type Sequence,
  type Track,
} from "./schema";
import {
  behaviourOf,
  cycles,
  isHexColour,
  keyToColour,
  placeBehaviour,
  shiftKeys as shiftKeyList,
  valueAt,
  type Key,
} from "./keyframes";
import { axisOf } from "./pairs";
import {
  clipEnd,
  clipTiming,
  hasPicture,
  imageOf,
  isGenerator,
  isSourceless,
  isStill,
  isShape,
  isText,
  sourceAt,
  sourceDuration,
  sourceSpan,
  speedCurveOf,
} from "./timeline";
import { flicksPerFrame } from "./time";
import { isCaptionTrack } from "./captions";
import { nestingProblem } from "./schema";
import {
  MAX_SPEED,
  MIN_SPEED,
  clipOffset,
  curveLength,
  curveProblem,
  sliceCurve,
  sourceOffset,
  speedAtTime,
  type ClipTiming,
  type CurvePoint,
} from "./timemap";
import { drivenClip, shiftExpressions } from "./links";
import { splitReferences } from "./references";
import { isRemapped, remapAt, remapOf } from "./remap";

type DProject = Draft<Project>;
type DSequence = Draft<Sequence>;
type DTrack = Draft<Track>;
type DClip = Draft<Clip>;

const IdList = z
  .array(Id)
  .min(1)
  .refine((ids) => new Set(ids).size === ids.length, "lists an id twice");
const Mode = z.enum(["overwrite", "insert"]);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// --- finding things ---

function locateTrack(project: DProject, id: string) {
  for (const sequence of project.sequences) {
    const track = sequence.tracks.find((t) => t.id === id);
    if (track) return { sequence, track };
  }
  throw new CommandError("not-found", `No track ${id}`, "tracks");
}

function locateClip(project: DProject, id: string) {
  for (const sequence of project.sequences) {
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip) return { sequence, track, clip };
    }
  }
  throw new CommandError("not-found", `No clip ${id}`, "clips");
}

const linkGroup = (clip: Clip | DClip): string | undefined =>
  (clip.components as Record<string, unknown>[]).find((c) => c["type"] === "link")?.["group"] as
    string | undefined;

/** `ids` and every clip linked to one of them, in the same sequence; the given ones first. */
export function withLinked(project: Project | DProject, ids: readonly string[]): string[] {
  const groups = new Set<string>();
  const sequences = new Set<unknown>();
  for (const sequence of project.sequences)
    for (const track of sequence.tracks)
      for (const clip of track.clips)
        if (ids.includes(clip.id)) {
          const group = linkGroup(clip);
          if (group) groups.add(group);
          sequences.add(sequence);
        }
  const out = [...ids];
  if (groups.size === 0) return out;
  for (const sequence of project.sequences) {
    if (!sequences.has(sequence)) continue;
    for (const track of sequence.tracks)
      for (const clip of track.clips) {
        const group = linkGroup(clip);
        if (group && groups.has(group) && !out.includes(clip.id)) out.push(clip.id);
      }
  }
  return out;
}

/** Whether a command edits linked partners too (the default). */
const Linked = z.boolean().default(true);

/** All clips of a list, which must share one sequence. */
function locateClips(project: DProject, ids: readonly string[]) {
  const found = ids.map((id) => locateClip(project, id));
  const sequence = found[0]?.sequence;
  if (found.some((f) => f.sequence !== sequence))
    throw new CommandError("rejected", "The clips are in different sequences", "clips");
  for (const { track } of found) unlocked(track);
  return found;
}

function unlocked(track: DTrack): void {
  if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "tracks");
}

function idTaken(project: DProject, id: string): boolean {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) if (track.clips.some((c) => c.id === id)) return true;
  return false;
}

/** A deterministic id for a clip a command creates; never one already in use. */
function freshId(project: DProject, seed: string): string {
  let id = deriveId(seed);
  for (let n = 1; idTaken(project, id); n++) id = deriveId(`${seed}#${n}`);
  return id;
}

// --- frame grid ---

const frameOf = (sequence: DSequence) => flicksPerFrame(sequence.fps);
const snap = (t: number, frame: number, mode: "round" | "floor" | "ceil" = "round") =>
  Math[mode](t / frame) * frame;

// --- clip surgery (all on drafts; every helper keeps the track sorted) ---

const clone = (clip: Clip | DClip): Clip => JSON.parse(JSON.stringify(clip)) as Clip;

type Keyframes = Record<string, Key[]>;

/**
 * Moves a clip's keyframes `by` flicks earlier (its start moved later over its source). A key is
 * added at the new start first, so the visible motion is unchanged (keyframes.ts `shiftKeys`).
 */
function shiftKeys(clip: Clip | DClip, by: number): void {
  for (const component of clip.components as Record<string, unknown>[]) {
    const keys = component["keys"] as Keyframes | undefined;
    if (!keys) continue;
    if (component["type"] === "remap") {
      // The map is never cut (decision 0056): its keys stay where they are on the timeline.
      for (const list of Object.values(keys)) for (const key of list) key.t -= by;
      continue;
    }
    for (const name of Object.keys(keys))
      keys[name] = shiftKeyList(JSON.parse(JSON.stringify(keys[name] ?? [])) as Key[], by);
  }
}

/** Sets or removes a clip's speed curve (on its `speed` component, made when needed). */
export function setCurve(clip: Clip | DClip, curve: CurvePoint[] | undefined): void {
  const components = clip.components as Record<string, unknown>[];
  let speed = components.find((c) => c["type"] === "speed");
  if (!speed) {
    if (!curve) return;
    speed = { type: "speed", keepPitch: true };
    components.push(speed);
  }
  if (curve) speed["curve"] = curve;
  else delete speed["curve"];
}

/**
 * Makes a curved clip cover source offsets [from, to] of what it covered (either may lie beyond
 * its ends, where the curve's end speeds hold) in `duration`: its `in` moves by `from`, its curve
 * is cut to that part (the motion along it is unchanged) and its speed is the new average.
 * Constant-speed clips are left as they are.
 */
export function recut(
  clip: DClip,
  from: number,
  to: number,
  duration: number,
  span = sourceSpan(clip),
): void {
  const curve = speedCurveOf(clip);
  if (!curve || span === 0) return;
  setCurve(clip, sliceCurve(curve, from / span, to / span));
  clip.in += from;
  clip.speed = (to - from) / duration;
}

/** Cuts `clip` at `t` (strictly inside it); the right half is a new clip after it. */
export function splitAt(project: DProject, track: DTrack, clip: DClip, t: number): DClip {
  const offset = t - clip.start;
  const span = sourceSpan(clip);
  const at = sourceAt(clip, offset);
  const right = clone(clip);
  right.id = freshId(project, `${clip.id}@${t}`);
  right.start = t;
  right.duration = clipEnd(clip) - t;
  if (!isRemapped(clip)) right.in = clip.in + at;
  if (speedCurveOf(clip)) {
    right.in = clip.in;
    recut(right as DClip, at, span, right.duration, span);
    recut(clip, 0, at, offset);
  }
  shiftKeys(right, offset);
  shiftExpressions(right, offset, clip.id);
  // The right half is linked to its partners' right halves (split at the same time), not to the
  // left halves: its group is derived from the old one and the cut time.
  const link = (right.components as Record<string, unknown>[]).find((c) => c["type"] === "link");
  if (link) link["group"] = deriveId(`${String(link["group"])}@${t}`);
  clip.duration = offset;
  // A transition belongs to the clip's end (S3.3), which is now the right half's.
  const left = clip.components as Record<string, unknown>[];
  const transition = left.findIndex((c) => c["type"] === "transitionOut");
  if (transition >= 0) left.splice(transition, 1);
  // A text's in animation stays at the start (the left half), its out animation at the end.
  const animated = (list: Record<string, unknown>[]) =>
    list.find((c) => c["type"] === "textAnimation");
  delete animated(left)?.["out"];
  delete animated(right.components as Record<string, unknown>[])?.["in"];
  track.clips.splice(track.clips.indexOf(clip) + 1, 0, right);
  // Clips that name this one as parent or matte source read the half that covers their time, so
  // no frame changes; straddling ones are cut here too (decision 0042).
  const sequence = project.sequences.find((s) => s.tracks.includes(track));
  if (sequence)
    splitReferences(
      sequence,
      clip,
      right as DClip,
      t,
      (on, referrer, at) => splitAt(project, on, referrer, at),
      frameOf(sequence),
    );
  return right as DClip;
}

/** Moves a clip's start edge to `start`, keeping its end: the source in-point moves with it. */
export function trimStartTo(clip: DClip, start: number): void {
  const offset = start - clip.start;
  if (isRemapped(clip)) {
    clip.duration -= offset;
    clip.start = start;
    shiftKeys(clip, offset);
    shiftExpressions(clip, offset);
    return;
  }
  // Never before the source's start (rounding).
  const from = Math.max(-clip.in, sourceAt(clip, offset));
  if (speedCurveOf(clip)) recut(clip, from, sourceSpan(clip), clip.duration - offset);
  else clip.in += from;
  clip.duration -= offset;
  clip.start = start;
  shiftKeys(clip, offset);
  shiftExpressions(clip, offset);
}

/**
 * Before an image's clip is made to start earlier (version 33): when that asks for source time
 * before 0, the clip (its markers too) moves on by whole loops of the picture, or a still by just
 * as much, so it shows what it showed and its picture runs on before its old start.
 */
function openImageHead(project: Project, clip: DClip, start: number): void {
  const image = imageOf(project, clip);
  if (!image) return;
  const missing = -(clip.in + sourceAt(clip, start - clip.start));
  if (missing <= 0) return;
  const loop = image.animation?.loop ?? 1;
  const by = Math.ceil(missing / loop) * loop;
  clip.in += by;
  for (const marker of clip.markers ?? []) marker.t += by;
}

function removeClip(track: DTrack, clip: DClip): void {
  track.clips.splice(track.clips.indexOf(clip), 1);
}

/** Overwrite: empties [from, to) by removing, shortening or cutting the clips there. */
function clearRange(project: DProject, track: DTrack, from: number, to: number): void {
  for (const clip of [...track.clips]) {
    const end = clipEnd(clip);
    if (end <= from || clip.start >= to) continue;
    if (clip.start >= from && end <= to) removeClip(track, clip);
    else if (clip.start < from && end > to) {
      splitAt(project, track, clip, to);
      clip.duration = from - clip.start;
    } else if (clip.start < from) clip.duration = from - clip.start;
    else trimStartTo(clip, to);
  }
}

/** Insert: cuts the clip spanning `at` and pushes everything from `at` on by `length`. */
function openRange(project: DProject, track: DTrack, at: number, length: number): void {
  const spanning = track.clips.find((c) => c.start < at && clipEnd(c) > at);
  if (spanning) splitAt(project, track, spanning, at);
  for (const clip of track.clips) if (clip.start >= at) clip.start += length;
}

const sortClips = (track: DTrack) => track.clips.sort((a, b) => a.start - b.start);

/** Closes every gap on a magnetic track, keeping clip order. */
export function pack(track: DTrack): void {
  if (!track.magnetic) return;
  sortClips(track);
  let t = 0;
  for (const clip of track.clips) {
    clip.start = t;
    t += clip.duration;
  }
}

/** Where a clip placed at time `t` goes on a magnetic track: after every clip whose middle is before t. */
export function magneticIndex(
  track: DTrack,
  t: number,
  skip: ReadonlySet<string> = new Set(),
): number {
  return track.clips.filter((c) => !skip.has(c.id) && c.start + c.duration / 2 < t).length;
}

/**
 * Puts new clips (absolute starts) on a track. Overwrite clears what is under each clip; insert
 * pushes everything from the first clip's start on by the span they cover. On a magnetic track
 * they go in at `index`, in time order, and the track is packed.
 */
function place(
  project: DProject,
  track: DTrack,
  clips: Clip[],
  mode: "overwrite" | "insert",
  index: number,
): void {
  const sorted = [...clips].sort((a, b) => a.start - b.start);
  if (track.magnetic) {
    track.clips.splice(index, 0, ...sorted);
    let t = 0;
    for (const clip of track.clips) {
      clip.start = t;
      t += clip.duration;
    }
    return;
  }
  const first = sorted[0];
  if (!first) return;
  if (mode === "insert") {
    const end = Math.max(...sorted.map(clipEnd));
    openRange(project, track, first.start, end - first.start);
  } else {
    for (const clip of sorted) clearRange(project, track, clip.start, clipEnd(clip));
  }
  track.clips.push(...sorted);
  sortClips(track);
}

/** True when sequence `from` is `target` or contains it through compound clips. */
function reaches(
  project: DProject,
  from: string,
  target: string,
  seen = new Set<string>(),
): boolean {
  if (from === target) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  const sequence = project.sequences.find((s) => s.id === from);
  if (!sequence) return false;
  return sequence.tracks.some((t) =>
    t.clips.some((c) => c.sequence !== undefined && reaches(project, c.sequence, target, seen)),
  );
}

/** True when holding `inner` in `outer` would nest compounds past the limit (S7.2). */
export function deeperThanAllowed(
  project: Pick<Project, "sequences">,
  outer: string,
  inner: string,
): boolean {
  const sequences = project.sequences.map((s) => ({
    id: s.id,
    tracks:
      s.id === outer ? [...s.tracks, { clips: [{ sequence: inner }] }] : (s.tracks as Track[]),
  }));
  return nestingProblem(sequences) !== null;
}

// --- tracks ---

export const AddTrack = defineCommand({
  type: "track.add",
  payload: z.strictObject({
    sequence: Id,
    id: Id,
    kind: z.enum(["video", "audio", "text", "effect"]),
    /** Position in the track list; the end when left out. */
    index: z.int().min(0).optional(),
    name: z.string().default(""),
    magnetic: z.boolean().default(false),
  }),
  label: ({ kind }) => `Add ${kind} track`,
  apply: (project, { sequence: sequenceId, id, kind, index, name, magnetic }) => {
    const sequence = project.sequences.find((s) => s.id === sequenceId);
    if (!sequence) throw new CommandError("not-found", `No sequence ${sequenceId}`, "sequence");
    const at = Math.min(index ?? sequence.tracks.length, sequence.tracks.length);
    sequence.tracks.splice(at, 0, {
      id,
      kind,
      name,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      magnetic,
      clips: [],
    });
  },
});

export const RemoveTracks = defineCommand({
  type: "track.remove",
  payload: z.strictObject({ tracks: IdList }),
  label: ({ tracks }) => `Remove ${plural(tracks.length, "track")}`,
  apply: (project, { tracks }) => {
    for (const id of tracks) {
      const { sequence, track } = locateTrack(project, id);
      unlocked(track);
      sequence.tracks.splice(sequence.tracks.indexOf(track), 1);
    }
  },
});

export const SetTrackFlags = defineCommand({
  type: "track.set",
  payload: z
    .strictObject({
      tracks: IdList,
      name: z.string().optional(),
      locked: z.boolean().optional(),
      hidden: z.boolean().optional(),
      muted: z.boolean().optional(),
      solo: z.boolean().optional(),
      /** Turning this on closes every gap on the track. */
      magnetic: z.boolean().optional(),
    })
    .refine((p) => Object.keys(p).length > 1, "sets nothing"),
  label: ({ tracks }) => `Change ${plural(tracks.length, "track")}`,
  apply: (project, { tracks, ...flags }) => {
    for (const id of tracks) {
      const { track } = locateTrack(project, id);
      const closesGaps = flags.magnetic === true && !track.magnetic;
      if (closesGaps && track.locked && flags.locked !== false)
        throw new CommandError("rejected", `Track ${id} is locked`, "tracks");
      if (flags.name !== undefined) track.name = flags.name;
      if (flags.locked !== undefined) track.locked = flags.locked;
      if (flags.hidden !== undefined) track.hidden = flags.hidden;
      if (flags.muted !== undefined) track.muted = flags.muted;
      if (flags.solo !== undefined) track.solo = flags.solo;
      if (flags.magnetic !== undefined) track.magnetic = flags.magnetic;
      if (closesGaps) pack(track);
    }
  },
});

/**
 * Reorders tracks (owner's request, 2026-12-11). The timeline draws two groups: picture tracks
 * (video, effect, text, captions) with the highest index on top, and audio tracks below them in
 * index order. A move stays inside one group: `to` is the place in that group's own order (its
 * tracks as they come in `sequence.tracks`, bottom up for pictures, top down for sound) that the
 * first moved track takes once the moved ones are taken out. The moved tracks keep their order
 * among themselves, and the other group's tracks keep their places in the array. Nothing else
 * changes: clips, ids, keys, links and every reference stay as they were; only stacking does.
 * Locked tracks move too, since locking protects a track's clips, which a move does not touch.
 */
export const MoveTracks = defineCommand({
  type: "track.move",
  payload: z.strictObject({ sequence: Id, tracks: IdList, to: z.int().min(0) }),
  label: ({ tracks }) => `Move ${plural(tracks.length, "track")}`,
  apply: (project, { sequence: sequenceId, tracks, to }) => {
    const sequence = project.sequences.find((s) => s.id === sequenceId);
    if (!sequence) throw new CommandError("not-found", `No sequence ${sequenceId}`, "sequence");
    const moving = new Set(tracks);
    const found = sequence.tracks.filter((t) => moving.has(t.id));
    const missing = tracks.find((id) => !found.some((t) => t.id === id));
    if (missing)
      throw new CommandError("not-found", `No track ${missing} in that sequence`, "tracks");
    const audio = found[0]?.kind === "audio";
    if (found.some((t) => (t.kind === "audio") !== audio))
      throw new CommandError("rejected", "Picture and sound tracks move apart", "tracks");
    const slots: number[] = [];
    sequence.tracks.forEach((t, i) => {
      if ((t.kind === "audio") === audio) slots.push(i);
    });
    const group = slots.map((i) => sequence.tracks[i] as DTrack);
    const rest = group.filter((t) => !moving.has(t.id));
    if (to > rest.length)
      throw new CommandError("rejected", `There are only ${rest.length + 1} places`, "to");
    const order = [...rest.slice(0, to), ...found, ...rest.slice(to)];
    const reordered = [...sequence.tracks];
    slots.forEach((slot, i) => (reordered[slot] = order[i] as DTrack));
    sequence.tracks.splice(0, sequence.tracks.length, ...reordered);
  },
});

// --- clips ---

const NewClip = z
  .strictObject({
    id: Id,
    media: Id.optional(),
    sequence: Id.optional(),
    /** A sticker (version 12); its pack, unless it is the app's own, must be pinned already. */
    sticker: StickerRef.optional(),
    start: Flicks,
    duration: z.int().positive(),
    in: Flicks.default(0),
    /** 0 is a freeze frame (a pasted one, S2.9). */
    speed: z.number().min(0).default(1),
    enabled: z.boolean().default(true),
    label: z.enum(LABEL_COLORS).optional(),
    components: z.array(z.record(z.string(), z.unknown())).default([]),
  })
  .refine((c) => c.media === undefined || c.sequence === undefined, {
    message: "cannot have both `media` and `sequence`",
  })
  .refine((c) => c.sticker === undefined || (!c.media && !c.sequence), {
    message: "a sticker has no `media` or `sequence`",
  });

export const AddClips = defineCommand({
  type: "clip.add",
  payload: z.strictObject({
    track: Id,
    mode: Mode.default("overwrite"),
    clips: z.array(NewClip).min(1),
  }),
  label: ({ clips }) => `Add ${plural(clips.length, "clip")}`,
  apply: (project, { track: trackId, mode, clips }) => {
    const { sequence, track } = locateTrack(project, trackId);
    unlocked(track);
    const frame = frameOf(sequence);
    const made: Clip[] = clips.map((input, i) => {
      const where = `clips[${i}]`;
      const start = snap(input.start, frame);
      const duration = snap(input.duration, frame);
      if (duration < frame)
        throw new CommandError("rejected", "is shorter than one frame", `${where}.duration`);
      if (input.media !== undefined) {
        const media = project.media.find((m) => m.id === input.media);
        if (!media)
          throw new CommandError("not-found", `No media ${input.media}`, `${where}.media`);
        const fits =
          (track.kind === "video" && hasPicture(media)) || (track.kind === "audio" && media.audio);
        if (!fits)
          throw new CommandError(
            "rejected",
            `cannot go on a ${track.kind} track`,
            `${where}.media`,
          );
      } else if (input.sticker !== undefined) {
        const sticker = input.sticker;
        if (track.kind !== "video")
          throw new CommandError("rejected", "a sticker goes on a video track", `${where}.sticker`);
        if (
          !sticker.pack.startsWith("builtin.") &&
          !project.packs.some((p) => p.id === sticker.pack && p.version === sticker.version)
        )
          throw new CommandError(
            "rejected",
            `${sticker.pack}@${sticker.version} is not in the project's packs (add it with sticker.add)`,
            `${where}.sticker`,
          );
      } else if (isGenerator(input)) {
        // A generator clip (S12.1): its picture is its `generator` component's.
        const generator = input.components.find((c) => c["type"] === "generator") as {
          pack?: unknown;
          version?: unknown;
        };
        if (track.kind !== "video" || input.sequence !== undefined)
          throw new CommandError("rejected", "a generator goes on a video track", where);
        if (
          !String(generator.pack).startsWith("builtin.") &&
          !project.packs.some((p) => p.id === generator.pack && p.version === generator.version)
        )
          throw new CommandError(
            "rejected",
            `${String(generator.pack)}@${String(generator.version)} is not in the project's packs (add it with generator.add)`,
            `${where}.components`,
          );
      } else if (input.sequence === undefined && isCaptionTrack(track)) {
        // A caption clip (S4.6): no source, its words in a `captions` component.
        if (!input.components.some((c) => c["type"] === "captions"))
          throw new CommandError("rejected", "a caption track holds caption clips", `${where}`);
      } else if (input.sequence === undefined) {
        // A text clip (version 13): no source, on a text track (text-commands.ts adds them).
        // A shape (version 37): no source, on a video track.
        // An adjustment layer: no source, on an effect track.
        const shape = input.components.some((c) => c["type"] === "shape");
        if (shape && track.kind !== "video")
          throw new CommandError("rejected", "a shape goes on a video track", `${where}`);
        if (!shape && track.kind !== "effect" && track.kind !== "text")
          throw new CommandError(
            "rejected",
            "an adjustment layer goes on an effect track",
            `${where}`,
          );
      } else {
        if (track.kind !== "video")
          throw new CommandError(
            "rejected",
            "a sequence goes on a video track",
            `${where}.sequence`,
          );
        if (!project.sequences.some((s) => s.id === input.sequence))
          throw new CommandError("not-found", `No sequence ${input.sequence}`, `${where}.sequence`);
        if (reaches(project, input.sequence ?? "", sequence.id))
          throw new CommandError("rejected", "would contain itself", `${where}.sequence`);
        if (deeperThanAllowed(project, sequence.id, input.sequence ?? ""))
          throw new CommandError(
            "rejected",
            "would nest compound clips more than 8 levels deep",
            `${where}.sequence`,
          );
      }
      const clip: Clip = {
        id: input.id,
        ...(input.media === undefined ? {} : { media: input.media }),
        ...(input.sequence === undefined ? {} : { sequence: input.sequence }),
        ...(input.sticker === undefined ? {} : { sticker: { ...input.sticker } }),
        start,
        duration,
        in: input.in,
        speed: input.speed,
        enabled: input.enabled,
        ...(input.label === undefined ? {} : { label: input.label }),
        // A copy: the caller may have handed over a project's own (frozen) components, and what
        // runs after this writes in them (a link repointed by the split under a paste).
        components: JSON.parse(JSON.stringify(input.components)) as Clip["components"],
      };
      if (
        !isSourceless(clip) &&
        !isRemapped(clip) &&
        clip.in + sourceSpan(clip) > sourceDuration(project as Project, clip)
      )
        throw new CommandError("rejected", "reads past the end of its source", `${where}.duration`);
      return clip;
    });
    const sorted = [...made].sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) {
      const previous = sorted[i - 1];
      const current = sorted[i];
      if (previous && current && current.start < clipEnd(previous))
        throw new CommandError("rejected", "The new clips overlap each other", "clips");
    }
    place(project, track, made, mode, magneticIndex(track, sorted[0]?.start ?? 0));
  },
});

export const MoveClips = defineCommand({
  type: "clip.move",
  payload: z.strictObject({
    clips: IdList,
    /** Time offset in flicks; snapped to the frame grid, and limited so no clip starts before 0. */
    delta: z.int(),
    /** Track offset: +1 moves each clip to the next track of the same sequence. */
    tracks: z.int().default(0),
    mode: Mode.default("overwrite"),
    linked: Linked,
  }),
  label: ({ clips }) => `Move ${plural(clips.length, "clip")}`,
  apply: (project, { clips: named, delta: rawDelta, tracks: trackOffset, mode, linked }) => {
    const clips = linked ? withLinked(project, named) : named;
    const found = locateClips(project, clips);
    const sequence = found[0]?.sequence;
    if (!sequence) return;
    const frame = frameOf(sequence);
    const earliest = Math.min(...found.map((f) => f.clip.start));
    const delta = Math.max(snap(rawDelta, frame), -earliest);
    if (delta === 0 && trackOffset === 0) return;

    const moving = new Set(clips);
    const groups = new Map<DTrack, { clips: Clip[]; index: number }>();
    for (const { track, clip } of found) {
      // Partners keep their tracks: only the clips named change track.
      const offset = named.includes(clip.id) ? trackOffset : 0;
      const target = sequence.tracks[sequence.tracks.indexOf(track) + offset];
      if (!target) throw new CommandError("rejected", "No track to move to", "tracks");
      if (target.kind !== track.kind)
        throw new CommandError("rejected", `cannot move to a ${target.kind} track`, "tracks");
      unlocked(target);
      const copy = clone(clip);
      copy.start = clip.start + delta;
      const group = groups.get(target) ?? { clips: [], index: 0 };
      group.clips.push(copy);
      groups.set(target, group);
    }
    // A clip moved onto the track of one of its linked partners must not land on it.
    for (const group of groups.values()) {
      const sorted = [...group.clips].sort((x, y) => x.start - y.start);
      for (let i = 1; i < sorted.length; i++)
        if ((sorted[i] as Clip).start < clipEnd(sorted[i - 1] as Clip))
          throw new CommandError("rejected", "The moved clips would overlap each other", "tracks");
    }
    // Magnetic insertion points are chosen against the clips that stay, before anything moves.
    for (const [target, group] of groups) {
      const first = Math.min(...group.clips.map((c) => c.start));
      group.index = magneticIndex(target, first, moving);
    }
    for (const { track, clip } of found) removeClip(track, clip);
    for (const { track } of found) pack(track);
    for (const [target, group] of groups) place(project, target, group.clips, mode, group.index);
  },
});

/**
 * Staggers clips: each starts `step` after the one before it, the first where it is. The order is
 * the one given ("selection") or the tracks' as the timeline shows them, top first ("track"). A
 * plain move, no links. Linked partners move with their clip and count as one with it.
 */
export const StaggerClips = defineCommand({
  type: "clip.stagger",
  payload: z.strictObject({
    clips: IdList,
    /** Flicks between one start and the next; snapped to the frame grid. 0 starts them together. */
    step: z.int().min(0),
    order: z.enum(["selection", "track"]).default("selection"),
    mode: Mode.default("overwrite"),
    linked: Linked,
  }),
  label: ({ clips }) => `Stagger ${plural(clips.length, "clip")}`,
  apply: (project, { clips: named, step: rawStep, order, mode, linked }) => {
    const found = locateClips(project, named);
    const sequence = found[0]?.sequence;
    if (!sequence) return;
    const step = snap(rawStep, frameOf(sequence));
    if (order === "track") {
      // As drawn: pictures from the highest index down, then sound in index order.
      const rank = (track: DTrack) => {
        const index = sequence.tracks.indexOf(track);
        return track.kind === "audio" ? index : -1 - index;
      };
      found.sort((a, b) => rank(a.track) - rank(b.track) || a.clip.start - b.clip.start);
    }
    const moves = new Map<string, number>();
    let next: number | undefined;
    for (const { clip } of found) {
      if (moves.has(clip.id)) continue; // a partner of a clip already placed
      next = next === undefined ? clip.start : next + step;
      const delta = next - clip.start;
      for (const id of linked ? withLinked(project, [clip.id]) : [clip.id])
        if (!moves.has(id)) moves.set(id, delta);
    }
    const moving = locateClips(project, [...moves.keys()]);
    if (moving.every(({ clip }) => moves.get(clip.id) === 0)) return;
    const groups = new Map<DTrack, Clip[]>();
    for (const { track, clip } of moving) {
      if (track.magnetic)
        throw new CommandError(
          "rejected",
          "Clips on a magnetic track sit end to end: switch its magnet off, or move them to other tracks",
          "clips",
        );
      const copy = clone(clip);
      copy.start += moves.get(clip.id) ?? 0;
      if (copy.start < 0)
        throw new CommandError("rejected", "A linked clip would start before 0", "clips");
      groups.set(track, [...(groups.get(track) ?? []), copy]);
    }
    for (const group of groups.values()) {
      group.sort((a, b) => a.start - b.start);
      if (group.some((c, i) => i > 0 && c.start < clipEnd(group[i - 1] as Clip)))
        throw new CommandError(
          "rejected",
          "Two clips on one track would overlap: use a longer step, or put them on different tracks",
          "step",
        );
    }
    for (const { track, clip } of moving) removeClip(track, clip);
    for (const [track, group] of groups) place(project, track, group, mode, 0);
  },
});

export const TrimClips = defineCommand({
  type: "clip.trim",
  payload: z.strictObject({
    clips: IdList,
    edge: z.enum(["start", "end"]),
    /** Flicks to move the edge by (positive is later). Stops at the source and at neighbours. */
    delta: z.int(),
    linked: Linked,
  }),
  label: ({ clips }) => `Trim ${plural(clips.length, "clip")}`,
  apply: (project, { clips, edge, delta, linked }) => {
    const all = linked ? withLinked(project, clips) : clips;
    for (const { sequence, track, clip } of locateClips(project, all)) {
      const frame = frameOf(sequence);
      const step = snap(delta, frame);
      const index = track.clips.indexOf(clip);
      const previous = track.magnetic ? undefined : track.clips[index - 1];
      const next = track.magnetic ? undefined : track.clips[index + 1];
      const end = clipEnd(clip);
      if (edge === "start") {
        // Earliest: where the source begins, the previous clip's end, or 0.
        // A freeze frame (speed 0) reads no more source as it grows: only neighbours stop it.
        let earliest =
          clip.speed === 0 ||
          isSourceless(clip) ||
          isRemapped(clip) ||
          imageOf(project as Project, clip)
            ? -Infinity
            : clip.start - snap(-clipOffset(clipTiming(clip), -clip.in), frame, "floor");
        if (!track.magnetic) earliest = Math.max(earliest, previous ? clipEnd(previous) : 0);
        const start = Math.min(Math.max(clip.start + step, earliest), end - frame);
        if (start !== clip.start) {
          openImageHead(project as Project, clip, start);
          trimStartTo(clip, start);
        }
      } else {
        const room = sourceDuration(project as Project, clip) - clip.in;
        let latest =
          clip.speed === 0 || isSourceless(clip) || isRemapped(clip)
            ? Infinity
            : clip.start + snap(clipOffset(clipTiming(clip), room), frame, "floor");
        if (next) latest = Math.min(latest, next.start);
        const newEnd = Math.max(Math.min(end + step, latest), clip.start + frame);
        if (newEnd !== end) {
          const duration = newEnd - clip.start;
          if (speedCurveOf(clip)) {
            const to = Math.min(room, Math.round(sourceOffset(clipTiming(clip), duration)));
            recut(clip, 0, to, duration);
          }
          clip.duration = duration;
        }
      }
      pack(track);
    }
  },
});

export const SplitClips = defineCommand({
  type: "clip.split",
  payload: z.strictObject({ clips: IdList, t: Flicks, linked: Linked }),
  label: ({ clips }) => `Split ${plural(clips.length, "clip")}`,
  apply: (project, { clips, t, linked }) => {
    let cut = 0;
    const all = linked ? withLinked(project, clips) : clips;
    for (const { sequence, track, clip } of locateClips(project, all)) {
      const at = snap(t, frameOf(sequence));
      if (clip.start < at && at < clipEnd(clip)) {
        splitAt(project, track, clip, at);
        cut++;
      }
    }
    if (cut === 0) throw new CommandError("rejected", "None of the clips spans that time", "t");
  },
});

/**
 * Moves every key of a clip from its time under one timing to the time under another that shows
 * the same source moment, so animation stays on the picture it was set on. Handle lengths scale
 * with the local change of speed. Keys are clamped into the clip, except in a list that cycles
 * before or after its keys: its keys may lie outside the clip (a trim keeps them), and they move
 * like the rest, the end speeds holding beyond the clip's ends, so the cycle stays on the same
 * source moments.
 */
function retimeKeys(clip: DClip, from: ClipTiming, to: ClipTiming): void {
  const place = (t: number) => Math.round(clipOffset(to, sourceOffset(from, t)));
  const move = (t: number, free: boolean) =>
    free ? place(t) : Math.min(to.duration, Math.max(0, place(t)));
  for (const component of clip.components as Record<string, unknown>[]) {
    const keys = component["keys"] as Keyframes | undefined;
    if (!keys) continue;
    for (const list of Object.values(keys)) {
      const behaviour = behaviourOf(list);
      const free = cycles(list);
      for (const key of list) {
        const t = move(key.t, free);
        const before = speedAtTime(from, key.t);
        const after = speedAtTime(to, t);
        const ratio = after > 0 ? before / after : 1;
        for (const side of ["in", "out"] as const) {
          const handle = key[side];
          if (handle) key[side] = [Math.round(handle[0] * ratio), handle[1]];
        }
        key.t = t;
      }
      // Keys that met at a frame keep one: the later wins.
      for (let i = list.length - 1; i > 0; i--)
        if ((list[i - 1] as Key).t === (list[i] as Key).t) list.splice(i - 1, 1);
      placeBehaviour(list, behaviour);
    }
  }
}

const CurveInput = z
  .array(z.strictObject({ x: z.number(), v: z.number() }))
  .superRefine((points, ctx) => {
    const problem = curveProblem(points);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

/**
 * Changes how fast clips play. A constant `speed` (and no curve) or a speed `curve` (timemap.ts)
 * keeps each clip's source span and changes its length; `curve: null` keeps the average as a
 * constant speed. `keepPitch` says whether the sound keeps its pitch. Keys stay on the frames they
 * were set on, fades are kept within the clip, and the track ripples: a magnetic track closes up,
 * and on any other track the clips after a clip that grew move later by as much. Freeze frames are
 * left as they are.
 */
export const SetSpeed = defineCommand({
  type: "clip.speed",
  payload: z
    .strictObject({
      clips: IdList,
      speed: z.number().min(MIN_SPEED).max(MAX_SPEED).optional(),
      curve: CurveInput.nullable().optional(),
      keepPitch: z.boolean().optional(),
      linked: Linked,
    })
    .refine(
      (p) => p.speed !== undefined || p.curve !== undefined || p.keepPitch !== undefined,
      "changes nothing",
    )
    .refine((p) => p.speed === undefined || p.curve === undefined, "has both a speed and a curve"),
  label: ({ clips }) => `Change the speed of ${plural(clips.length, "clip")}`,
  apply: (project, { clips, speed, curve, keepPitch, linked }) => {
    const all = linked ? withLinked(project, clips) : clips;
    // Freeze frames, text clips (version 13) and shapes (version 37: no source to play faster) and still images (version
    // 33) are left as they are.
    // A remapped clip's speed is its remap's (S9.6); only its pitch is set here.
    const timed = locateClips(project, all).filter(
      ({ clip }) =>
        clip.speed > 0 && !isText(clip) && !isShape(clip) && !isStill(project as Project, clip),
    );
    const found =
      speed === undefined && curve === undefined
        ? timed
        : timed.filter(({ clip }) => !isRemapped(clip));
    if (found.length === 0 && timed.length > 0)
      throw new CommandError(
        "rejected",
        "A remapped clip takes its speed from its time remap: remove that to set a speed",
        "clips",
      );
    if (found.length === 0)
      throw new CommandError(
        "rejected",
        "Freeze frames, still images and texts have no speed to change",
        "clips",
      );
    // Compound clips play at a constant speed (decision 0041): curves wait for time remap.
    if (curve && found.some(({ clip }) => clip.sequence !== undefined))
      throw new CommandError(
        "rejected",
        "A compound clip plays at a constant speed; speed curves on compounds are not offered",
        "curve",
      );
    // Right to left on each track, so a clip that grows pushes clips already done.
    found.sort((a, b) => b.clip.start - a.clip.start);
    for (const { sequence, track, clip } of found) {
      if (keepPitch !== undefined) {
        const components = clip.components as Record<string, unknown>[];
        const existing = components.find((c) => c["type"] === "speed");
        if (existing) existing["keepPitch"] = keepPitch;
        else components.push({ type: "speed", keepPitch });
      }
      if (speed === undefined && curve === undefined) continue;
      const frame = frameOf(sequence);
      const before = clipTiming(clip);
      const span = before.span;
      const room =
        clip.media === undefined ? Infinity : sourceDuration(project as Project, clip) - clip.in;
      let duration = clip.duration;
      if (speed !== undefined) {
        duration = Math.max(frame, snap(span / speed, frame));
        while (duration > frame && Math.round(duration * speed) > room) duration -= frame;
        if (Math.round(duration * speed) > room)
          throw new CommandError(
            "rejected",
            `Clip ${clip.id} has too little footage left for one frame at ${speed}×`,
            "speed",
          );
        setCurve(clip, undefined);
        clip.speed = speed;
      } else if (curve) {
        duration = Math.max(frame, snap(span * curveLength(curve), frame));
        setCurve(
          clip,
          curve.map((p) => ({ ...p })),
        );
        clip.speed = span / duration;
      } else {
        setCurve(clip, undefined);
      }
      const end = clipEnd(clip);
      clip.duration = duration;
      retimeKeys(clip, before, clipTiming(clip));
      const fade = (clip.components as Record<string, unknown>[]).find(
        (c) => c["type"] === "audioFade",
      );
      if (fade)
        for (const side of ["in", "out"]) fade[side] = Math.min(duration, Number(fade[side] ?? 0));
      const grew = clipEnd(clip) - end;
      if (!track.magnetic && grew > 0)
        for (const other of track.clips)
          if (other !== clip && other.start >= end) other.start += grew;
      pack(track);
    }
  },
});

/**
 * Freezes the frame at `t`: the clip is cut there and a still of that frame, `duration` long, is
 * inserted, pushing the rest of the track later (other tracks do not move). The still is a clip at
 * speed 0 over the same media, its components as they are at that frame: animated fields take
 * their value there and lose their keys.
 */
export const FreezeFrame = defineCommand({
  type: "clip.freeze",
  payload: z.strictObject({
    clip: Id,
    t: Flicks,
    /** Length of the still; snapped to the frame grid, at least one frame. */
    duration: z.int().positive(),
    /** Id of the new still. */
    id: Id,
  }),
  label: () => "Freeze frame",
  apply: (project, { clip: clipId, t, duration, id }) => {
    const { sequence, track, clip } = locateClip(project, clipId);
    unlocked(track);
    if (track.kind !== "video" || clip.media === undefined)
      throw new CommandError("rejected", "Only video clips can freeze a frame", "clip");
    if (isStill(project as Project, clip))
      throw new CommandError("rejected", "A still image has no frame to freeze", "clip");
    if (idTaken(project, id)) throw new CommandError("rejected", `Id ${id} is in use`, "id");
    const frame = frameOf(sequence);
    const at = snap(t, frame, "floor");
    if (at < clip.start || at >= clipEnd(clip))
      throw new CommandError("rejected", "The clip is not at that time", "t");
    const length = Math.max(frame, snap(duration, frame));
    const local = at - clip.start;
    // With its expressions as data on its keys (S7.6): the still keeps what they show here.
    const still = clone(drivenClip<Clip>(sequence, clip.id) ?? clip);
    still.id = id;
    still.start = at;
    still.duration = length;
    const remap = remapOf(clip);
    still.in = remap
      ? remapAt(remap, local, sourceDuration(project as Project, clip))
      : clip.in + sourceAt(clip, local);
    still.components = still.components.filter((c) => (c as { type: string }).type !== "remap");
    still.speed = 0;
    setCurve(still, undefined);
    for (const component of still.components as Record<string, unknown>[]) {
      const keys = component["keys"] as Keyframes | undefined;
      if (!keys) continue;
      for (const [field, list] of Object.entries(keys))
        if (list.length > 0) {
          const value = valueAt(list, local);
          // An effect's parameter, a colour's from its components.
          const params = component["type"] === "effect" ? component["params"] : undefined;
          if (params) {
            const held = params as Record<string, unknown>;
            held[field] =
              isHexColour(held[field]) && Array.isArray(value) ? keyToColour(value) : value;
            continue;
          }
          // One axis of a separated pair (S5.3) freezes into the pair's element.
          const axis = axisOf(field);
          const pair = axis && component[axis.pair];
          if (axis && Array.isArray(pair)) pair[axis.index] = value as number;
          else component[field] = Array.isArray(value) ? [...value] : value;
        }
      delete component["keys"];
    }
    if (at > clip.start) splitAt(project, track, clip, at);
    for (const other of track.clips) if (other.start >= at) other.start += length;
    track.clips.push(still as DClip);
    sortClips(track);
    pack(track);
  },
});

/** Removes clips (refusing locked tracks); magnetic tracks close up. Used by other commands too. */
export function deleteClips(project: DProject, ids: readonly string[]): void {
  const found = locateClips(project, ids);
  for (const { track, clip } of found) removeClip(track, clip);
  for (const { track } of found) pack(track);
}

export const DeleteClips = defineCommand({
  type: "clip.delete",
  payload: z.strictObject({ clips: IdList, linked: Linked }),
  label: ({ clips }) => `Delete ${plural(clips.length, "clip")}`,
  apply: (project, { clips, linked }) =>
    deleteClips(project, linked ? withLinked(project, clips) : clips),
});

/** Deletes clips and closes the space each one took on its own track. */
export const RippleDeleteClips = defineCommand({
  type: "clip.rippleDelete",
  payload: z.strictObject({ clips: IdList, linked: Linked }),
  label: ({ clips }) => `Ripple delete ${plural(clips.length, "clip")}`,
  apply: (project, { clips, linked }) => {
    const found = locateClips(project, linked ? withLinked(project, clips) : clips);
    const removed = new Map<DTrack, { start: number; end: number }[]>();
    for (const { track, clip } of found) {
      const list = removed.get(track) ?? [];
      list.push({ start: clip.start, end: clipEnd(clip) });
      removed.set(track, list);
      removeClip(track, clip);
    }
    for (const [track, ranges] of removed) {
      for (const clip of track.clips) {
        let shift = 0;
        for (const range of ranges) if (range.end <= clip.start) shift += range.end - range.start;
        clip.start -= shift;
      }
      pack(track);
    }
  },
});

/** Closes the empty space at time `t` on each track by pulling the later clips back. */
export const CloseGaps = defineCommand({
  type: "track.closeGap",
  payload: z.strictObject({ tracks: IdList, t: Flicks }),
  label: ({ tracks }) => `Close ${plural(tracks.length, "gap")}`,
  apply: (project, { tracks, t }) => {
    let closed = 0;
    for (const id of tracks) {
      const { track } = locateTrack(project, id);
      unlocked(track);
      if (track.clips.some((c) => c.start <= t && t < clipEnd(c))) continue; // no gap here
      const after = track.clips.filter((c) => c.start > t);
      const first = after[0];
      if (!first) continue; // space after the last clip is not a gap
      const before = track.clips.filter((c) => clipEnd(c) <= t);
      const gapStart = Math.max(0, ...before.map(clipEnd));
      const length = first.start - gapStart;
      for (const clip of after) clip.start -= length;
      closed++;
    }
    if (closed === 0) throw new CommandError("rejected", "There is no gap at that time", "t");
  },
});

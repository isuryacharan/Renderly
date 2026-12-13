// Editing depth (S2.9): colour labels, paste and paste attributes, deleting either side of the
// playhead, rejoining a cut, and the sequence's in and out marks. These build on the timeline
// commands (timeline-commands.ts) and keep their rules: frames, source limits, magnetic tracks,
// locked tracks and linked clips behave as they do there.

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand, type CommandDefinition } from "./commands";
import { AUDIO_EFFECT_TYPES } from "./audio-effects-schema";
import { captionsOf } from "./captions";
import { REPEATABLE_COMPONENTS, type Expression } from "./components";
import { behaviourOf, cycles, insertKey, placeBehaviour, type Key } from "./keyframes";
import {
  Flicks,
  Id,
  LABEL_COLORS,
  formatPath,
  type Clip,
  type Project,
  type Sequence,
} from "./schema";
import {
  clipEnd,
  isSourceless,
  sequenceDuration,
  sourceAt,
  sourceDuration,
  speedCurveOf,
} from "./timeline";
import { flicksPerFrame } from "./time";
import { sameExpressions } from "./links";
import { repointReferences } from "./references";
import { isRemapped, remapOf, type RemapComponent } from "./remap";
import {
  AddClips,
  RippleDeleteClips,
  SetSpeed,
  SplitClips,
  TrimClips,
  withLinked,
} from "./timeline-commands";

type DProject = Draft<Project>;
type DClip = Draft<Clip>;

const IdList = z
  .array(Id)
  .min(1)
  .refine((ids) => new Set(ids).size === ids.length, "lists an id twice");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function locate(project: DProject, id: string) {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip) return { sequence, track, clip };
    }
  throw new CommandError("not-found", `No clip ${id}`, "clips");
}

function unlockedClip(project: DProject, id: string) {
  const found = locate(project, id);
  if (found.track.locked)
    throw new CommandError("rejected", `Track ${found.track.id} is locked`, "clips");
  return found;
}

/** Runs another command's `apply` inside this one, its payload checked as the store would. */
function applyInner<P>(
  definition: CommandDefinition<P>,
  project: DProject,
  payload: unknown,
  where: string,
): void {
  const parsed = definition.payload.safeParse(payload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = formatPath(issue?.path ?? []);
    throw new CommandError(
      "rejected",
      issue?.message ?? "is not valid",
      path ? `${where}.${path}` : where,
    );
  }
  definition.apply(project, parsed.data);
}

// --- labels ---

/** Gives clips a colour label, or (null) takes it away. */
export const SetClipLabel = defineCommand({
  type: "clip.label",
  payload: z.strictObject({ clips: IdList, label: z.enum(LABEL_COLORS).nullable() }),
  label: ({ clips, label }) =>
    label
      ? `Label ${plural(clips.length, "clip")} ${label}`
      : `Clear the label of ${plural(clips.length, "clip")}`,
  apply: (project, { clips, label }) => {
    for (const id of clips) {
      const { clip } = unlockedClip(project, id);
      if (label === null) delete clip.label;
      else clip.label = label;
    }
  },
});

// --- paste ---

/**
 * Puts copied clips on tracks in one step: each entry goes on its track as `clip.add` would put it
 * (overwrite clears what is under the clips; insert pushes the rest of that track later; magnetic
 * tracks take them at the nearest boundary). Clips are whole clips as copied, with new ids and
 * new link groups already given by the caller; freeze frames (speed 0) are allowed.
 */
export const PasteClips = defineCommand({
  type: "clip.paste",
  payload: z.strictObject({
    mode: z.enum(["overwrite", "insert"]).default("overwrite"),
    tracks: z
      .array(
        z.strictObject({
          track: Id,
          clips: z.array(z.record(z.string(), z.unknown())).min(1),
        }),
      )
      .min(1)
      .refine((t) => new Set(t.map((e) => e.track)).size === t.length, "lists a track twice"),
  }),
  label: ({ tracks }) =>
    `Paste ${plural(
      tracks.reduce((n, t) => n + t.clips.length, 0),
      "clip",
    )}`,
  apply: (project, { mode, tracks }) => {
    tracks.forEach((entry, i) =>
      applyInner(
        AddClips,
        project,
        { track: entry.track, mode, clips: entry.clips },
        `tracks[${i}]`,
      ),
    );
  },
});

/**
 * Components a clip may hold several of, as paste attributes sees them: the repeatable ones and
 * masks (S7.5). Masks stay out of `REPEATABLE_COMPONENTS`, whose commands refuse them: a mask is
 * edited through `component.setMany` and the keyframe commands by its id.
 */
const PASTE_REPEATABLE: readonly string[] = [...REPEATABLE_COMPONENTS, "mask"].filter(
  (type) => type !== "generator",
);

/**
 * Copies components from one clip's copy onto other clips: each listed component replaces the
 * target's component of that type (keys included; key times are clip times, so they land on the
 * same moments from each clip's start). A `speed` component changes the targets' speed as
 * `clip.speed` does; links are never pasted.
 */
export const PasteAttributes = defineCommand({
  type: "clip.pasteAttributes",
  payload: z.strictObject({
    clips: IdList,
    /** The source's components to paste, as copied. */
    components: z
      .array(z.looseObject({ type: z.string().min(1) }))
      .min(1)
      .refine((c) => {
        // Effects, audio effects and masks may repeat (a clip can have several); others may not.
        const types = c.map((x) => x.type).filter((type) => !PASTE_REPEATABLE.includes(type));
        return new Set(types).size === types.length;
      }, "lists a component twice")
      .refine((c) => c.every((x) => x.type !== "link"), "cannot paste a link")
      .refine(
        (c) => c.every((x) => x.type !== "loudness"),
        "cannot paste loudness: it is measured per clip",
      )
      .refine(
        (c) => c.every((x) => x.type !== "reverse"),
        "cannot paste reverse: clips are reversed by the reverse command",
      )
      .refine(
        (c) => c.every((x) => x.type !== "remap"),
        "cannot paste a time remap: its keys are moments of its own source",
      )
      .refine(
        (c) => c.every((x) => x.type !== "generator"),
        "cannot paste a generator: it is its clip's picture",
      ),
    /** The source's speed (average), used when a `speed` component is pasted. */
    speed: z.number().min(0).optional(),
  }),
  label: ({ clips }) => `Paste attributes to ${plural(clips.length, "clip")}`,
  apply: (project, { clips, components, speed }) => {
    const timing = components.find((c) => c.type === "speed");
    for (const id of clips) {
      const { clip } = unlockedClip(project, id);
      const list = clip.components as Record<string, unknown>[];
      // Pasted effects replace the clip's effects, all of them, in the copied order; pasted
      // audio effects (S8.2) replace its whole audio chain and pasted masks (S7.5) all its masks
      // the same way.
      for (const group of [["effect"], ["mask"], AUDIO_EFFECT_TYPES as readonly string[]])
        if (components.some((c) => group.includes(c.type)))
          for (let i = list.length - 1; i >= 0; i--)
            if (group.includes(list[i]?.["type"] as string)) list.splice(i, 1);
      for (const component of components) {
        if (component.type === "speed") continue;
        if (PASTE_REPEATABLE.includes(component.type)) {
          list.push(JSON.parse(JSON.stringify(component)) as Record<string, unknown>);
          continue;
        }
        const copy = JSON.parse(JSON.stringify(component)) as Record<string, unknown>;
        const at = list.findIndex((c) => c["type"] === component.type);
        if (at >= 0) list[at] = copy;
        else list.push(copy);
      }
    }
    if (timing) {
      const targets = clips.filter((id) => {
        const { clip } = locate(project, id);
        return clip.speed > 0 && !isRemapped(clip);
      });
      if (targets.length === 0) return;
      const curve = (timing as { curve?: unknown }).curve;
      const keepPitch = (timing as { keepPitch?: unknown }).keepPitch;
      const change: Record<string, unknown> = { clips: targets, linked: false };
      if (Array.isArray(curve)) change["curve"] = curve;
      else if (speed !== undefined && speed > 0) change["speed"] = speed;
      if (typeof keepPitch === "boolean") change["keepPitch"] = keepPitch;
      if (Object.keys(change).length > 2) applyInner(SetSpeed, project, change, "components");
    }
  },
});

// --- delete either side of the playhead ---

/**
 * Removes the part of clips before (`left`) or after (`right`) time `t` and closes the space on
 * each clip's own track, like a ripple delete of that part. Only clips spanning `t` change; linked
 * partners spanning it go with them.
 */
export const DeleteSide = defineCommand({
  type: "clip.deleteSide",
  payload: z.strictObject({
    clips: IdList,
    t: Flicks,
    side: z.enum(["left", "right"]),
    linked: z.boolean().default(true),
  }),
  label: ({ side }) => `Delete ${side === "left" ? "before" : "after"} the playhead`,
  apply: (project, { clips, t, side, linked }) => {
    const all = linked ? withLinked(project, clips) : clips;
    const first = unlockedClip(project, all[0] as string);
    const frame = flicksPerFrame(first.sequence.fps);
    const at = Math.round(t / frame) * frame;
    const spanning = all.filter((id) => {
      const { clip } = unlockedClip(project, id);
      return clip.start < at && at < clipEnd(clip);
    });
    if (spanning.length === 0)
      throw new CommandError("rejected", "None of the clips spans the playhead", "t");
    // Each clip keeps its id (and so the selection): the left side is trimmed off its start and
    // the rest of the track pulled back; the right side is split off and ripple deleted.
    if (side === "left") {
      for (const id of spanning) {
        const { track, clip } = locate(project, id);
        const removed = at - clip.start;
        applyInner(
          TrimClips,
          project,
          { clips: [id], edge: "start", delta: removed, linked: false },
          "clips",
        );
        if (!track.magnetic)
          for (const other of track.clips) if (other.start >= at) other.start -= removed;
      }
      return;
    }
    applyInner(SplitClips, project, { clips: spanning, t: at, linked: false }, "clips");
    const doomed = spanning.map((id) => {
      const { track } = locate(project, id);
      const right = track.clips.find((c) => c.start === at);
      if (!right) throw new CommandError("rejected", "The cut was not made", "t");
      return right.id;
    });
    applyInner(RippleDeleteClips, project, { clips: doomed, linked: false }, "clips");
  },
});

// --- rejoin ---

/** A clip's components as they must match for two halves to be one again. */
function comparable(clip: Clip | DClip): string {
  const list = (clip.components as Record<string, unknown>[])
    // A transition sits on the clip's end: the joined clip takes the right half's.
    .filter((c) => c["type"] !== "link" && c["type"] !== "transitionOut")
    .map((c) => {
      const rest: Record<string, unknown> = { ...c };
      delete rest["keys"];
      delete rest["exprs"]; // compared by `sameExpressions`
      if (c["type"] === "audioFade") {
        delete rest["in"];
        delete rest["out"];
      }
      return rest;
    });
  return JSON.stringify(list);
}

/** Why `right` cannot continue `left`, or null when it can. */
export function joinProblem(project: DProject, left: DClip, right: DClip): string | null {
  if (right.start !== clipEnd(left)) return "The clips do not meet";
  if (
    left.media !== right.media ||
    left.sequence !== right.sequence ||
    JSON.stringify(left.sticker) !== JSON.stringify(right.sticker)
  )
    return "The clips play different sources";
  if (left.enabled !== right.enabled) return "One clip is turned off";
  if (left.speed !== right.speed) return "The clips play at different speeds";
  if (speedCurveOf(left) || speedCurveOf(right))
    return "Clips with speed curves cannot be rejoined";
  const maps = [remapOf(left), remapOf(right)] as const;
  if (maps[0] && maps[1]) {
    // The halves of a split run through one map: the right one's keys are the left one's.
    const at = (remap: RemapComponent, shift: number) =>
      JSON.stringify(remap.keys?.time?.map((k) => ({ ...k, t: k.t + shift })) ?? remap.time);
    if (at(maps[0], 0) !== at(maps[1], left.duration))
      return "The clips have different time remaps";
  } else if (maps[0] || maps[1]) return "Only one of the clips has a time remap";
  // A caption clip has no source, but its words run in source time like one.
  else if (!isSourceless(left) || captionsOf(left as Clip)) {
    const expected = left.in + (left.speed === 0 ? 0 : sourceAt(left, left.duration));
    if (right.in !== expected) return "The clips are not continuous footage";
    const span = Math.round((left.duration + right.duration) * left.speed);
    if (!isSourceless(left) && left.in + span > sourceDuration(project as Project, left))
      return "The joined clip would read past its source";
  }
  if (comparable(left) !== comparable(right)) return "The clips have different settings";
  const rights = right.components as Record<string, unknown>[];
  for (const component of left.components as Record<string, unknown>[]) {
    const other = rights.find(
      (c) => c["type"] === component["type"] && c["id"] === component["id"],
    );
    const exprs = (c: Record<string, unknown> | undefined) =>
      c?.["exprs"] as Record<string, Expression> | undefined;
    if (!sameExpressions(left, exprs(component), right, exprs(other), left.duration))
      return "The clips follow different expressions (rejoin the clip they follow first)";
  }
  return null;
}

/** `left`'s keys up to its end, then `right`'s after it (shifted by `left`'s length). */
function joinKeys(
  left: Key[] | undefined,
  right: Key[] | undefined,
  at: number,
): Key[] | undefined {
  if (!left?.length) return right?.length ? right.map((k) => ({ ...k, t: k.t + at })) : undefined;
  if (!right?.length) return left.map((k) => ({ ...k }));
  // A split leaves a looping, ping-ponging or continuing list whole on both halves (keyframes.ts
  // `shiftKeys`): moved back, the right half's is the left's, and the joined clip keeps it.
  const back = right.map((k) => ({ ...k, t: k.t + at }));
  if ((cycles(left) || cycles(right)) && JSON.stringify(back) === JSON.stringify(left))
    return left.map((k) => ({ ...k }));
  const behaviour = { before: behaviourOf(left).before, after: behaviourOf(right).after };
  // An exact key at the cut keeps the motion before it; the right half's first key (made at its
  // start by the split) gives the motion after it.
  const before = insertKey(left, at).filter((k) => k.t <= at);
  const cut = before[before.length - 1] as Key;
  const after = right.map((k) => ({ ...k, t: k.t + at }));
  const join = after[0]?.t === at ? (after.shift() as Key) : undefined;
  if (join) {
    cut.v = Array.isArray(join.v) ? [...join.v] : join.v;
    cut.ease = join.ease;
    if (join.out) cut.out = join.out;
    else delete cut.out;
  }
  return placeBehaviour([...before, ...after], behaviour);
}

/** Makes `left` cover `right` too and removes `right`. */
export function join(
  track: Draft<Project>["sequences"][number]["tracks"][number],
  left: DClip,
  right: DClip,
) {
  const at = left.duration;
  const leftList = left.components as Record<string, unknown>[];
  const rightList = right.components as Record<string, unknown>[];
  for (const component of leftList) {
    const other = rightList.find(
      (c) => c["type"] === component["type"] && c["id"] === component["id"],
    );
    const keys = (component["keys"] ?? {}) as Record<string, Key[]>;
    const otherKeys = (other?.["keys"] ?? {}) as Record<string, Key[]>;
    const fields = new Set([...Object.keys(keys), ...Object.keys(otherKeys)]);
    if (fields.size > 0 && component["type"] !== "remap") {
      const merged: Record<string, Key[]> = {};
      for (const field of fields) {
        const list = joinKeys(keys[field], otherKeys[field], at);
        if (list?.length) merged[field] = list;
      }
      component["keys"] = merged;
    }
    if (component["type"] === "audioFade" && other) component["out"] = other["out"];
  }
  const ownTransition = leftList.findIndex((c) => c["type"] === "transitionOut");
  if (ownTransition >= 0) leftList.splice(ownTransition, 1);
  const rightTransition = rightList.find((c) => c["type"] === "transitionOut");
  if (rightTransition)
    leftList.push(JSON.parse(JSON.stringify(rightTransition)) as Record<string, unknown>);
  // Clip markers (S5.5): both halves of a split hold the same list; a marker changed or added on
  // the right half since wins inside the right half's source.
  if (right.markers?.length) {
    const markers = (left.markers ??= []);
    for (const marker of right.markers) {
      const own = markers.findIndex((m) => m.id === marker.id);
      if (own < 0) markers.push({ ...marker });
      else if (marker.t >= right.in) markers[own] = { ...marker };
    }
    markers.sort((a, b) => a.t - b.t);
  }
  left.duration += right.duration;
  track.clips.splice(track.clips.indexOf(right), 1);
}

/**
 * Rejoins cuts: each listed clip takes in the clip right after it on its track, when the two are
 * continuous footage with the same settings (what a split leaves). Keys of both halves are kept;
 * the joined clip keeps the first half's link group. Linked partners whose cut at the same place
 * can be rejoined are rejoined too.
 */
export const JoinClips = defineCommand({
  type: "clip.join",
  payload: z.strictObject({ clips: IdList, linked: z.boolean().default(true) }),
  label: ({ clips }) => `Rejoin ${plural(clips.length, "cut")}`,
  apply: (project, { clips, linked }) => {
    const pairs: {
      track: Draft<Project>["sequences"][number]["tracks"][number];
      left: DClip;
      right: DClip;
    }[] = [];
    const named = new Set(clips);
    for (const id of linked ? withLinked(project, clips) : clips) {
      const { track, clip } = unlockedClip(project, id);
      const right = track.clips[track.clips.indexOf(clip) + 1];
      const problem = right ? joinProblem(project, clip, right) : "There is no clip after it";
      if (problem === null && right) pairs.push({ track, left: clip, right });
      else if (named.has(id)) throw new CommandError("rejected", problem ?? "", "clips");
    }
    for (const { track, left, right } of pairs) {
      join(track, left, right);
      // What pointed at the right half now points at the joined clip (decision 0042).
      const sequence = project.sequences.find((s) => s.tracks.includes(track));
      if (sequence) repointReferences(sequence, right.id, left.id);
    }
  },
});

// --- in and out ---

/**
 * Sets the sequence's in and/or out mark (snapped to its frames); null clears one. With both, in
 * must come before out. Clearing both removes the range.
 */
export const MarkRange = defineCommand({
  type: "sequence.mark",
  payload: z
    .strictObject({
      sequence: Id,
      in: Flicks.nullable().optional(),
      out: Flicks.nullable().optional(),
    })
    .refine((p) => p.in !== undefined || p.out !== undefined, "marks nothing"),
  label: (p) =>
    p.in === null && p.out === null
      ? "Clear in and out"
      : p.in === null
        ? "Clear in"
        : p.out === null
          ? "Clear out"
          : p.in !== undefined && p.out !== undefined
            ? "Mark in and out"
            : p.in !== undefined
              ? "Mark in"
              : "Mark out",
  apply: (project, payload) => {
    const sequence = project.sequences.find((s) => s.id === payload.sequence);
    if (!sequence)
      throw new CommandError("not-found", `No sequence ${payload.sequence}`, "sequence");
    const frame = flicksPerFrame(sequence.fps);
    const snap = (t: number) => Math.round(t / frame) * frame;
    const pick = (value: number | null | undefined, kept: number | undefined) =>
      value === null ? undefined : value === undefined ? kept : snap(value);
    const from = pick(payload.in, sequence.range?.in);
    const to = pick(payload.out, sequence.range?.out);
    const next: { in?: number; out?: number } = {
      ...(from === undefined ? {} : { in: from }),
      ...(to === undefined ? {} : { out: to }),
    };
    if (next.in !== undefined && next.out !== undefined && next.in >= next.out)
      throw new CommandError(
        "rejected",
        payload.in !== undefined
          ? "The in mark must come before the out mark"
          : "The out mark must come after the in mark",
        payload.in !== undefined ? "in" : "out",
      );
    if (next.in === undefined && next.out === undefined) delete sequence.range;
    else sequence.range = next;
  },
});

/** The span an export renders by default: the in and out marks, else the whole sequence. */
export function markedRange(sequence: Sequence): { from: number; to: number } {
  const from = sequence.range?.in ?? 0;
  const to = sequence.range?.out ?? Math.max(sequenceDuration(sequence), from);
  return { from, to };
}

// Target-state edits (S16.2, decision 0062): instead of a list of steps, the caller says how some
// tracks should look in the end. The difference to what is there is worked out and applied as one
// command, so it is one undo step, and nothing when there is no difference.
//
// - Only what is named changes: a track that is not listed, a clip field that is left out and a
//   track's clips when `clips` is left out all stay as they are.
// - `clips` is the track's complete list. A clip of a listed track that the state names nowhere
//   would be deleted: refused, with the clips' ids, unless `allowDelete` says so.
// - A clip listed on another track than it is on moves there, keeping everything not given.
// - Times snap to the sequence's frames, magnetic tracks are packed in the order of the starts,
//   and every timeline rule is checked at the end: no overlaps, no reading outside a source.

import type { Draft } from "immer";
import { CommandError, defineCommand } from "./commands";
import {
  Id,
  LABEL_COLORS,
  clipSchema,
  formatPath,
  StickerRef,
  type Clip,
  type Project,
  type Sequence,
  type Track,
} from "./schema";
import { flicksPerFrame } from "./time";
import { checkTimeline } from "./timeline";
import { pack } from "./timeline-commands";
import { z } from "./zod";

/** Two JSON values alike; the order of an object's keys does not count. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left).filter((k) => left[k] !== undefined);
  return (
    keys.length === Object.keys(right).filter((k) => right[k] !== undefined).length &&
    keys.every((k) => sameJson(left[k], right[k]))
  );
}

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Gives `target` the fields of `value`, touching only the ones that differ. */
function assign(target: Record<string, unknown>, value: Record<string, unknown>, skip: string[]) {
  for (const key of new Set([...Object.keys(target), ...Object.keys(value)])) {
    if (skip.includes(key) || sameJson(target[key], value[key])) continue;
    if (value[key] === undefined) Reflect.deleteProperty(target, key);
    else target[key] = value[key];
  }
}

/**
 * Makes `target` (a draft) equal to `value`, keeping every track, clip and field that is the same
 * already, so the change that is recorded and reported is only what differs.
 */
export function reconcileSequence(target: Draft<Sequence>, value: Sequence): void {
  assign(target as never, value as never, ["id", "tracks"]);
  const tracks = new Map(target.tracks.map((t) => [t.id, t]));
  const clips = new Map(target.tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)));
  const next = value.tracks.map((track) => {
    const now = tracks.get(track.id) ?? ({ ...track, clips: [] } as Draft<Track>);
    assign(now as never, track as never, ["id", "clips"]);
    setClips(now, track.clips as Draft<Clip>[], clips);
    return now;
  });
  if (next.length !== target.tracks.length || next.some((t, i) => t !== target.tracks[i]))
    target.tracks = next;
}

/** Gives a track its clips, reusing the ones that are there and assigning only on a difference. */
function setClips(
  track: Draft<Track>,
  wanted: readonly Draft<Clip>[],
  known: ReadonlyMap<string, Draft<Clip>>,
): void {
  const next = wanted.map((clip) => {
    const now = known.get(clip.id);
    if (!now) return clip;
    assign(now as never, clip as never, ["id"]);
    return now;
  });
  if (next.length !== track.clips.length || next.some((c, i) => c.id !== track.clips[i]?.id))
    track.clips = next;
}

const ClipState = z.strictObject({
  id: Id,
  media: Id.optional(),
  sequence: Id.optional(),
  sticker: StickerRef.optional(),
  start: z.int().min(0).optional(),
  duration: z.int().positive().optional(),
  in: z.int().min(0).optional(),
  speed: z.number().min(0).optional(),
  enabled: z.boolean().optional(),
  /** null takes the label away. */
  label: z.enum(LABEL_COLORS).nullable().optional(),
  /** The clip's complete list of components, when given. */
  components: z.array(z.record(z.string(), z.unknown())).optional(),
});

const TrackState = z.strictObject({
  id: Id,
  /** Needed for a track that is not there yet; it goes after the others. */
  kind: z.enum(["video", "audio", "text", "effect"]).optional(),
  name: z.string().max(256).optional(),
  hidden: z.boolean().optional(),
  muted: z.boolean().optional(),
  solo: z.boolean().optional(),
  magnetic: z.boolean().optional(),
  captions: z.literal(true).optional(),
  /** The track's complete list of clips, when given. */
  clips: z.array(ClipState).optional(),
});

const unique = (ids: readonly string[]) => new Set(ids).size === ids.length;

export const SetSequenceState = defineCommand({
  type: "sequence.setState",
  payload: z.strictObject({
    sequence: Id,
    /** Clips of the listed tracks that the state leaves out are deleted; refused otherwise. */
    allowDelete: z.boolean().default(false),
    tracks: z
      .array(TrackState)
      .min(1)
      .refine((tracks) => unique(tracks.map((t) => t.id)), "lists a track twice")
      .refine(
        (tracks) => unique(tracks.flatMap((t) => t.clips?.map((c) => c.id) ?? [])),
        "lists a clip twice",
      ),
  }),
  label: ({ tracks }) =>
    `Set ${tracks.length === 1 ? "a track" : `${tracks.length} tracks`} to a planned state`,
  apply: (project, { sequence: id, allowDelete, tracks }) => {
    const sequence = project.sequences.find((s) => s.id === id);
    if (!sequence) throw new CommandError("not-found", `No sequence ${id}`, "sequence");
    const frame = flicksPerFrame(sequence.fps);
    const known = new Map<string, { clip: Draft<Clip>; track: Draft<Track> }>();
    for (const track of sequence.tracks)
      for (const clip of track.clips) known.set(clip.id, { clip, track });
    const named = new Set(tracks.flatMap((t) => t.clips?.map((c) => c.id) ?? []));
    const listed = new Set(tracks.flatMap((t) => (t.clips ? [t.id] : [])));

    const missing = [...known.values()].filter(
      ({ clip, track }) => listed.has(track.id) && !named.has(clip.id),
    );
    if (missing.length > 0 && !allowDelete)
      throw new CommandError(
        "rejected",
        `This would delete ${missing.length === 1 ? "a clip" : `${missing.length} clips`} (${missing
          .slice(0, 10)
          .map((m) => m.clip.id)
          .join(", ")}${missing.length > 10 ? ", …" : ""}); list them, or set allowDelete`,
        "allowDelete",
      );

    // Work every clip out first: they may trade places between tracks.
    const schema = clipSchema();
    const planned = tracks.map((wanted, t) => {
      let track = sequence.tracks.find((x) => x.id === wanted.id);
      if (!track) {
        if (!wanted.kind)
          throw new CommandError("not-found", "A new track needs its `kind`", `tracks[${t}].kind`);
        sequence.tracks.push({
          id: wanted.id,
          kind: wanted.kind,
          name: "",
          locked: false,
          hidden: false,
          muted: false,
          solo: false,
          magnetic: false,
          ...(wanted.captions ? { captions: true as const } : {}),
          clips: [],
        });
        track = sequence.tracks[sequence.tracks.length - 1] as Draft<Track>;
      } else if (wanted.kind && wanted.kind !== track.kind) {
        throw new CommandError("rejected", "A track keeps its kind", `tracks[${t}].kind`);
      }
      if (track.locked)
        throw new CommandError("rejected", "The track is locked", `tracks[${t}].id`);
      const target = track;
      const clips = wanted.clips?.map((state, c) => {
        const where = `tracks[${t}].clips[${c}]`;
        const at = known.get(state.id);
        if (at?.track.locked)
          throw new CommandError("rejected", "The clip is on a locked track", `${where}.id`);
        if (!at && (state.start === undefined || state.duration === undefined))
          throw new CommandError(
            "not-found",
            "No such clip here; a new one needs `start` and `duration`",
            `${where}.id`,
          );
        const merged: Record<string, unknown> = {
          ...(at ? plain(at.clip) : { in: 0 }),
          ...(plain(state) as Record<string, unknown>),
        };
        if (merged["label"] === null) delete merged["label"];
        const start = merged["start"] as number;
        merged["start"] = Math.round(start / frame) * frame;
        merged["duration"] =
          Math.round((start + (merged["duration"] as number)) / frame) * frame -
          (merged["start"] as number);
        const parsed = schema.safeParse(merged);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          throw new CommandError(
            "rejected",
            issue?.message ?? "Invalid clip",
            [where, formatPath(issue?.path ?? [])].filter(Boolean).join("."),
          );
        }
        const clip = parsed.data as Draft<Clip>;
        if (clip.media !== undefined) {
          const media = project.media.find((m) => m.id === clip.media);
          if (!media)
            throw new CommandError("not-found", `No media ${clip.media}`, `${where}.media`);
          if (!(
            (target.kind === "video" && media.video) ||
            (target.kind === "audio" && media.audio)
          ))
            throw new CommandError(
              "rejected",
              `cannot go on a ${target.kind} track`,
              `${where}.media`,
            );
        }
        return clip;
      });
      return { track, wanted, clips };
    });

    const clipsById = new Map([...known].map(([key, at]) => [key, at.clip]));
    // A clip that moves leaves a track that may not be listed itself.
    for (const track of sequence.tracks) {
      if (listed.has(track.id)) continue;
      const staying = track.clips.filter((c) => !named.has(c.id));
      if (staying.length !== track.clips.length) track.clips = staying;
      pack(track);
    }
    for (const { track, wanted, clips } of planned) {
      for (const key of ["name", "hidden", "muted", "solo", "magnetic"] as const)
        if (wanted[key] !== undefined && wanted[key] !== track[key])
          (track as Record<string, unknown>)[key] = wanted[key];
      if (clips) {
        clips.sort((a, b) => a.start - b.start);
        // Packed before they are compared, so a clip that ends up where it was counts as the same.
        pack({ ...track, clips });
        setClips(track, clips, clipsById);
      } else pack(track);
    }
    const problem = checkTimeline({ sequences: [sequence], media: project.media } as Project)[0];
    if (problem) throw new CommandError("rejected", `The state breaks a rule: ${problem}`);
  },
});

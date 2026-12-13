// Shadow sequences (S16.2, decision 0062): a hidden copy of one sequence to work in. It is never in
// the project: it is a second store over the same document, where the same commands edit the same
// sequence under the same id. So nothing that reads the project (export, the cover, the list of
// compounds, font and media use, saving) can meet it, and the project's undo history knows
// nothing of it until the person accepts, which is one command:
//
// - `sequence.replace` gives the sequence the copy's content. Refused when the sequence has changed
//   since the copy was taken, so nobody's edit is lost.
// - `sequence.insert` puts the copy, under new ids, on a new track as a compound clip.
//
// Discarding is dropping the object.

import type { Draft } from "immer";
import { CommandError, defineCommand, failure, type Command, type Failure } from "./commands";
import { pinPack } from "./effect-commands";
import { createId } from "./ids";
import { Id, nestingProblem, PackRef, sequenceSchema, type Project, type Sequence } from "./schema";
import { ProjectStore, type BatchOptions, type BatchResult, type DispatchResult } from "./store";
import { reconcileSequence, sameJson } from "./target-state";
import { flicksPerFrame } from "./time";
import { sequenceDuration } from "./timeline";
import { z } from "./zod";

/** What comes with a sequence from its copy: compounds made there, and the packs it pins. */
const Along = {
  /** The whole sequence, as stored; checked against the schema when the command runs. */
  value: z.record(z.string(), z.unknown()),
  /** Sequences made in the copy (new compound clips). */
  added: z.array(z.record(z.string(), z.unknown())).default([]),
  packs: z.array(PackRef).default([]),
};

function parseSequence(value: unknown, path: string): Sequence {
  const parsed = sequenceSchema().safeParse(value);
  if (parsed.success) return parsed.data;
  throw new CommandError("rejected", parsed.error.issues[0]?.message ?? "Invalid", path);
}

/** Refuses what the project no longer has, in words, before the whole-project check would. */
function bringAlong(
  project: Draft<Project>,
  sequences: readonly Sequence[],
  added: readonly Sequence[],
  packs: readonly z.output<typeof PackRef>[],
): void {
  const media = new Set(project.media.map((m) => m.id));
  const known = new Set([...project.sequences.map((s) => s.id), ...added.map((s) => s.id)]);
  for (const sequence of [...sequences, ...added])
    for (const track of sequence.tracks)
      for (const clip of track.clips)
        if (
          (clip.media !== undefined && !media.has(clip.media)) ||
          (clip.sequence !== undefined && !known.has(clip.sequence))
        )
          throw new CommandError(
            "rejected",
            "It uses media or a compound clip that is no longer in the project",
          );
  for (const pack of packs) pinPack(project, pack.id, pack.version, pack.hash);
  for (const sequence of added) project.sequences.push(sequence as Draft<Sequence>);
}

const compoundUsed = (project: Draft<Project>, id: string) =>
  project.sequences.some((s) => s.tracks.some((t) => t.clips.some((c) => c.sequence === id)));

export const ReplaceSequence = defineCommand({
  type: "sequence.replace",
  payload: z.strictObject({
    sequence: Id,
    ...Along,
    /** Compounds' sequences the copy did away with; each goes unless another clip uses it. */
    dropped: z.array(Id).default([]),
  }),
  label: () => "Accept a suggestion",
  apply: (project, { sequence: id, value, added, packs, dropped }) => {
    const target = project.sequences.find((s) => s.id === id);
    if (!target) throw new CommandError("not-found", `No sequence ${id}`, "sequence");
    const next = parseSequence({ ...value, id }, "value");
    bringAlong(
      project,
      [next],
      added.map((s, i) => parseSequence(s, `added[${i}]`)),
      packs,
    );
    reconcileSequence(target, next);
    for (const gone of dropped)
      if (gone !== id && !compoundUsed(project, gone))
        project.sequences = project.sequences.filter((s) => s.id !== gone);
  },
});

export const InsertSequence = defineCommand({
  type: "sequence.insert",
  payload: z.strictObject({
    /** The sequence it goes into, and when. */
    into: Id,
    at: z.int().min(0),
    ...Along,
    /** Ids of the new track and of the compound clip on it. */
    track: Id,
    clip: Id,
  }),
  label: () => "Insert a suggestion",
  apply: (project, { into, at, value, added, packs, track, clip }) => {
    const parent = project.sequences.find((s) => s.id === into);
    if (!parent) throw new CommandError("not-found", `No sequence ${into}`, "into");
    const inserted = parseSequence(value, "value");
    const frame = flicksPerFrame(parent.fps);
    const duration = Math.ceil(sequenceDuration(inserted) / frame) * frame;
    if (duration === 0) throw new CommandError("rejected", "The suggestion is empty", "value");
    bringAlong(
      project,
      [],
      [...added.map((s, i) => parseSequence(s, `added[${i}]`)), inserted],
      packs,
    );
    // On top of everything the timeline draws pictures from.
    parent.tracks.push({
      id: track,
      kind: "video",
      name: "",
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      magnetic: false,
      clips: [
        {
          id: clip,
          sequence: inserted.id,
          start: Math.round(at / frame) * frame,
          duration,
          in: 0,
          speed: 1,
          enabled: true,
          components: [],
        },
      ],
    });
    if (nestingProblem(project.sequences))
      throw new CommandError("rejected", "would nest compound clips more than 8 levels deep");
  },
});

/**
 * Commands that only accept a suggestion. They take a whole sequence, so they would step around
 * the rule that deleting clips must be said: automation is not offered them.
 */
export const ACCEPT_COMMANDS: readonly string[] = ["sequence.replace", "sequence.insert"];

/** A copy under new ids: the sequence, its tracks, clips, markers, guides and link groups. */
function withNewIds(sequence: Sequence): Sequence {
  const ids = new Map<string, string>();
  const renew = (id: unknown) => {
    if (typeof id === "string" && !ids.has(id)) ids.set(id, createId());
  };
  renew(sequence.id);
  for (const item of [...sequence.markers, ...sequence.guides]) renew(item.id);
  for (const track of sequence.tracks) {
    renew(track.id);
    for (const clip of track.clips) {
      renew(clip.id);
      for (const c of clip.components as { type: string; group?: unknown }[])
        if (c.type === "link") renew(c.group);
    }
  }
  // Ids are random 16-character strings, so a string that equals one is a reference to it.
  return JSON.parse(JSON.stringify(sequence), (_key, value: unknown) =>
    typeof value === "string" ? (ids.get(value) ?? value) : value,
  ) as Sequence;
}

/** What a suggestion does to the sequence, counted for the person who decides. */
export interface DraftSummary {
  added: number;
  removed: number;
  changed: number;
  /** Tracks added, removed, reordered or set otherwise. */
  tracks: number;
  /** Something else of the sequence differs: its size, background, markers, master… */
  settings: boolean;
  /** The sequence's length before and after. */
  before: number;
  after: number;
}

export class SequenceDraft {
  /** The copy's own store: the same document, where only this sequence may change. */
  readonly store: ProjectStore;
  private readonly original: Sequence;

  constructor(
    private readonly opened: Project,
    readonly sequence: string,
  ) {
    const original = opened.sequences.find((s) => s.id === sequence);
    if (!original) throw new Error(`No sequence ${sequence}`);
    this.original = original;
    this.store = new ProjectStore(opened);
  }

  get project(): Project {
    return this.store.project;
  }

  private get value(): Sequence {
    return this.store.project.sequences.find((s) => s.id === this.sequence) ?? this.original;
  }

  /** Edits the copy: all of the commands or none. Refused when they reach outside the sequence. */
  batch(commands: readonly Command[], options: BatchOptions = {}): BatchResult {
    return this.store.batch(commands, {
      ...options,
      check: (_before, after) => this.outside(after),
    });
  }

  private outside(after: Project): Failure | null {
    const no = (what: string) =>
      failure("rejected", `A suggestion changes only its own sequence, not ${what}`);
    const was = this.opened;
    for (const key of ["name", "media", "luts", "fonts"] as const)
      if (!sameJson(was[key], after[key])) return no(key === "name" ? "the project's name" : key);
    if (!after.sequences.some((s) => s.id === this.sequence)) return no("whether it is there");
    for (const sequence of was.sequences) {
      if (sequence.id === this.sequence) continue;
      const now = after.sequences.find((s) => s.id === sequence.id);
      if (now && now !== sequence && !sameJson(now, sequence)) return no(`"${sequence.name}"`);
    }
    return null;
  }

  /** True when the copy differs from the sequence it was taken from. */
  get changed(): boolean {
    return this.value !== this.original && !sameJson(this.value, this.original);
  }

  /** True when the project's own sequence has changed since: replacing it would lose that. */
  stale(project: Project): boolean {
    const now = project.sequences.find((s) => s.id === this.sequence);
    return now !== this.original && (!now || !sameJson(now, this.original));
  }

  summary(): DraftSummary {
    const clips = (s: Sequence) =>
      new Map(
        s.tracks.flatMap((t) => t.clips.map((c) => [c.id, { clip: c, track: t.id }] as const)),
      );
    const before = clips(this.original);
    const after = clips(this.value);
    const bare = (s: Sequence) => s.tracks.map((t) => ({ ...t, clips: [] }));
    const tracks = new Map(bare(this.original).map((t) => [t.id, t]));
    const now = bare(this.value);
    const kept = now.filter((t) => tracks.has(t.id));
    const order = [...tracks.keys()].filter((id) => kept.some((t) => t.id === id));
    return {
      added: [...after.keys()].filter((id) => !before.has(id)).length,
      removed: [...before.keys()].filter((id) => !after.has(id)).length,
      changed: [...after].filter(([id, at]) => {
        const old = before.get(id);
        return old !== undefined && (old.track !== at.track || !sameJson(old.clip, at.clip));
      }).length,
      tracks:
        now.length -
        kept.length +
        (tracks.size - kept.length) +
        kept.filter((t, i) => t.id !== order[i] || !sameJson(t, tracks.get(t.id))).length,
      settings: !sameJson({ ...this.original, tracks: [] }, { ...this.value, tracks: [] }),
      before: sequenceDuration(this.original),
      after: sequenceDuration(this.value),
    };
  }

  private along() {
    const had = new Set(this.opened.sequences.map((s) => s.id));
    const pinned = new Set(this.opened.packs.map((p) => `${p.id}@${p.version}`));
    return {
      added: this.project.sequences.filter((s) => !had.has(s.id)),
      packs: this.project.packs.filter((p) => !pinned.has(`${p.id}@${p.version}`)),
    };
  }

  /** Accepts the copy in the sequence's place: one undo step in `store`. */
  replace(store: ProjectStore): DispatchResult {
    if (this.stale(store.committed))
      return {
        ok: false,
        revision: store.revision,
        error: failure("conflict", "The sequence has changed since this suggestion was started"),
      };
    const has = new Set(this.project.sequences.map((s) => s.id));
    return store.dispatch({
      type: "sequence.replace",
      payload: {
        sequence: this.sequence,
        value: this.value,
        ...this.along(),
        dropped: this.opened.sequences.map((s) => s.id).filter((id) => !has.has(id)),
      },
    });
  }

  /** Accepts the copy as a compound clip on a new track of `into` at `at`: one undo step. */
  insert(
    store: ProjectStore,
    into: string,
    at: number,
    name = this.value.name,
  ): DispatchResult & { clip?: string } {
    const clip = createId();
    const result = store.dispatch({
      type: "sequence.insert",
      payload: {
        into,
        at: Math.max(0, Math.round(at)),
        value: { ...withNewIds(this.value), name },
        ...this.along(),
        track: createId(),
        clip,
      },
    });
    return result.ok ? { ...result, clip } : result;
  }
}

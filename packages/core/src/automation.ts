// The automation interface (S16.1, decision 0062; spec §5.4): the command contract as requests and
// replies in plain JSON, for scripts and agents outside the app. This file knows nothing of how a
// request arrives (the editor uses a folder the person picked); it takes a request's text, treats
// it as untrusted, and gives back a reply. Every failure is typed and says what to do next.
//
// - Reads answer with the project's `revision`. A write must name the revision it was made
//   against (`expectedRevision`) and is refused with `conflict` when the project has moved on.
// - A write's commands are one edit: all or none, one undo step.
// - A request's id makes a retry safe: the same id gets the first reply again.
// - Commands that stand for a file the app must write first (media, fonts, LUTs) are refused: the
//   interface carries no files in.

import { captionsOf, captionTimeOf, sequenceCaptionPages } from "./captions";
import { commandTypes, failure, getCommand, type Command, type FailureCode } from "./commands";
import { ACCEPT_COMMANDS } from "./draft";
import type { Clip, Project, Sequence } from "./schema";
import type { ProjectStore } from "./store";
import type { Suggestion, Suggestions } from "./suggestions";
import { CURRENT_VERSION } from "./schema";
import { FLICKS_PER_SECOND } from "./time";
import { clipEnd, sequenceDuration } from "./timeline";
import { z } from "./zod";

/** Grows by one when a request or reply changes in a way an older script would not understand. */
export const AUTOMATION_PROTOCOL = 1;

/**
 * What the person allowed: looking only; also making suggestions (S16.2), which change nothing
 * until the person accepts them; or editing the project too.
 */
export type AutomationAccess = "read" | "suggest" | "edit";

/** The longest request text read, in characters, and how deeply it may nest. */
export const MAX_REQUEST_LENGTH = 4 * 1024 * 1024;
const MAX_DEPTH = 64;
/** Commands in one write. */
export const MAX_COMMANDS = 500;
/** The longest note on a suggestion. */
const MAX_NOTE = 300;
/** Pictures in one strip, and the widest picture given. */
export const MAX_STRIP = 24;
export const MAX_PICTURE_WIDTH = 1920;
/** Replies kept for retries with the same id. */
const REPLY_MEMORY = 256;

/** Commands that only make sense in the app (most need a file it writes first), and why. */
const APP_COMMANDS: Readonly<Record<string, string>> = {
  "media.import": "Media is imported in the app: ask the person to add the file to the library.",
  "font.add": "Fonts are added in the app: ask the person to add the font.",
  "font.addFiles": "Fonts are added in the app: ask the person to add the font.",
  "lut.add": "LUTs are added in the app: ask the person to import the LUT.",
  ...Object.fromEntries(
    ACCEPT_COMMANDS.map((type) => [type, "Suggestions are accepted by the person, in the app."]),
  ),
};

export type AutomationErrorCode =
  | FailureCode
  /** The request is not one this version understands (bad JSON, a missing or extra field). */
  | "invalid-request"
  /** The request names another session: automation was turned off and on since. */
  | "wrong-session"
  /** The person did not allow this, or the interface does not offer it. */
  | "not-allowed"
  /** Something went wrong in the app while answering. */
  | "failed";

export interface AutomationError {
  code: AutomationErrorCode;
  message: string;
  path?: string;
  /** In a write: which command failed, counting from 0. */
  command?: number;
  hint: string;
}

export type AutomationReply =
  | { id: string; ok: true; revision: number; result: unknown }
  | { id: string; ok: false; revision: number; error: AutomationError };

/** The app's eyes: draws moments of a sequence and says where the picture was put. */
export interface AutomationEyes {
  /** Draws `times` of `sequence` side by side into one picture, each `width` pixels wide. */
  picture(request: {
    id: string;
    project: Project;
    sequence: string;
    times: readonly number[];
    width: number;
  }): Promise<{ file: string; width: number; height: number; columns: number; rows: number }>;
}

const Id = z.string().regex(/^[0-9a-hjkmnp-tv-z]{16}$/, "must be an id (16 characters)");
const Time = z.int().min(0);
const Revision = z.int().min(0);
/** Looks at (or writes to) the open suggestion instead of the project. */
const OfSuggestion = { suggestion: z.boolean().optional() };
const Commands = z
  .array(z.strictObject({ type: z.string().min(1).max(64), payload: z.unknown() }))
  .min(1)
  .max(MAX_COMMANDS);

const METHODS = {
  capabilities: {
    about:
      "What this version offers: the methods and every command, each with its JSON Schema. With `command`, only that one.",
    params: z.strictObject({ command: z.string().max(64).optional() }),
  },
  summary: {
    about:
      "The project in short: sequences with their tracks and clip counts, media, and which sequence is on screen.",
    params: z.strictObject({ ...OfSuggestion }),
  },
  read: {
    about:
      "The stored project as JSON: all of it, or one sequence, track or clip by id. Its schema is in docs/schema/.",
    params: z.strictObject({ id: Id.optional(), ...OfSuggestion }),
  },
  transcript: {
    about:
      "The words of a sequence with their times on the timeline: its captions, word by word, and its text clips.",
    params: z.strictObject({ sequence: Id.optional(), ...OfSuggestion }),
  },
  frame: {
    about: "Draws one moment of a sequence, as an export would, into a JPEG next to the reply.",
    params: z.strictObject({
      sequence: Id.optional(),
      ...OfSuggestion,
      time: Time,
      width: z.int().min(16).max(MAX_PICTURE_WIDTH).default(640),
    }),
  },
  strip: {
    about: `Draws up to ${MAX_STRIP} moments of a sequence, evenly spaced from \`from\` up to \`to\`, into one JPEG, row by row.`,
    params: z.strictObject({
      sequence: Id.optional(),
      ...OfSuggestion,
      from: Time.optional(),
      to: Time.optional(),
      count: z.int().min(1).max(MAX_STRIP).default(12),
      width: z.int().min(16).max(480).default(240),
    }),
  },
  suggest: {
    about:
      "Starts a suggestion: a hidden copy of a sequence to work in with `suggestion: true`. The project does not change. One at a time.",
    params: z.strictObject({ sequence: Id.optional() }),
  },
  propose: {
    about:
      "Hands the suggestion to the person, who looks at it and accepts or discards it. It cannot be changed after this. `note` says what it does. `summary` says what became of it.",
    params: z.strictObject({ note: z.string().trim().min(1).max(MAX_NOTE) }),
  },
  withdraw: {
    about: "Throws the suggestion away.",
    params: z.strictObject({}),
  },
  write: {
    about:
      "Applies commands as one edit: all or none, one undo step. `expectedRevision` is the revision the edit was made against. `dryRun` only says what would change. With `suggestion: true` it changes the suggestion, whose revisions are its own. To say how tracks should end up instead of the steps, use the command `sequence.setState`.",
    params: z.strictObject({
      ...OfSuggestion,
      commands: Commands,
      expectedRevision: Revision,
      label: z.string().min(1).max(80).optional(),
      dryRun: z.boolean().optional(),
    }),
  },
} as const;

export type AutomationMethod = keyof typeof METHODS;
/** The methods that can change the project. */
const WRITES: ReadonlySet<AutomationMethod> = new Set(["write"]);
/** The methods that need leave to make suggestions. */
const SUGGESTS: ReadonlySet<AutomationMethod> = new Set(["suggest", "propose", "withdraw"]);

const Envelope = z.strictObject({
  session: z.string().max(64),
  method: z.string().max(32),
  params: z.record(z.string(), z.unknown()).default({}),
});

const HINTS: Record<
  "invalid-request" | "wrong-session" | "not-allowed" | "failed" | "not-found",
  string
> = {
  "invalid-request": "Fix the request at `path`; `capabilities` describes every method.",
  "wrong-session": "Read session.json again: automation was turned off and on since.",
  "not-allowed": "Ask the person to allow it in the app, or do it there.",
  failed: "Try again; if it keeps failing, report it with the request.",
  "not-found": "Read the project again; the target may have been removed.",
};

/** Thrown while answering; becomes the reply's error. */
class Refusal extends Error {
  constructor(readonly error: AutomationError) {
    super(error.message);
  }
}
const refuse = (code: keyof typeof HINTS, message: string, path?: string): never => {
  throw new Refusal({
    code,
    message,
    ...(path === undefined ? {} : { path }),
    hint: HINTS[code],
  });
};

const jsonSchema = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });

const aboutCommand = (type: string) => {
  const definition = getCommand(type);
  return definition && !APP_COMMANDS[type]
    ? { type, payload: jsonSchema(definition.payload) }
    : null;
};

/** The published description of the interface, generated from the code that runs it. */
export function automationCapabilities(only?: string): unknown {
  if (only !== undefined) {
    const command = aboutCommand(only);
    if (!command) return refuse("not-found", `No command "${only}" is offered`, "params.command");
    return { protocol: AUTOMATION_PROTOCOL, commands: [command] };
  }
  return {
    protocol: AUTOMATION_PROTOCOL,
    projectSchemaVersion: CURRENT_VERSION,
    time: `Times are whole flicks: ${FLICKS_PER_SECOND} to a second.`,
    ids: "New things take ids the caller makes: 16 random characters of 0123456789abcdefghjkmnpqrstvwxyz.",
    limits: { commands: MAX_COMMANDS, requestCharacters: MAX_REQUEST_LENGTH, strip: MAX_STRIP },
    methods: Object.entries(METHODS).map(([name, { about, params }]) => ({
      name,
      about,
      writes: WRITES.has(name as AutomationMethod),
      params: jsonSchema(params),
    })),
    commands: commandTypes()
      .map(aboutCommand)
      .filter((c) => c !== null)
      .sort((a, b) => a.type.localeCompare(b.type)),
  };
}

/** Why a parsed document is refused outright: nested too deep, or a key that names a prototype. */
function shapeProblem(value: unknown): string | null {
  const stack: [unknown, number][] = [[value, 0]];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [item, depth] = next;
    if (typeof item !== "object" || item === null) continue;
    if (depth >= MAX_DEPTH) return `nests more than ${MAX_DEPTH} deep`;
    for (const key of Object.keys(item)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype")
        return `uses the name "${key}"`;
      stack.push([(item as Record<string, unknown>)[key], depth + 1]);
    }
  }
  return null;
}

const pathOf = (path: readonly PropertyKey[], under = "") =>
  [under, ...path.map(String)].filter(Boolean).join(".");

/** What a clip is, in a word, for the summary. */
function clipKind(clip: Clip): string {
  if (clip.media) return "media";
  if (clip.sequence) return "compound";
  if (clip.sticker) return "sticker";
  const types = clip.components.map((c) => (c as { type: string }).type);
  return (
    ["text", "captions", "camera", "null", "shape", "generator"].find((type) =>
      types.includes(type),
    ) ?? "adjustment"
  );
}

export interface AutomationHostOptions {
  store: ProjectStore;
  /** This session's secret-free name: requests from an earlier session are refused. */
  session: string;
  access: AutomationAccess;
  eyes: AutomationEyes;
  /** The open project's suggestion (S16.2), which the person decides on. */
  suggestions: Suggestions;
  /** The sequence the person has open. */
  onScreen?: () => string | null;
}

/** Answers one project's automation requests, one at a time, in the order they are given. */
export class AutomationHost {
  private readonly replies = new Map<string, AutomationReply>();
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  /** Requests answered, and edits applied, since automation was turned on. */
  answered = 0;
  edits = 0;

  constructor(private readonly options: AutomationHostOptions) {}

  /** From now on every request is refused, the ones waiting included. */
  close(): void {
    this.closed = true;
  }

  handle(id: string, text: string): Promise<AutomationReply> {
    const reply = this.queue.then(() => this.answer(id, text));
    this.queue = reply.catch(() => undefined);
    return reply;
  }

  private async answer(id: string, text: string): Promise<AutomationReply> {
    const earlier = this.replies.get(id);
    if (earlier) return earlier;
    let reply: AutomationReply;
    const { store } = this.options;
    try {
      if (this.closed) refuse("not-allowed", "Automation was turned off");
      const result = await this.run(id, text);
      // A picture can take a while: what was drawn is of the revision it began with.
      reply = { id, ok: true, revision: result.revision, result: result.value };
    } catch (error) {
      reply = {
        id,
        ok: false,
        revision: store.revision,
        error:
          error instanceof Refusal
            ? error.error
            : {
                code: "failed",
                message: error instanceof Error ? error.message : String(error),
                hint: HINTS.failed,
              },
      };
    }
    this.answered++;
    this.replies.set(id, reply);
    if (this.replies.size > REPLY_MEMORY) {
      const oldest = this.replies.keys().next().value;
      if (oldest !== undefined) this.replies.delete(oldest);
    }
    return reply;
  }

  private async run(id: string, text: string): Promise<{ revision: number; value: unknown }> {
    if (text.length > MAX_REQUEST_LENGTH)
      refuse("invalid-request", `The request is longer than ${MAX_REQUEST_LENGTH} characters`);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      refuse("invalid-request", "The request is not JSON");
    }
    const shape = shapeProblem(raw);
    if (shape) refuse("invalid-request", `The request ${shape}`);
    const envelope = Envelope.safeParse(raw);
    if (!envelope.success) {
      const issue = envelope.error.issues[0];
      return refuse("invalid-request", issue?.message ?? "Invalid", pathOf(issue?.path ?? []));
    }
    const { session, method, params } = envelope.data;
    if (session !== this.options.session)
      refuse("wrong-session", "This request is not for the automation session running now");
    if (!Object.hasOwn(METHODS, method))
      return refuse("invalid-request", `No method "${method}"`, "method");
    const name = method as AutomationMethod;
    const parsed = METHODS[name].params.safeParse(params);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return refuse(
        "invalid-request",
        issue?.message ?? "Invalid",
        pathOf(issue?.path ?? [], "params"),
      );
    }
    const { access, store, suggestions } = this.options;
    const ofSuggestion =
      SUGGESTS.has(name) || (parsed.data as { suggestion?: boolean }).suggestion === true;
    if ((WRITES.has(name) || SUGGESTS.has(name)) && access === "read")
      refuse("not-allowed", "The person allowed looking at the project, not editing it");
    if (WRITES.has(name) && !ofSuggestion && access === "suggest")
      refuse(
        "not-allowed",
        "The person allowed suggestions, not edits: start one with `suggest`, then write with `suggestion: true`",
      );
    if (ofSuggestion && name !== "suggest" && !suggestions.current)
      refuse("not-found", "There is no suggestion: start one with `suggest`");
    const target = () => (ofSuggestion && suggestions.current?.draft.store) || store;
    const project = target().committed;
    const value = await this.call(id, name, parsed.data, project, ofSuggestion);
    const moved = WRITES.has(name) || SUGGESTS.has(name);
    return { revision: moved ? target().revision : project.revision, value };
  }

  private call(
    id: string,
    method: AutomationMethod,
    params: unknown,
    project: Project,
    ofSuggestion: boolean,
  ): unknown {
    type P<M extends AutomationMethod> = z.output<(typeof METHODS)[M]["params"]>;
    switch (method) {
      case "capabilities":
        return automationCapabilities((params as P<"capabilities">).command);
      case "summary":
        return this.summary(project);
      case "read":
        return readPart(project, (params as P<"read">).id);
      case "transcript":
        return transcript(this.sequence(project, (params as P<"transcript">).sequence));
      case "frame": {
        const { sequence, time, width } = params as P<"frame">;
        return this.picture(id, project, sequence, [time], width);
      }
      case "strip": {
        const { sequence: wanted, from = 0, to, count, width } = params as P<"strip">;
        const sequence = this.sequence(project, wanted);
        const end = to ?? sequenceDuration(sequence);
        if (end <= from) return refuse("invalid-request", "`to` must be after `from`", "params.to");
        const times = Array.from({ length: count }, (_, i) =>
          Math.floor(from + ((end - from) * i) / count),
        );
        return this.picture(id, project, sequence.id, times, width);
      }
      case "suggest": {
        const sequence = this.sequence(project, (params as P<"suggest">).sequence);
        if (!this.options.suggestions.open(sequence.id))
          return refuse("not-allowed", "There is a suggestion already: one at a time");
        return { sequence: sequence.id };
      }
      case "propose": {
        const { draft } = this.working();
        if (!draft.changed)
          return refuse("invalid-request", "The suggestion is the same as the sequence");
        this.options.suggestions.propose((params as P<"propose">).note);
        return { changes: draft.summary() };
      }
      case "withdraw":
        this.options.suggestions.drop("withdrawn");
        return {};
      case "write":
        return this.write(params as P<"write">, ofSuggestion ? this.working() : null);
    }
  }

  /** The suggestion while it may still be changed. */
  private working(): Suggestion {
    const { current } = this.options.suggestions;
    if (!current) return refuse("not-found", "There is no suggestion");
    if (current.proposed)
      return refuse("not-allowed", "The suggestion is with the person now; it cannot be changed");
    return current;
  }

  private sequence(project: Project, id?: string): Sequence {
    const { current } = this.options.suggestions;
    const shown =
      current && project === current.draft.project
        ? current.draft.sequence
        : this.options.onScreen?.();
    const wanted = id ?? shown ?? project.sequences[0]?.id;
    const found = project.sequences.find((s) => s.id === wanted);
    return found ?? refuse("not-found", `No sequence ${wanted ?? ""}`, "params.sequence");
  }

  private async picture(
    id: string,
    project: Project,
    wanted: string | undefined,
    times: readonly number[],
    width: number,
  ): Promise<unknown> {
    const sequence = this.sequence(project, wanted);
    const drawn = await this.options.eyes.picture({
      id,
      project,
      sequence: sequence.id,
      times,
      width,
    });
    return { sequence: sequence.id, times, ...drawn };
  }

  private write(
    params: {
      commands: { type: string; payload?: unknown }[];
      expectedRevision: number;
      label?: string | undefined;
      dryRun?: boolean | undefined;
    },
    suggestion: Suggestion | null,
  ): unknown {
    const commands = checkedCommands(params.commands);
    const result = (suggestion?.draft ?? this.options.store).batch(commands, {
      expectedRevision: params.expectedRevision,
      dryRun: params.dryRun === true,
      ...(params.label === undefined ? {} : { label: params.label }),
    });
    if (!result.ok)
      throw new Refusal({
        ...result.error,
        ...(result.command === undefined ? {} : { command: result.command }),
      });
    if (!result.dryRun && !suggestion) this.edits++;
    return { changes: result.changes, dryRun: result.dryRun };
  }

  private summary(project: Project): unknown {
    const uses = new Map<string, number>();
    for (const sequence of project.sequences)
      for (const track of sequence.tracks)
        for (const clip of track.clips)
          if (clip.media) uses.set(clip.media, (uses.get(clip.media) ?? 0) + 1);
    const { current, outcome } = this.options.suggestions;
    return {
      name: project.name,
      onScreen: this.options.onScreen?.() ?? project.sequences[0]?.id ?? null,
      suggestion: current
        ? {
            state: current.proposed ? "proposed" : "working",
            sequence: current.draft.sequence,
            revision: current.draft.store.revision,
            // The project's sequence has changed since: it can be inserted, not put in its place.
            outdated: current.draft.stale(project),
            changes: current.draft.summary(),
          }
        : null,
      lastSuggestion: outcome,
      sequences: project.sequences.map((s) => ({
        id: s.id,
        name: s.name,
        size: [s.width, s.height],
        fps: s.fps,
        duration: sequenceDuration(s),
        markers: s.markers.map((m) => ({ id: m.id, t: m.t, name: m.name, note: m.note })),
        // Bottom first, as they are stored; clips in time order.
        tracks: s.tracks.map((track) => ({
          id: track.id,
          kind: track.captions ? "captions" : track.kind,
          name: track.name,
          locked: track.locked,
          hidden: track.hidden,
          muted: track.muted,
          magnetic: track.magnetic,
          clips: track.clips.map((clip) => ({
            id: clip.id,
            kind: clipKind(clip),
            ...(clip.media ? { media: clip.media } : {}),
            start: clip.start,
            end: clipEnd(clip),
          })),
        })),
      })),
      media: project.media.map((m) => ({
        id: m.id,
        name: m.name,
        duration: m.duration,
        ...(m.video ? { size: [m.video.width, m.video.height], fps: m.video.fps } : {}),
        sound: m.audio !== undefined,
        uses: uses.get(m.id) ?? 0,
      })),
    };
  }
}

/** Commands as the store takes them; one that needs a file in the project folder is refused. */
export function checkedCommands(
  commands: readonly { type: string; payload?: unknown }[],
): Command[] {
  return commands.map(({ type, payload }, i) => {
    const why = APP_COMMANDS[type];
    if (why)
      throw new Refusal({
        ...failure("rejected", `"${type}" is not offered to automation`, `commands.${i}.type`),
        code: "not-allowed",
        command: i,
        hint: why,
      });
    return { type, payload };
  });
}

function readPart(project: Project, id?: string): unknown {
  if (id === undefined) return { kind: "project", value: project };
  for (const sequence of project.sequences) {
    if (sequence.id === id) return { kind: "sequence", value: sequence };
    for (const track of sequence.tracks) {
      if (track.id === id) return { kind: "track", sequence: sequence.id, value: track };
      const clip = track.clips.find((c) => c.id === id);
      if (clip) return { kind: "clip", sequence: sequence.id, track: track.id, value: clip };
    }
  }
  const media = project.media.find((m) => m.id === id);
  if (media) return { kind: "media", value: media };
  return refuse("not-found", `Nothing in the project has the id ${id}`, "params.id");
}

function transcript(sequence: Sequence): unknown {
  const clips = new Map(sequence.tracks.flatMap((t) => t.clips.map((c) => [c.id, c] as const)));
  return {
    sequence: sequence.id,
    captions: sequenceCaptionPages(sequence).map(({ clip: id, start, end, page }) => {
      const clip = clips.get(id);
      const words = (clip && captionsOf(clip)?.words.slice(page.from, page.to)) ?? [];
      return {
        clip: id,
        start,
        end,
        text: words.map((w) => w.text).join(" "),
        // Each word's start on the timeline.
        words: clip ? words.map((w) => [Math.round(captionTimeOf(clip, w.start)), w.text]) : [],
      };
    }),
    texts: sequence.tracks
      .flatMap((track) => (track.kind === "text" && !track.captions ? track.clips : []))
      .map((clip) => ({
        clip: clip.id,
        start: clip.start,
        end: clipEnd(clip),
        text: String(
          (clip.components as { type: string; content?: unknown }[]).find((c) => c.type === "text")
            ?.content ?? "",
        ),
      })),
  };
}

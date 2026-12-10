// Caption commands (S4.6): caption tracks and clips, and every edit of their words. Each is one
// undo step. Moving, trimming, splitting and deleting caption clips are the ordinary clip
// commands; a caption clip linked to its source clip follows it through them (captions.ts).
//
// Words are named by index into the clip's `words`; pages by their word range [from, to), as
// `pagesOf` gives them. Text edits re-align the old timing to the new words (caption-align.ts):
// no edit discards timing, and none touches `original`.

import type { Draft } from "immer";
import { z } from "./zod";
import { replaceWords, realign, searchPattern } from "./caption-align";
import {
  CaptionPaging,
  CaptionWord,
  OriginalWord,
  DEFAULT_PAGING,
  captionsOf,
  isCaptionTrack,
  pagesOf,
  pageText,
  paginate,
  withBreak,
  wordOrderProblem,
  type CaptionsComponent,
  type CaptionWordValue,
  type CaptionPagingValue,
} from "./captions";
import {
  CaptionLook,
  CaptionPlacementPatch,
  CaptionStyleRef,
  type CaptionStyleRefValue,
} from "./caption-style";
import { CommandError, defineCommand } from "./commands";
import { dropUnusedPack, pinPack } from "./effect-commands";
import { Flicks, Id, type Clip, type Project } from "./schema";
import { mergeStyle, patchPaths } from "./text";
import { StylePatch } from "./text-schema";
import { AddClips } from "./timeline-commands";

type DProject = Draft<Project>;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function locateClip(project: DProject, id: string) {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip) return { sequence, track, clip };
    }
  throw new CommandError("not-found", `No clip ${id}`, "clip");
}

/** A caption clip's words component, on an unlocked track. */
function captionClip(project: DProject, id: string, path = "clip") {
  const found = locateClip(project, id);
  const captions = captionsOf(found.clip) as Draft<CaptionsComponent> | undefined;
  if (!captions) throw new CommandError("rejected", `Clip ${id} is not a caption clip`, path);
  if (found.track.locked)
    throw new CommandError("rejected", `Track ${found.track.id} is locked`, path);
  return { ...found, captions };
}

/** Replaces a component's words, refusing a list out of order (a bug in the caller's indices). */
function setWords(captions: Draft<CaptionsComponent>, words: CaptionWordValue[]): void {
  const problem = wordOrderProblem(words);
  if (problem)
    throw new CommandError("rejected", `Word ${problem.index} ${problem.message}`, "words");
  captions.words = words;
}

/** Checks [from, to) is one or more whole words of the list. */
function range(words: readonly unknown[], from: number, to: number): void {
  if (from < 0 || to > words.length || from >= to)
    throw new CommandError("rejected", `No words [${from}, ${to}) in the clip`, "from");
}

const WordIndex = z.int().min(0);

// --- tracks and clips ---

/** Adds a caption track: a text track flagged `captions`. */
export const AddCaptionTrack = defineCommand({
  type: "captions.addTrack",
  payload: z.strictObject({
    sequence: Id,
    id: Id,
    /** Position in the track list; the end (top) when left out. */
    index: z.int().min(0).optional(),
    name: z.string().default("Captions"),
  }),
  label: () => "Add caption track",
  apply: (project, { sequence: sequenceId, id, index, name }) => {
    const sequence = project.sequences.find((s) => s.id === sequenceId);
    if (!sequence) throw new CommandError("not-found", `No sequence ${sequenceId}`, "sequence");
    const at = Math.min(index ?? sequence.tracks.length, sequence.tracks.length);
    sequence.tracks.splice(at, 0, {
      id,
      kind: "text",
      name,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      magnetic: false,
      captions: true,
      clips: [],
    });
  },
});

/**
 * Adds a caption clip. Words are in the clip's source time (`in` is the source time at its start;
 * it defaults to `start`, so the words' times are timeline times). With `link`, the clip joins the
 * source clip's link group (or a new group `link.group` when it has none), so it follows that clip
 * through moves, trims, splits and deletes; give it the source clip's `start`, `in` and `speed`.
 * `original` defaults to the words as given.
 */
export const AddCaptions = defineCommand({
  type: "captions.add",
  payload: z.strictObject({
    track: Id,
    id: Id,
    start: Flicks,
    duration: z.int().positive(),
    in: Flicks.optional(),
    speed: z.number().positive().default(1),
    words: z.array(CaptionWord),
    original: z.array(OriginalWord).optional(),
    paging: CaptionPaging.optional(),
    language: z.string().min(2).max(35).optional(),
    /** Breaks the words into pages with `paging` (else the breaks given are kept). */
    paginate: z.boolean().default(false),
    link: z.strictObject({ clip: Id, group: Id }).optional(),
  }),
  label: () => "Add captions",
  apply: (project, payload) => {
    const { track: trackId, words: given, link } = payload;
    const located = project.sequences.flatMap((s) => s.tracks).find((t) => t.id === trackId);
    if (!located) throw new CommandError("not-found", `No track ${trackId}`, "track");
    if (!isCaptionTrack(located))
      throw new CommandError("rejected", "Captions go on a caption track", "track");
    const paging = payload.paging ?? { ...DEFAULT_PAGING };
    let words = given.map((w) => ({ ...w }));
    if (payload.paginate) {
      const breaks = paginate(words, paging);
      words = words.map((w, i) => withBreak(w, breaks[i]));
    }
    if (words[0]?.br) delete words[0].br;
    const problem = wordOrderProblem(words);
    if (problem)
      throw new CommandError("rejected", `Word ${problem.index} ${problem.message}`, "words");
    const component: CaptionsComponent = {
      type: "captions",
      words,
      original: payload.original ?? given.map(({ start, end, text }) => ({ start, end, text })),
      paging,
      ...(payload.language ? { language: payload.language } : {}),
    };
    const components: Record<string, unknown>[] = [component as unknown as Record<string, unknown>];
    let group: string | undefined;
    if (link) {
      const source = locateClip(project, link.clip);
      const own = (source.clip.components as Record<string, unknown>[]).find(
        (c) => c["type"] === "link",
      );
      group = (own?.["group"] as string | undefined) ?? link.group;
      if (!own) (source.clip.components as Record<string, unknown>[]).push({ type: "link", group });
      components.push({ type: "link", group });
    }
    AddClips.apply(
      project,
      AddClips.payload.parse({
        track: trackId,
        clips: [
          {
            id: payload.id,
            start: payload.start,
            duration: payload.duration,
            in: payload.in ?? payload.start,
            speed: payload.speed,
            components,
          },
        ],
      }),
    );
  },
});

// --- pages ---

/** Re-breaks the words of caption clips into lines and pages, with new settings when given. */
export const RepaginateCaptions = defineCommand({
  type: "captions.repaginate",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    paging: CaptionPaging.partial().optional(),
  }),
  label: ({ clips }) => `Re-paginate ${plural(clips.length, "caption clip")}`,
  apply: (project, { clips, paging }) => {
    for (const id of clips) {
      const { captions } = captionClip(project, id, "clips");
      const settings: CaptionPagingValue = { ...captions.paging };
      for (const [key, value] of Object.entries(paging ?? {}))
        if (value !== undefined) (settings as Record<string, unknown>)[key] = value;
      captions.paging = settings;
      const breaks = paginate(captions.words, settings);
      captions.words = captions.words.map((word, i) => withBreak(word, breaks[i]));
    }
  },
});

/**
 * Replaces the words [from, to) (a page, as the editor shows it) with `text`, re-aligning their
 * timing. "\n" starts a new line. Empty text deletes them.
 */
export const EditCaptionText = defineCommand({
  type: "captions.edit",
  payload: z.strictObject({ clip: Id, from: WordIndex, to: WordIndex, text: z.string() }),
  label: ({ text }) => (text.trim() ? "Edit caption" : "Delete caption"),
  apply: (project, { clip, from, to, text }) => {
    const { captions } = captionClip(project, clip);
    range(captions.words, from, to);
    setWords(captions, replaceWords(captions.words, from, to, text));
  },
});

/** Deletes the words [from, to): a page, or several. Their time becomes a gap. */
export const DeleteCaptions = defineCommand({
  type: "captions.delete",
  payload: z.strictObject({ clip: Id, from: WordIndex, to: WordIndex }),
  label: () => "Delete caption",
  apply: (project, { clip, from, to }) => {
    const { captions } = captionClip(project, clip);
    range(captions.words, from, to);
    setWords(captions, replaceWords(captions.words, from, to, ""));
  },
});

/** Starts a new page at a word (inside a page). */
export const SplitCaptionPage = defineCommand({
  type: "captions.split",
  payload: z.strictObject({ clip: Id, word: WordIndex }),
  label: () => "Split caption",
  apply: (project, { clip, word }) => {
    const { captions } = captionClip(project, clip);
    const target = captions.words[word];
    if (!target || word === 0 || target.br === "page")
      throw new CommandError("rejected", "A page already starts there", "word");
    target.br = "page";
  },
});

/** Joins the page starting at `word` to the page before it (on a new line of it). */
export const MergeCaptionPages = defineCommand({
  type: "captions.merge",
  payload: z.strictObject({ clip: Id, word: WordIndex }),
  label: () => "Merge captions",
  apply: (project, { clip, word }) => {
    const { captions } = captionClip(project, clip);
    const target = captions.words[word];
    if (!target || word === 0 || target.br !== "page")
      throw new CommandError("rejected", "No page starts there after another", "word");
    target.br = "line";
  },
});

/**
 * Moves one edge of a word to source time `t`. Dragging the boundary between two touching words
 * moves both (the earlier one's end and the later one's start). Clamped so words never overlap
 * or turn inside out.
 */
export const RetimeCaptionWord = defineCommand({
  type: "captions.retime",
  payload: z.strictObject({
    clip: Id,
    word: WordIndex,
    edge: z.enum(["start", "end"]),
    t: z.int(),
  }),
  label: () => "Retime caption",
  apply: (project, { clip, word, edge, t }) => {
    const { captions } = captionClip(project, clip);
    const words = captions.words;
    const target = words[word];
    if (!target) throw new CommandError("not-found", `No word ${word}`, "word");
    if (edge === "start") {
      const previous = words[word - 1];
      const touching = previous !== undefined && previous.end === target.start;
      const earliest = previous ? (touching ? previous.start : previous.end) : 0;
      const at = Math.min(Math.max(t, earliest), target.end);
      if (touching) previous.end = at;
      target.start = at;
    } else {
      const next = words[word + 1];
      const touching = next !== undefined && next.start === target.end;
      const latest = next ? (touching ? next.end : next.start) : Number.MAX_SAFE_INTEGER;
      const at = Math.max(Math.min(t, latest), target.start);
      if (touching) next.start = at;
      target.end = at;
    }
  },
});

/** Turns emphasis on or off for words. */
export const SetCaptionEmphasis = defineCommand({
  type: "captions.emphasis",
  payload: z.strictObject({
    clip: Id,
    words: z.array(WordIndex).min(1),
    emphasis: z.boolean(),
  }),
  label: ({ emphasis }) => (emphasis ? "Emphasise words" : "Remove emphasis"),
  apply: (project, { clip, words, emphasis }) => {
    const { captions } = captionClip(project, clip);
    for (const index of words) {
      const word = captions.words[index];
      if (!word) throw new CommandError("not-found", `No word ${index}`, "words");
      if (emphasis) word.emphasis = true;
      else delete word.emphasis;
    }
  },
});

/**
 * Sets the caption style (S4.8) of caption clips, or of every caption clip of a sequence ("apply
 * to all captions"), or clears it (`style: null`: the default style). The style's pack is pinned
 * like an effect's (`hash` needed for every pack but `builtin.` ones); a pack nothing uses any
 * more is dropped from the project's list. One undo step.
 */
export const SetCaptionStyle = defineCommand({
  type: "captions.setStyle",
  payload: z
    .strictObject({
      clips: z.array(Id).min(1).optional(),
      /** Every caption clip of this sequence, on unlocked tracks. */
      sequence: Id.optional(),
      style: CaptionStyleRef.nullable(),
      hash: z
        .string()
        .regex(/^sha256-[A-Za-z0-9+/=]+$/, "must be a sha256 content hash")
        .optional(),
    })
    .refine((p) => (p.clips === undefined) !== (p.sequence === undefined), {
      message: "needs either `clips` or `sequence`",
      path: ["clips"],
    }),
  label: ({ style, sequence }) =>
    sequence
      ? style
        ? "Apply the caption style to all captions"
        : "Clear the style of all captions"
      : style
        ? "Set the caption style"
        : "Clear the caption style",
  apply: (project, { clips, sequence, style, hash }) => {
    let ids = clips ?? [];
    if (sequence !== undefined) {
      const found = project.sequences.find((s) => s.id === sequence);
      if (!found) throw new CommandError("not-found", `No sequence ${sequence}`, "sequence");
      ids = found.tracks
        .filter((t) => isCaptionTrack(t) && !t.locked)
        .flatMap((t) => t.clips.map((c) => c.id));
      if (ids.length === 0)
        throw new CommandError("rejected", "The sequence has no captions to style", "sequence");
    }
    if (style) pinPack(project, style.pack, style.version, hash);
    const released = new Set<string>();
    for (const id of ids) {
      const { clip } = captionClip(project, id, "clips");
      const list = clip.components as Record<string, unknown>[];
      const at = list.findIndex((c) => c["type"] === "captionStyle");
      const old = at >= 0 ? (list[at] as { pack: string; version: string }) : undefined;
      if (old) released.add(`${old.pack}@${old.version}`);
      if (at >= 0) list.splice(at, 1);
      if (style) list.push({ type: "captionStyle", ...style });
    }
    for (const key of released) {
      const at = key.lastIndexOf("@");
      dropUnusedPack(project, key.slice(0, at), key.slice(at + 1));
    }
  },
});

/** `patch` without the value at a dotted path, dropping objects the removal leaves empty. */
function withoutPath(patch: Record<string, unknown>, path: string): void {
  const [head = "", ...rest] = path.split(".");
  if (rest.length === 0) {
    Reflect.deleteProperty(patch, head);
    return;
  }
  const inner = patch[head];
  if (inner === null || typeof inner !== "object" || Array.isArray(inner)) return;
  withoutPath(inner as Record<string, unknown>, rest.join("."));
  if (Object.keys(inner).length === 0) Reflect.deleteProperty(patch, head);
}

/**
 * Changes caption clips' own look (`captionLook`, version 17) over their caption style: `style`
 * is merged into the text style changes (font, size, fill, strokes, shadow, glow, box, spacing,
 * alignment, case), `placement` into the placement changes, after `clear` takes paths out
 * ("size", "fill.color", "placement.anchor"): back to the style's. `reset` drops every change.
 * On `clips`, or every caption clip of a `sequence` on unlocked tracks ("apply to all captions").
 * A clip left with no changes loses the component. One undo step.
 */
export const SetCaptionLook = defineCommand({
  type: "captions.setLook",
  payload: z
    .strictObject({
      clips: z.array(Id).min(1).optional(),
      sequence: Id.optional(),
      style: StylePatch.default({}),
      placement: CaptionPlacementPatch.default({}),
      clear: z.array(z.string().min(1)).default([]),
      reset: z.boolean().default(false),
    })
    .refine((p) => (p.clips === undefined) !== (p.sequence === undefined), {
      message: "needs either `clips` or `sequence`",
      path: ["clips"],
    }),
  label: ({ sequence, reset, style, placement }) => {
    // A reset that sets values too is "this look on these captions" (apply to all).
    const sets = patchPaths(style).length > 0 || Object.keys(placement).length > 0;
    if (reset && !sets)
      return sequence ? "Reset the look of all captions" : "Reset the caption look";
    if (reset) return sequence ? "Apply the caption look to all captions" : "Set the caption look";
    return sequence ? "Style all captions" : "Style captions";
  },
  apply: (project, { clips, sequence, style, placement, clear, reset }) => {
    if (
      !reset &&
      patchPaths(style).length === 0 &&
      Object.keys(placement).length === 0 &&
      clear.length === 0
    )
      throw new CommandError("rejected", "The change changes nothing", "style");
    let ids = clips ?? [];
    if (sequence !== undefined) {
      const found = project.sequences.find((s) => s.id === sequence);
      if (!found) throw new CommandError("not-found", `No sequence ${sequence}`, "sequence");
      ids = found.tracks
        .filter((t) => isCaptionTrack(t) && !t.locked)
        .flatMap((t) => t.clips.map((c) => c.id));
      if (ids.length === 0)
        throw new CommandError("rejected", "The sequence has no captions to style", "sequence");
    }
    for (const id of ids) {
      const { clip } = captionClip(project, id, "clips");
      const list = clip.components as Record<string, unknown>[];
      const at = list.findIndex((c) => c["type"] === "captionLook");
      const old =
        at >= 0 && !reset
          ? (list[at] as { style?: object; placement?: object })
          : { style: {}, placement: {} };
      const nextStyle = mergeStyle(
        JSON.parse(JSON.stringify(old.style ?? {})) as Record<string, unknown>,
        style,
      );
      const nextPlacement: Record<string, unknown> = { ...(old.placement ?? {}), ...placement };
      for (const path of clear)
        if (path.startsWith("placement.")) withoutPath(nextPlacement, path.slice(10));
        else withoutPath(nextStyle, path);
      const look = CaptionLook.parse({ style: nextStyle, placement: nextPlacement });
      const empty =
        Object.keys(look.style).length === 0 && Object.keys(look.placement).length === 0;
      if (at >= 0) list.splice(at, 1);
      if (!empty) list.push({ type: "captionLook", ...look });
    }
  },
});

/** A caption clip's style reference, if it names one. */
export function captionStyleOf(clip: Pick<Clip, "components">): CaptionStyleRefValue | undefined {
  const found = (clip.components as Record<string, unknown>[]).find(
    (c) => c["type"] === "captionStyle",
  ) as (CaptionStyleRefValue & { type: string }) | undefined;
  return found ? { pack: found.pack, item: found.item, version: found.version } : undefined;
}

/**
 * Finds and replaces text across caption clips, page by page (so a match may span words); each
 * changed page is re-aligned. One undo step; refused when nothing matches.
 */
export const ReplaceCaptionText = defineCommand({
  type: "captions.replace",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    find: z.string().min(1),
    replace: z.string(),
    matchCase: z.boolean().default(false),
    wholeWords: z.boolean().default(false),
  }),
  label: ({ find }) => `Replace “${find}”`,
  apply: (project, { clips, find, replace, matchCase, wholeWords }) => {
    const pattern = searchPattern(find, { matchCase, wholeWords });
    if (!pattern) throw new CommandError("rejected", "Nothing to find", "find");
    let changed = 0;
    for (const id of clips) {
      const { captions } = captionClip(project, id, "clips");
      const words = captions.words as CaptionWordValue[];
      const out: CaptionWordValue[] = [];
      let touched = false;
      for (const page of pagesOf(words)) {
        const text = pageText(words, page);
        pattern.lastIndex = 0;
        const next = text.replace(pattern, () => replace);
        const old = words.slice(page.from, page.to);
        if (next === text) out.push(...old);
        else {
          touched = true;
          changed++;
          out.push(...realign(old, next, old[0]?.br));
        }
      }
      if (touched) setWords(captions, normaliseFirst(out));
    }
    if (changed === 0)
      throw new CommandError("rejected", `“${find}” is not in the captions`, "find");
  },
});

/** The first word never carries a break. */
function normaliseFirst(words: CaptionWordValue[]): CaptionWordValue[] {
  const first = words[0];
  if (first?.br) words[0] = withBreak(first, undefined);
  return words;
}

/** Text matches of a search, per page, for the editor's search field (no command). */
export function findInCaptions(
  clip: Pick<Clip, "components">,
  find: string,
  options: { matchCase?: boolean; wholeWords?: boolean } = {},
): number[] {
  const captions = captionsOf(clip);
  const pattern = searchPattern(find, options);
  if (!captions || !pattern) return [];
  const pages = pagesOf(captions.words);
  return pages
    .filter((page) => {
      pattern.lastIndex = 0;
      return pattern.test(pageText(captions.words, page));
    })
    .map((page) => page.index);
}

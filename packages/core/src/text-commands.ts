// Text commands (S4.3, S4.5), one undo step each:
// - `text.add` puts a text clip on a text track (overwrite or insert, snapped like any clip add);
// - `text.setContent` changes a text's content, keeping the style of the text that stays;
// - `text.setStyle` styles a range of one text, or the whole of one or more texts (a preset); in
//   record mode (`record`) a whole-text change keys every value it sets that can animate;
// - `text.setAnimation` sets or clears an in, out or loop animation, pinning a pack item's pack.
// The box mode and width are plain fields: `component.setMany` with `component: "text"`. Style
// values are keyed through the keyframe commands by path ("style.size").

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { componentDefaults } from "./components";
import { dropUnusedPack, pinPack } from "./effect-commands";
import { componentOn, keyAt } from "./keyframe-commands";
import { colourToKey, isHexColour, type Key } from "./keyframes";
import { getPath, hasPath } from "./paths";
import { Flicks, Id, type Clip, type Project } from "./schema";
import {
  applyEdit,
  clone,
  diffText,
  editRuns,
  isAnimatable,
  mergeStyle,
  normaliseRuns,
  patchPaths,
  splitsPair,
  styleRange,
  styleWhole,
  type TextComponent,
  type TextEdit,
} from "./text";
import {
  BOX_MODES,
  MAX_TEXT_LENGTH,
  RunStyle,
  StylePatch,
  TEXT_ANIMATION_SLOTS,
  TextAnimationUse,
  TextRun,
  TextStyle,
  type StylePatchValue,
} from "./text-schema";
import { AddClips } from "./timeline-commands";

type DClip = Draft<Clip>;
type Component = Record<string, unknown> & { keys?: Record<string, Key[]> };

const HASH = z.string().regex(/^sha256-[A-Za-z0-9+/=]+$/, "must be a sha256 content hash");
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A text clip that may be edited: on an unlocked text track, with its `text` component. */
export function textClip(
  project: Draft<Project>,
  id: string,
): { clip: DClip; text: TextComponent } {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (!clip) continue;
      if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clips");
      const text = (clip.components as Component[]).find((c) => c["type"] === "text");
      if (track.kind !== "text" || !text)
        throw new CommandError("rejected", `Clip ${id} is not a text clip`, "clips");
      return { clip, text: text as unknown as TextComponent };
    }
  throw new CommandError("not-found", `No clip ${id}`, "clips");
}

/** Drops keys whose path no longer names a style value that can be keyed (a removed stroke). */
function dropStrayKeys(text: TextComponent): void {
  if (!text.keys) return;
  for (const path of Object.keys(text.keys))
    if (!hasPath(text, path) || !isAnimatable(getPath(text, path)))
      Reflect.deleteProperty(text.keys, path);
  if (Object.keys(text.keys).length === 0) delete text.keys;
}

/** Puts a text clip on a text track. */
export const AddText = defineCommand({
  type: "text.add",
  payload: z.strictObject({
    track: Id,
    mode: z.enum(["overwrite", "insert"]).default("overwrite"),
    /** The new clip's id (made by the caller, so the command is deterministic). */
    id: Id,
    start: Flicks,
    duration: z.int().positive(),
    content: z.string().max(MAX_TEXT_LENGTH),
    /** Changes from the default style (a preset's style, for one). */
    style: StylePatch.default({}),
    /** Style runs over the content; made valid (sorted, merged, clamped) before they are kept. */
    runs: z.array(TextRun).default([]),
    boxMode: z.enum(BOX_MODES).default("auto"),
    width: z.number().min(1).max(40_000).optional(),
    /** Where the text's centre sits, as the transform's position (a fraction of the frame). */
    position: z.tuple([z.number(), z.number()]).optional(),
  }),
  label: () => "Add text",
  apply: (project, input) => {
    const defaults = componentDefaults("text") as unknown as TextComponent;
    const text: TextComponent = {
      ...defaults,
      content: input.content,
      style: TextStyle.parse(mergeStyle(defaults.style, input.style)),
      runs: normaliseRuns(input.content, input.runs),
      boxMode: input.boxMode,
      width: input.width ?? defaults.width,
    };
    const transform = {
      ...componentDefaults("transform"),
      ...(input.position ? { position: [...input.position] } : {}),
    };
    const payload = AddClips.payload.parse({
      track: input.track,
      mode: input.mode,
      clips: [
        {
          id: input.id,
          start: input.start,
          duration: input.duration,
          components: [transform, text],
        },
      ],
    });
    const track = project.sequences.flatMap((s) => s.tracks).find((t) => t.id === input.track);
    if (track && track.kind !== "text")
      throw new CommandError("rejected", "Text goes on a text track", "track");
    AddClips.apply(project, payload);
  },
});

const Edit = z.strictObject({
  start: z.int().min(0),
  remove: z.int().min(0),
  insert: z.string().max(MAX_TEXT_LENGTH),
});

/**
 * Changes a text's content: by an edit (remove `remove` code units at `start`, insert `insert`),
 * or to a whole new content (the one edit between the two is worked out). Styles of the text that
 * stays are kept (text.ts `editRuns` says which style inserted text takes).
 */
export const SetTextContent = defineCommand({
  type: "text.setContent",
  payload: z
    .strictObject({
      clip: Id,
      content: z.string().max(MAX_TEXT_LENGTH).optional(),
      edit: Edit.optional(),
    })
    .refine((p) => (p.content === undefined) !== (p.edit === undefined), {
      message: "needs exactly one of `content` or `edit`",
    }),
  label: () => "Edit text",
  apply: (project, { clip: id, content, edit: given }) => {
    const { text } = textClip(project, id);
    const old = text.content;
    let edit: TextEdit;
    if (given) {
      if (given.start + given.remove > old.length)
        throw new CommandError("rejected", "The edit reaches past the end of the text", "edit");
      if (splitsPair(old, given.start) || splitsPair(old, given.start + given.remove))
        throw new CommandError("rejected", "The edit splits a character in two", "edit");
      edit = given;
    } else edit = diffText(old, content ?? "");
    const next = applyEdit(old, edit);
    if (next.length > MAX_TEXT_LENGTH)
      throw new CommandError(
        "rejected",
        `A text holds at most ${MAX_TEXT_LENGTH} characters`,
        "edit",
      );
    text.runs = editRuns(old, text.runs, edit);
    text.content = next;
  },
});

/**
 * Styles text. With `range` (one clip): the style patch is merged into that part of the text's
 * runs, after `clear` takes paths out of the overrides there (back to the text's own style).
 * Without: the patch is the whole text's style on every clip (a preset), and runs stop overriding
 * what it sets. A keyed style value is set in its key at `time` (timeline flicks), and refused
 * without one; a range never changes a keyed value (keys apply to the whole text).
 */
export const SetTextStyle = defineCommand({
  type: "text.setStyle",
  payload: z
    .strictObject({
      clips: z.array(Id).min(1),
      /** [start, end) in UTF-16 code units; widened so no surrogate pair is split. */
      range: z.tuple([z.int().min(0), z.int().min(0)]).optional(),
      style: StylePatch.default({}),
      /** Style paths ("fill.color", "strokes") to stop overriding. */
      clear: z.array(z.string().min(1)).default([]),
      time: Flicks.optional(),
      /** Record mode: key every value of the patch that can animate at `time`, keyed or not. */
      record: z.boolean().optional(),
    })
    .refine((p) => p.record !== true || p.time !== undefined, {
      message: "record mode needs a `time`",
      path: ["time"],
    })
    .refine((p) => p.record !== true || p.range === undefined, {
      message: "record mode keys the whole text, not a range",
      path: ["range"],
    })
    .refine((p) => p.range === undefined || p.clips.length === 1, {
      message: "a range styles one clip",
      path: ["range"],
    })
    .refine((p) => p.range === undefined || p.range[0] < p.range[1], {
      message: "the range is empty",
      path: ["range"],
    }),
  label: ({ clips, range }) => (range ? "Style text" : `Style ${plural(clips.length, "text")}`),
  apply: (project, { clips, range, style, clear, time, record }) => {
    if (patchPaths(style).length === 0 && clear.length === 0)
      throw new CommandError("rejected", "The style changes nothing", "style");
    for (const id of clips) {
      const { clip, text } = textClip(project, id);
      if (range) {
        if ("align" in style || "lineSpacing" in style)
          throw new CommandError(
            "rejected",
            "Alignment and line spacing shape whole lines: set them without a range",
            "style",
          );
        let [start, end] = range;
        if (end > text.content.length)
          throw new CommandError("rejected", "The range reaches past the end of the text", "range");
        if (splitsPair(text.content, start)) start--;
        if (splitsPair(text.content, end)) end++;
        text.runs = styleRange(text.content, text.runs, start, end, RunStyle.parse(style), clear);
      } else {
        setKeyed(clip, text, style, time, record === true);
        const next = styleWhole(text, style, clear);
        text.style = TextStyle.parse(next.style);
        text.runs = next.runs;
      }
      dropStrayKeys(text);
    }
  },
});

/**
 * Writes a whole-text patch's values into the keys of keyed paths, at `time`. In record mode every
 * value of the patch that can animate is keyed, starting a key list where there was none.
 */
function setKeyed(
  clip: DClip,
  text: TextComponent,
  style: StylePatchValue,
  time: number | undefined,
  record: boolean,
): void {
  if (!text.keys && !record) return;
  for (const path of patchPaths(style)) {
    const keyed = `style.${path}`;
    const value = getPath(style, path);
    const animated = (text.keys?.[keyed]?.length ?? 0) > 0;
    if (!animated && !(record && isAnimatable(value) && hasPath(text, keyed))) continue;
    if (time === undefined)
      throw new CommandError("rejected", `${path} is animated: give the time to set it at`, "time");
    const local = time - clip.start;
    if (local < 0 || local > clip.duration)
      throw new CommandError(
        "rejected",
        animated
          ? `${path} is animated: put the playhead on the clip`
          : "Recording keys: put the playhead on the clip",
        "time",
      );
    const key = keyAt(text as unknown as Component, keyed, local, getPath(text, keyed));
    key.v = isHexColour(value) ? colourToKey(value) : clone(value as number | number[]);
  }
}

/**
 * Sets or clears (`animation: null`) a text's in, out or loop animation on clips. A pack item is
 * pinned like an effect's (its `hash` is needed for every pack but `builtin.` ones); a pack no
 * longer used by anything is dropped from the project's list.
 */
export const SetTextAnimation = defineCommand({
  type: "text.setAnimation",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    slot: z.enum(TEXT_ANIMATION_SLOTS),
    animation: TextAnimationUse.nullable(),
    hash: HASH.optional(),
  }),
  label: ({ slot, animation }) =>
    animation ? `Set the ${slot} animation` : `Remove the ${slot} animation`,
  apply: (project, { clips, slot, animation, hash }) => {
    if (animation?.pack !== undefined)
      pinPack(project, animation.pack, animation.version ?? "", hash);
    const released = new Set<string>();
    for (const id of clips) {
      const { clip } = textClip(project, id);
      const component = componentOn(clip, "textAnimation");
      const old = component[slot] as { pack?: string; version?: string } | undefined;
      if (old?.pack !== undefined) released.add(`${old.pack}@${old.version ?? ""}`);
      if (animation) component[slot] = clone(animation);
      else Reflect.deleteProperty(component, slot);
      const empty = TEXT_ANIMATION_SLOTS.every((s) => component[s] === undefined);
      if (empty && !component.keys) {
        const list = clip.components as Component[];
        list.splice(list.indexOf(component), 1);
      }
    }
    for (const key of released) {
      const at = key.lastIndexOf("@");
      dropUnusedPack(project, key.slice(0, at), key.slice(at + 1));
    }
  },
});

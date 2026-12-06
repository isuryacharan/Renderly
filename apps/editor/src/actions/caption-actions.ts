// Caption actions (S4.6): adding a caption track, importing and exporting subtitle files, and the
// caption editor's edits (edit, split, merge, emphasis, delete, search and replace, re-paginate).
// Each edit is one command, so one undo step. The editor panel (captions/CaptionEditor.tsx)
// attaches its selection and fields as `ctx.captions`.

import {
  captionLookOf,
  captionStyleKey,
  captionsOf,
  createId,
  isCaptionTrack,
  type Clip,
  type Sequence,
} from "@renderly/core";
import { applyCaptionStyle, captionStyleRefOf } from "../captions/caption-styles";
import type { Action, ActionContext } from "./registry";

const writable = (ctx: ActionContext) => !ctx.readOnly;

const sequenceOf = (ctx: ActionContext): Sequence | undefined => {
  const id = ctx.view.get().sequence;
  return ctx.store.project.sequences.find((s) => s.id === id) ?? ctx.store.project.sequences[0];
};

/** Caption clips of the sequence on unlocked caption tracks. */
export function captionClips(sequence: Sequence | undefined): Clip[] {
  return (
    sequence?.tracks
      .filter((t) => isCaptionTrack(t) && !t.locked)
      .flatMap((t) => t.clips.filter((c) => captionsOf(c) !== undefined)) ?? []
  );
}

/** The selected page with its clip's words, when the clip is still there. */
function selection(ctx: ActionContext) {
  const selected = ctx.captions?.selected();
  if (!selected) return null;
  const clip = captionClips(sequenceOf(ctx)).find((c) => c.id === selected.clip);
  const captions = clip && captionsOf(clip);
  if (!captions) return null;
  return { ...selected, words: captions.words };
}

function run(ctx: ActionContext, type: string, payload: unknown): void {
  const result = ctx.store.dispatch({ type, payload });
  if (!result.ok) ctx.notify?.(result.error.message);
}

export const CAPTION_ACTIONS: Action[] = [
  {
    id: "captions.addTrack",
    label: "Add a caption track",
    group: "Timeline",
    icon: "text",
    enabled: (ctx) => writable(ctx) && sequenceOf(ctx) !== undefined,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      if (sequence) run(ctx, "captions.addTrack", { sequence: sequence.id, id: createId() });
    },
  },
  {
    id: "captions.import",
    label: "Import subtitles",
    group: "Project",
    icon: "import",
    enabled: (ctx) => writable(ctx) && Boolean(ctx.captions),
    run: (ctx) => ctx.captions?.importFile(),
  },
  {
    id: "captions.export",
    label: "Export subtitles",
    group: "Project",
    icon: "export",
    enabled: (ctx) =>
      Boolean(ctx.captions) &&
      captionClips(sequenceOf(ctx)).some((c) => captionsOf(c)?.words.length),
    run: (ctx) => ctx.captions?.exportFile(),
  },
  {
    id: "captions.edit",
    label: "Edit the caption's text",
    group: "Edit",
    icon: "rename",
    keys: ["Enter"],
    scope: ".captions__list",
    enabled: (ctx) => writable(ctx) && selection(ctx) !== null,
    run: (ctx) => ctx.captions?.edit(),
  },
  {
    id: "captions.split",
    label: "Split the caption before the selected word",
    group: "Edit",
    icon: "split",
    enabled: (ctx) => {
      const s = selection(ctx);
      return writable(ctx) && s !== null && s.word !== null && s.word > s.from && s.word < s.to;
    },
    run: (ctx) => {
      const s = selection(ctx);
      if (s?.word != null) run(ctx, "captions.split", { clip: s.clip, word: s.word });
    },
  },
  {
    id: "captions.merge",
    label: "Merge with the caption before",
    group: "Edit",
    icon: "rejoin",
    enabled: (ctx) => {
      const s = selection(ctx);
      return writable(ctx) && s !== null && s.from > 0 && s.words[s.from]?.br === "page";
    },
    run: (ctx) => {
      const s = selection(ctx);
      if (s) run(ctx, "captions.merge", { clip: s.clip, word: s.from });
    },
  },
  {
    id: "captions.emphasis",
    label: "Emphasise the selected word",
    group: "Edit",
    icon: "favourite",
    enabled: (ctx) => {
      const s = selection(ctx);
      return writable(ctx) && s?.word != null;
    },
    pressed: (ctx) => {
      const s = selection(ctx);
      return s?.word != null && s.words[s.word]?.emphasis === true;
    },
    run: (ctx) => {
      const s = selection(ctx);
      if (s?.word == null) return;
      const on = s.words[s.word]?.emphasis !== true;
      run(ctx, "captions.emphasis", { clip: s.clip, words: [s.word], emphasis: on });
    },
  },
  {
    id: "captions.delete",
    label: "Delete the caption",
    group: "Edit",
    icon: "delete",
    keys: ["Delete"],
    scope: ".captions__list",
    enabled: (ctx) => writable(ctx) && selection(ctx) !== null,
    run: (ctx) => {
      const s = selection(ctx);
      if (s) run(ctx, "captions.delete", { clip: s.clip, from: s.from, to: s.to });
    },
  },
  {
    id: "captions.replaceAll",
    label: "Replace all",
    group: "Edit",
    icon: "rename",
    enabled: (ctx) =>
      writable(ctx) &&
      Boolean(ctx.captions?.search().find) &&
      captionClips(sequenceOf(ctx)).length > 0,
    run: (ctx) => {
      const fields = ctx.captions?.search();
      const clips = captionClips(sequenceOf(ctx)).map((c) => c.id);
      if (!fields?.find || clips.length === 0) return;
      run(ctx, "captions.replace", { clips, find: fields.find, replace: fields.replace });
    },
  },
  {
    id: "captions.repaginate",
    label: "Re-paginate the captions",
    group: "Edit",
    icon: "refresh",
    enabled: (ctx) =>
      writable(ctx) && Boolean(ctx.captions) && captionClips(sequenceOf(ctx)).length > 0,
    run: (ctx) => {
      const paging = ctx.captions?.paging();
      const clips = captionClips(sequenceOf(ctx)).map((c) => c.id);
      if (paging && clips.length > 0) run(ctx, "captions.repaginate", { clips, paging });
    },
  },
  {
    // S4.8: the style picker's clip's style (or the default) on every caption clip, one step.
    id: "captions.styleAll",
    label: "Apply this style to all captions",
    group: "Edit",
    icon: "copy",
    enabled: (ctx) =>
      writable(ctx) &&
      Boolean(ctx.captions?.styleClip()) &&
      captionClips(sequenceOf(ctx)).length > 1,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      const clip = captionClips(sequence).find((c) => c.id === ctx.captions?.styleClip());
      if (!sequence || !clip) return;
      const ref = captionStyleRefOf(clip);
      void applyCaptionStyle(
        ctx.store,
        { sequence: sequence.id },
        ref ? captionStyleKey(ref) : null,
      ).then((result) => {
        if (!result.ok) ctx.notify?.(result.message);
      });
    },
  },
  {
    // The selected caption clip's own look (font, size, placement...) on every caption clip.
    id: "captions.lookToAll",
    label: "Apply this caption look to all captions",
    group: "Edit",
    icon: "copy",
    enabled: (ctx) =>
      writable(ctx) &&
      selectedCaptions(ctx).length === 1 &&
      captionClips(sequenceOf(ctx)).length > 1,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      const clip = selectedCaptions(ctx)[0];
      if (!sequence || !clip) return;
      const look = captionLookOf(clip);
      run(ctx, "captions.setLook", {
        sequence: sequence.id,
        reset: true,
        style: look?.style ?? {},
        placement: look?.placement ?? {},
      });
    },
  },
  {
    id: "captions.resetLook",
    label: "Reset the selected captions to their style",
    group: "Edit",
    icon: "reset",
    enabled: (ctx) =>
      writable(ctx) && selectedCaptions(ctx).some((clip) => captionLookOf(clip) !== undefined),
    run: (ctx) => {
      const clips = selectedCaptions(ctx).map((c) => c.id);
      if (clips.length > 0) run(ctx, "captions.setLook", { clips, reset: true });
    },
  },
];

/** The selected caption clips on unlocked caption tracks. */
function selectedCaptions(ctx: ActionContext): Clip[] {
  const selected = new Set(ctx.view.get().selection);
  return captionClips(sequenceOf(ctx)).filter((clip) => selected.has(clip.id));
}

// Editing depth actions (S2.9): markers, colour labels, copy and paste, paste attributes,
// deleting either side of the playhead, rejoining cuts, in and out marks, insert mode, the undo
// history and source preview. Registered with the other editor actions (editor-actions.ts).

import {
  clipEnd,
  createId,
  flicksPerFrame,
  LABEL_COLORS,
  sequenceDuration,
  withLinked,
  type Clip,
  type LabelColor,
  type Sequence,
} from "@renderly/core";
import {
  clipboard,
  copyClips,
  pastableAttributes,
  planPaste,
  type ClipboardData,
} from "../timeline/clipboard";
import type { Action, ActionContext } from "./registry";

const writable = (ctx: ActionContext) => !ctx.readOnly;
const sequenceOf = (ctx: ActionContext): Sequence | undefined => {
  const id = ctx.view.get().sequence;
  return ctx.store.project.sequences.find((s) => s.id === id) ?? ctx.store.project.sequences[0];
};
const frameOf = (sequence: Sequence) => flicksPerFrame(sequence.fps);
const snap = (sequence: Sequence, t: number) =>
  Math.round(t / frameOf(sequence)) * frameOf(sequence);
const playheadOf = (ctx: ActionContext) => {
  const sequence = sequenceOf(ctx);
  return sequence ? snap(sequence, ctx.view.get().playhead) : 0;
};
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Selected clips of the sequence, with their linked partners (copy and cut keep them together). */
function selectedWithLinked(ctx: ActionContext): string[] {
  const sequence = sequenceOf(ctx);
  if (!sequence) return [];
  const selected = new Set(ctx.view.get().selection);
  const ids = sequence.tracks.flatMap((t) =>
    t.clips.filter((c) => selected.has(c.id)).map((c) => c.id),
  );
  return ids.length ? withLinked(ctx.store.project, ids) : [];
}

/** Selected clips on unlocked tracks. */
function editableSelection(ctx: ActionContext): Clip[] {
  const selected = new Set(ctx.view.get().selection);
  return (
    sequenceOf(ctx)
      ?.tracks.filter((t) => !t.locked)
      .flatMap((t) => t.clips.filter((c) => selected.has(c.id))) ?? []
  );
}

/** The clipboard, if it holds clips of this project. */
function ownClipboard(ctx: ActionContext): ClipboardData | null {
  const data = clipboard.get();
  return data && data.project === ctx.store.project.id ? data : null;
}

/** Pastes clips at `at` in one undo step (new tracks too) and selects them. */
function paste(ctx: ActionContext, data: ClipboardData, at: number, label: string): void {
  const sequence = sequenceOf(ctx);
  if (!sequence) return;
  const mode = ctx.timeline?.insertMode ? "insert" : "overwrite";
  const plan = planPaste(sequence, data, at, mode);
  let error: string | null = null;
  const ok = ctx.store.transaction(label, () => {
    for (const track of plan.newTracks) {
      const added = ctx.store.dispatch({
        type: "track.add",
        payload: { sequence: sequence.id, id: track.id, kind: track.kind },
      });
      if (!added.ok) return ((error = added.error.message), false);
    }
    const result = ctx.store.dispatch(plan.command);
    if (!result.ok) error = result.error.message;
    return result.ok;
  });
  if (ok) ctx.view.set({ selection: plan.ids });
  else if (error) ctx.notify?.(error);
}

/** Clips the playhead is inside: the selected ones, else every one on an unlocked track. */
function underPlayhead(ctx: ActionContext): string[] {
  const sequence = sequenceOf(ctx);
  if (!sequence) return [];
  const t = playheadOf(ctx);
  const selected = new Set(ctx.view.get().selection);
  const under = (only: Set<string> | null) =>
    sequence.tracks
      .filter((track) => !track.locked)
      .flatMap((track) => track.clips)
      .filter((c) => (only === null || only.has(c.id)) && c.start < t && t < clipEnd(c))
      .map((c) => c.id);
  const chosen = under(selected);
  return chosen.length ? chosen : under(null);
}

/**
 * Cuts that could be rejoined: a clip and the clip right after it, meeting at the playhead (or,
 * with clips selected, at the selected clips' edges). Returns the left halves.
 */
function rejoinable(ctx: ActionContext): string[] {
  const sequence = sequenceOf(ctx);
  if (!sequence) return [];
  const t = playheadOf(ctx);
  const selected = new Set(ctx.view.get().selection);
  const found: string[] = [];
  for (const track of sequence.tracks) {
    if (track.locked) continue;
    track.clips.forEach((clip, i) => {
      const next = track.clips[i + 1];
      if (!next || next.start !== clipEnd(clip) || next.media !== clip.media) return;
      const chosen =
        selected.size > 0 ? selected.has(clip.id) || selected.has(next.id) : next.start === t;
      if (chosen) found.push(clip.id);
    });
  }
  return found;
}

/** The marker to edit: the selected one, else one at the playhead. */
function markerToEdit(ctx: ActionContext): string | null {
  const sequence = sequenceOf(ctx);
  if (!sequence) return null;
  const selected = new Set(ctx.view.get().selection);
  const t = playheadOf(ctx);
  return (
    sequence.markers.find((m) => selected.has(m.id))?.id ??
    sequence.markers.find((m) => m.t === t)?.id ??
    null
  );
}

function seek(ctx: ActionContext, t: number) {
  void (ctx.link?.pause() ?? Promise.resolve()).then(() => ctx.timeline?.movePlayhead(t));
}

const LABEL_WORDS: Record<LabelColor, string> = {
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  teal: "Teal",
  blue: "Blue",
  purple: "Purple",
  pink: "Pink",
};

export const EDITING_ACTIONS: Action[] = [
  // --- clipboard ---
  {
    id: "edit.copy",
    label: "Copy the selected clips",
    group: "Edit",
    icon: "copy",
    keys: ["Mod+C"],
    enabled: (ctx) => selectedWithLinked(ctx).length > 0,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      if (sequence) clipboard.set(copyClips(ctx.store.project, sequence, selectedWithLinked(ctx)));
    },
  },
  {
    id: "edit.cut",
    label: "Cut the selected clips",
    group: "Edit",
    icon: "cut",
    keys: ["Mod+X"],
    enabled: (ctx) => writable(ctx) && editableSelection(ctx).length > 0,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      const ids = selectedWithLinked(ctx);
      if (!sequence || ids.length === 0) return;
      const data = copyClips(ctx.store.project, sequence, ids);
      const result = ctx.store.dispatch({ type: "clip.delete", payload: { clips: ids } });
      if (!result.ok) return ctx.notify?.(result.error.message);
      clipboard.set(data);
      ctx.view.set({ selection: [] });
    },
  },
  {
    id: "edit.paste",
    label: "Paste at the playhead",
    group: "Edit",
    icon: "paste",
    keys: ["Mod+V"],
    // With no clips copied, the browser's own paste may bring a picture (the media bin takes it).
    passThrough: true,
    enabled: (ctx) => writable(ctx) && ownClipboard(ctx) !== null,
    run: (ctx) => {
      const data = ownClipboard(ctx);
      if (data) paste(ctx, data, playheadOf(ctx), `Paste ${plural(data.items.length, "clip")}`);
    },
  },
  {
    id: "edit.duplicate",
    label: "Duplicate the selected clips after themselves",
    group: "Edit",
    icon: "duplicate",
    keys: ["Mod+D"],
    enabled: (ctx) => writable(ctx) && editableSelection(ctx).length > 0,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      const ids = selectedWithLinked(ctx);
      const data = sequence ? copyClips(ctx.store.project, sequence, ids) : null;
      if (!sequence || !data) return;
      const clips = sequence.tracks.flatMap((t) => t.clips).filter((c) => ids.includes(c.id));
      const end = Math.max(...clips.map(clipEnd));
      paste(ctx, data, end, `Duplicate ${plural(data.items.length, "clip")}`);
    },
  },
  {
    id: "edit.pasteAttributes",
    label: "Paste attributes: choose settings of the copied clip to paste",
    group: "Edit",
    icon: "paste-attributes",
    keys: ["Mod+Alt+V"],
    enabled: (ctx) =>
      writable(ctx) &&
      editableSelection(ctx).length > 0 &&
      pastableAttributes(ownClipboard(ctx)).length > 0,
    run: (ctx) => ctx.dialogs?.pasteAttributes(),
  },

  // --- history ---
  {
    id: "edit.history",
    label: "Undo history",
    group: "Edit",
    icon: "history",
    keys: ["Mod+Shift+H"],
    pressed: (ctx) => ctx.dialogs?.historyOpen ?? false,
    run: (ctx) => ctx.dialogs?.toggleHistory(),
  },
  {
    id: "edit.historyGo",
    needsArgs: true,
    label: "Go back or forward to a step in the history",
    group: "Edit",
    enabled: writable,
    run: (ctx, args) => {
      const steps = Number(args?.["steps"] ?? 0);
      if (Number.isInteger(steps) && steps !== 0) ctx.store.travel(steps);
    },
  },

  // --- markers ---
  {
    id: "marker.add",
    label: "Add a marker at the playhead",
    group: "Timeline",
    icon: "marker",
    keys: ["M"],
    enabled: (ctx) => writable(ctx) && sequenceOf(ctx) !== undefined,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      if (!sequence) return;
      const id = createId();
      const result = ctx.store.dispatch({
        type: "marker.add",
        payload: { sequence: sequence.id, id, t: playheadOf(ctx) },
      });
      if (result.ok) ctx.view.set({ selection: [id] });
    },
  },
  {
    id: "marker.edit",
    label: "Edit the marker: name, colour and note",
    group: "Timeline",
    keys: ["Shift+M"],
    enabled: (ctx) => writable(ctx) && markerToEdit(ctx) !== null,
    run: (ctx) => {
      const id = markerToEdit(ctx);
      if (id) ctx.dialogs?.editMarker(id);
    },
  },
  {
    id: "marker.previous",
    label: "Go to the previous marker",
    group: "Timeline",
    keys: ["Shift+ArrowUp"],
    repeat: true,
    enabled: (ctx) => (sequenceOf(ctx)?.markers.length ?? 0) > 0 && ctx.timeline !== null,
    run: (ctx) => {
      const t = ctx.view.get().playhead;
      const before = (sequenceOf(ctx)?.markers ?? []).filter((m) => m.t < t);
      const marker = before[before.length - 1];
      if (marker) seek(ctx, marker.t);
    },
  },
  {
    id: "marker.next",
    label: "Go to the next marker",
    group: "Timeline",
    keys: ["Shift+ArrowDown"],
    repeat: true,
    enabled: (ctx) => (sequenceOf(ctx)?.markers.length ?? 0) > 0 && ctx.timeline !== null,
    run: (ctx) => {
      const t = ctx.view.get().playhead;
      const marker = (sequenceOf(ctx)?.markers ?? []).find((m) => m.t > t);
      if (marker) seek(ctx, marker.t);
    },
  },

  // --- colour labels ---
  ...[...LABEL_COLORS, null].map((label): Action => ({
    id: `clip.label.${label ?? "none"}`,
    label: label ? LABEL_WORDS[label] : "No label",
    group: "Timeline",
    enabled: (ctx) => writable(ctx) && editableSelection(ctx).length > 0,
    pressed: (ctx) => {
      const clips = editableSelection(ctx);
      return clips.length > 0 && clips.every((c) => (c.label ?? null) === label);
    },
    run: (ctx) => {
      const clips = editableSelection(ctx).map((c) => c.id);
      if (clips.length) ctx.store.dispatch({ type: "clip.label", payload: { clips, label } });
    },
  })),

  // --- delete either side, rejoin ---
  {
    id: "timeline.deleteLeft",
    label: "Delete before the playhead and close the gap",
    group: "Timeline",
    icon: "delete-left",
    keys: ["Q"],
    enabled: (ctx) => writable(ctx) && underPlayhead(ctx).length > 0,
    run: (ctx) => {
      const clips = underPlayhead(ctx);
      if (!clips.length) return;
      const t = playheadOf(ctx);
      const sequence = sequenceOf(ctx);
      // The clip that was under the playhead now starts where its removed part did.
      const starts = clips.map(
        (id) => sequence?.tracks.flatMap((tr) => tr.clips).find((c) => c.id === id)?.start ?? t,
      );
      const result = ctx.store.dispatch({
        type: "clip.deleteSide",
        payload: { clips, t, side: "left" },
      });
      if (!result.ok) return ctx.notify?.(result.error.message);
      seek(ctx, Math.min(...starts));
    },
  },
  {
    id: "timeline.deleteRight",
    label: "Delete after the playhead and close the gap",
    group: "Timeline",
    icon: "delete-right",
    keys: ["W"],
    enabled: (ctx) => writable(ctx) && underPlayhead(ctx).length > 0,
    run: (ctx) => {
      const clips = underPlayhead(ctx);
      if (!clips.length) return;
      const result = ctx.store.dispatch({
        type: "clip.deleteSide",
        payload: { clips, t: playheadOf(ctx), side: "right" },
      });
      if (!result.ok) ctx.notify?.(result.error.message);
    },
  },
  {
    id: "clip.rejoin",
    label: "Rejoin the cut at the playhead (or the selected clips' cuts)",
    group: "Timeline",
    icon: "rejoin",
    enabled: (ctx) => writable(ctx) && rejoinable(ctx).length > 0,
    run: (ctx) => {
      const clips = rejoinable(ctx);
      if (!clips.length) return;
      const result = ctx.store.dispatch({ type: "clip.join", payload: { clips } });
      if (result.ok) ctx.view.set({ selection: clips });
      else ctx.notify?.(result.error.message);
    },
  },

  // --- in and out ---
  {
    id: "timeline.markIn",
    label: "Mark in at the playhead",
    group: "Timeline",
    icon: "mark-in",
    keys: ["I"],
    enabled: (ctx) => writable(ctx) && sequenceOf(ctx) !== undefined,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      if (!sequence) return;
      const t = playheadOf(ctx);
      const out = sequence.range?.out;
      // In after the out mark: the out mark goes.
      ctx.store.dispatch({
        type: "sequence.mark",
        payload: {
          sequence: sequence.id,
          in: t,
          ...(out !== undefined && out <= t ? { out: null } : {}),
        },
      });
    },
  },
  {
    id: "timeline.markOut",
    label: "Mark out at the playhead",
    group: "Timeline",
    icon: "mark-out",
    keys: ["O"],
    enabled: (ctx) => writable(ctx) && sequenceOf(ctx) !== undefined && playheadOf(ctx) > 0,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      if (!sequence) return;
      const t = playheadOf(ctx);
      const from = sequence.range?.in;
      ctx.store.dispatch({
        type: "sequence.mark",
        payload: {
          sequence: sequence.id,
          out: t,
          ...(from !== undefined && from >= t ? { in: null } : {}),
        },
      });
    },
  },
  {
    id: "timeline.clearRange",
    label: "Clear the in and out marks",
    group: "Timeline",
    icon: "clear-range",
    keys: ["Alt+X"],
    enabled: (ctx) => writable(ctx) && sequenceOf(ctx)?.range !== undefined,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      if (sequence)
        ctx.store.dispatch({
          type: "sequence.mark",
          payload: { sequence: sequence.id, in: null, out: null },
        });
    },
  },
  {
    id: "timeline.goToIn",
    label: "Go to the in mark",
    group: "Timeline",
    keys: ["Shift+I"],
    enabled: (ctx) => sequenceOf(ctx)?.range?.in !== undefined && ctx.timeline !== null,
    run: (ctx) => seek(ctx, sequenceOf(ctx)?.range?.in ?? 0),
  },
  {
    id: "timeline.goToOut",
    label: "Go to the out mark",
    group: "Timeline",
    keys: ["Shift+O"],
    enabled: (ctx) => sequenceOf(ctx)?.range?.out !== undefined && ctx.timeline !== null,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      if (sequence) seek(ctx, sequence.range?.out ?? sequenceDuration(sequence));
    },
  },

  // --- drops ---
  {
    id: "timeline.insertMode",
    label: "Insert mode: drops and moves push later clips along (Ctrl while dragging: the other)",
    group: "Timeline",
    icon: "insert-mode",
    keys: ["Shift+V"],
    pressed: (ctx) => ctx.timeline?.insertMode ?? false,
    run: (ctx) => ctx.timeline?.setInsertMode(!ctx.timeline.insertMode),
  },

  // --- source preview ---
  {
    id: "media.preview",
    label: "Show in the viewer without adding it",
    group: "Media",
    icon: "source-preview",
    keys: ["Shift+Enter"],
    scope: "[data-media-id]",
    enabled: (ctx) => ctx.link !== null,
    run: (ctx, args) => {
      const media = (args?.["media"] as string | undefined) ?? ctx.bin?.focused() ?? null;
      if (!media) return;
      void (ctx.link?.pause() ?? Promise.resolve()).then(() => {
        const { source, playhead } = ctx.view.get();
        const resume = source ? source.resume : playhead;
        ctx.view.set({ source: { media, resume }, playhead: 0, selection: [] });
      });
    },
  },
  {
    id: "viewer.showSequence",
    label: "Back to the timeline",
    group: "Viewer",
    icon: "close",
    enabled: (ctx) => ctx.view.get().source !== null,
    run: (ctx) => {
      void (ctx.link?.pause() ?? Promise.resolve()).then(() => {
        const source = ctx.view.get().source;
        if (source) ctx.view.set({ source: null, playhead: source.resume });
      });
    },
  },
];

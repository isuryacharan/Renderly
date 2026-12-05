// Text actions (S4.3): add a text clip at the playhead (plain, or in a style preset), and apply a
// style preset to the selected text clips. A new text goes on the top free text track (not a
// caption track), or a new text track above everything, in one undo step, and is selected.

import {
  createId,
  flicksPerFrame,
  FLICKS_PER_SECOND,
  isCaptionTrack,
  isText,
  TEXT_STYLE_PRESETS,
  type StylePatchValue,
} from "@renderly/core";
import { t } from "../i18n";
import type { Action, ActionContext } from "./registry";

/** How long a new text lasts. */
export const TEXT_SECONDS = 5;

const writable = (ctx: ActionContext) => !ctx.readOnly;
const sequenceOf = (ctx: ActionContext) => {
  const id = ctx.view.get().sequence;
  return ctx.store.project.sequences.find((s) => s.id === id) ?? ctx.store.project.sequences[0];
};
/** The action that adds a text in a style preset. */
export const addStyledId = (preset: string) => `text.addStyled.${preset}`;
/** The action that gives the selected texts a style preset. */
export const applyStyleId = (preset: string) => `text.style.${preset}`;

/** Selected text clips on unlocked tracks. */
export function selectedTexts(ctx: ActionContext): string[] {
  const selected = new Set(ctx.view.get().selection);
  return (
    sequenceOf(ctx)
      ?.tracks.filter((track) => track.kind === "text" && !track.locked && !isCaptionTrack(track))
      .flatMap((track) => track.clips)
      .filter((clip) => selected.has(clip.id) && isText(clip))
      .map((clip) => clip.id) ?? []
  );
}

/** Adds a text at the playhead in `style`; the new clip's id, or null. */
export function addText(ctx: ActionContext, style: StylePatchValue = {}): string | null {
  const sequence = sequenceOf(ctx);
  if (!sequence) return null;
  const frame = flicksPerFrame(sequence.fps);
  const start = Math.round(ctx.view.get().playhead / frame) * frame;
  const duration = Math.round((TEXT_SECONDS * FLICKS_PER_SECOND) / frame) * frame;
  const free = [...sequence.tracks]
    .reverse()
    .find(
      (track) =>
        track.kind === "text" &&
        !track.locked &&
        !isCaptionTrack(track) &&
        track.clips.every((c) => c.start + c.duration <= start || c.start >= start + duration),
    );
  const track = free?.id ?? createId();
  const id = createId();
  let problem: string | null = null;
  const ok = ctx.store.transaction(t("text.addStep"), () => {
    if (!free) {
      const added = ctx.store.dispatch({
        type: "track.add",
        payload: { sequence: sequence.id, id: track, kind: "text" },
      });
      if (!added.ok) {
        problem = added.error.message;
        return false;
      }
    }
    const result = ctx.store.dispatch({
      type: "text.add",
      payload: {
        track,
        id,
        start,
        duration,
        content: t("text.defaultContent"),
        style,
      },
    });
    if (!result.ok) problem = result.error.message;
    return result.ok;
  });
  if (!ok) {
    if (problem) ctx.notify?.(problem, "danger");
    return null;
  }
  ctx.view.set({ selection: [id] });
  return id;
}

export const TEXT_ACTIONS: readonly Action[] = [
  {
    id: "text.add",
    label: "Add text at the playhead",
    group: "Timeline",
    icon: "text",
    keys: ["T"],
    enabled: (ctx) => writable(ctx) && sequenceOf(ctx) !== undefined,
    run: (ctx) => addText(ctx),
  },
  // One action per style preset: add a text in it, or give it to the selected texts.
  ...TEXT_STYLE_PRESETS.flatMap((preset): Action[] => [
    {
      id: addStyledId(preset.id),
      label: `Add text: ${preset.name}`,
      group: "Timeline",
      icon: "text",
      enabled: (ctx) => writable(ctx) && sequenceOf(ctx) !== undefined,
      run: (ctx) => addText(ctx, preset.style),
    },
    {
      id: applyStyleId(preset.id),
      label: `Text style: ${preset.name}`,
      group: "Edit",
      icon: "text",
      enabled: (ctx) => writable(ctx) && selectedTexts(ctx).length > 0,
      run: (ctx) => {
        const clips = selectedTexts(ctx);
        if (clips.length === 0) return;
        const result = ctx.store.dispatch({
          type: "text.setStyle",
          payload: { clips, style: preset.style, time: ctx.view.get().playhead },
        });
        if (!result.ok) ctx.notify?.(result.error.message, "danger");
      },
    },
  ]),
];

// Keyframe actions (S5.2): record mode, and easing every keyframe at the playhead on the selected
// clips in one step (`keyframe.easeAt`). Registered with the other editor actions.

import { flicksPerFrame, type Clip, type EasePreset, type Sequence } from "@renderly/core";
import type { Action, ActionContext } from "./registry";

const sequenceOf = (ctx: ActionContext): Sequence | undefined => {
  const id = ctx.view.get().sequence;
  return ctx.store.project.sequences.find((s) => s.id === id) ?? ctx.store.project.sequences[0];
};

/** The playhead on the sequence's frame grid, where keys are put. */
const playheadOf = (ctx: ActionContext): number => {
  const sequence = sequenceOf(ctx);
  const t = ctx.view.get().playhead;
  if (!sequence) return t;
  const frame = flicksPerFrame(sequence.fps);
  return Math.round(t / frame) * frame;
};

/** Selected clips on unlocked tracks with a keyframe (on any property) at the playhead. */
export function clipsKeyedAtPlayhead(ctx: ActionContext): Clip[] {
  const selected = new Set(ctx.view.get().selection);
  const t = playheadOf(ctx);
  return (
    sequenceOf(ctx)
      ?.tracks.filter((track) => !track.locked)
      .flatMap((track) => track.clips.filter((c) => selected.has(c.id)))
      .filter((clip) =>
        (clip.components as { keys?: Record<string, { t: number }[]> }[]).some((c) =>
          Object.entries(c.keys ?? {}).some(
            // The volume from before a ducking (S8.3) is not shown, so not at the playhead either.
            ([field, list]) => field !== "unducked" && list.some((k) => k.t === t - clip.start),
          ),
        ),
      ) ?? []
  );
}

const EASES: readonly { preset: EasePreset; id: string; label: string }[] = [
  { preset: "ease-in-out", id: "easeInOut", label: "Ease in and out" },
  { preset: "ease-in", id: "easeIn", label: "Ease in" },
  { preset: "ease-out", id: "easeOut", label: "Ease out" },
  { preset: "linear", id: "linear", label: "Linear" },
  { preset: "auto", id: "auto", label: "Smooth" },
  { preset: "hold", id: "hold", label: "Hold" },
];

export const KEYFRAME_ACTIONS: Action[] = [
  {
    id: "keyframes.record",
    label: "Record mode: changes key the property at the playhead",
    group: "Edit",
    icon: "record",
    keys: ["Shift+R"],
    enabled: (ctx) => !ctx.readOnly,
    pressed: (ctx) => ctx.view.get().record,
    run: (ctx) => ctx.view.set({ record: !ctx.view.get().record }),
  },
  ...EASES.map(({ preset, id, label }): Action => ({
    id: `keyframes.easeAt.${id}`,
    label: `Every keyframe at the playhead: ${label}`,
    group: "Edit",
    icon: "ease",
    enabled: (ctx) => !ctx.readOnly && clipsKeyedAtPlayhead(ctx).length > 0,
    reason: (ctx) =>
      ctx.readOnly || clipsKeyedAtPlayhead(ctx).length > 0
        ? null
        : "No selected clip has a keyframe at the playhead",
    run: (ctx) => {
      const clips = clipsKeyedAtPlayhead(ctx).map((c) => c.id);
      if (clips.length === 0) return;
      const result = ctx.store.dispatch({
        type: "keyframe.easeAt",
        payload: { clips, time: playheadOf(ctx), preset },
      });
      if (!result.ok) ctx.notify?.(result.error.message);
    },
  })),
];

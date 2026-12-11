// Actions for audio effects (S8.2, decision 0047): add an equaliser, a compressor or a limiter to
// the selected clips (the palette and the inspector), or, with a `track` or `master` argument
// from the inspector's track and master sections, to that chain. Each is one undo step.

import { createId, type AudioEffectType, type Clip, type Sequence } from "@renderly/core";
import type { Action, ActionContext } from "./registry";

const writable = (ctx: ActionContext) => !ctx.readOnly;

function currentSequence(ctx: ActionContext): Sequence | undefined {
  const project = ctx.store.project;
  return project.sequences.find((s) => s.id === ctx.view.get().sequence) ?? project.sequences[0];
}

/** Selected clips with sound on unlocked audio and video tracks: what audio effects go on. */
export function soundingSelection(ctx: ActionContext): Clip[] {
  const selected = new Set(ctx.view.get().selection);
  const withSound = new Set(ctx.store.project.media.filter((m) => m.audio).map((m) => m.id));
  return (
    currentSequence(ctx)
      ?.tracks.filter((t) => !t.locked && (t.kind === "audio" || t.kind === "video"))
      .flatMap((t) => t.clips)
      .filter((c) => selected.has(c.id) && c.media !== undefined && withSound.has(c.media)) ?? []
  );
}

function add(ctx: ActionContext, type: AudioEffectType, args?: Record<string, unknown>): void {
  let target: Record<string, unknown>;
  if (typeof args?.["track"] === "string") target = { track: args["track"] };
  else if (typeof args?.["master"] === "string") target = { master: args["master"] };
  else {
    const clips = soundingSelection(ctx).map((c) => c.id);
    if (clips.length === 0) {
      ctx.notify?.("Select a clip with sound to add an audio effect to.");
      return;
    }
    target = { clips };
  }
  const result = ctx.store.dispatch({
    type: "audioEffect.add",
    payload: { target, type, id: createId() },
  });
  if (!result.ok) ctx.notify?.(result.error.message);
}

const adder = (id: string, label: string, type: AudioEffectType): Action => ({
  id,
  label,
  group: "Edit",
  icon: "add",
  enabled: writable,
  reason: (ctx) => (ctx.readOnly ? "This project is open read-only." : null),
  run: (ctx, args) => add(ctx, type, args),
});

export const AUDIO_EFFECT_ACTIONS: Action[] = [
  adder("audioEffects.addEq", "Add an equaliser", "audioEq"),
  adder("audioEffects.addCompressor", "Add a compressor", "audioCompressor"),
  adder("audioEffects.addLimiter", "Add a limiter", "audioLimiter"),
];

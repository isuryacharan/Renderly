// Actions for loudness (S8.1): the Loudness dialog, measuring the mix, normalising the mix or the
// selected clips to the target chosen there, and taking normalisations off. Measuring runs as a
// job (the jobs list shows it); the result is one undo step.

import type { Clip } from "@renderly/core";
import type { LoudnessOutcome } from "../audio/loudness";
import type { Action, ActionContext } from "./registry";

const service = (ctx: ActionContext) => ctx.loudness?.service ?? null;
const idle = (ctx: ActionContext) => {
  const s = service(ctx);
  return s !== null && !s.busy;
};

const hasLoudness = (clip: Clip) =>
  clip.components.some((c) => (c as { type: string }).type === "loudness");

/** Selected clips on unlocked tracks that hold a normalisation. */
function normalisedSelection(ctx: ActionContext): Clip[] {
  const sequence = service(ctx)?.sequence();
  const selected = new Set(ctx.view.get().selection);
  return (
    sequence?.tracks
      .filter((track) => !track.locked)
      .flatMap((track) => track.clips.filter((c) => selected.has(c.id) && hasLoudness(c))) ?? []
  );
}

/** Says how it went: a plain toast when it worked, a danger toast when not (cancel: nothing). */
function tell(ctx: ActionContext, outcome: LoudnessOutcome): void {
  if (outcome.ok) ctx.inform?.(outcome.message);
  else if (outcome.message) ctx.notify?.(outcome.message);
}

export const LOUDNESS_ACTIONS: Action[] = [
  {
    id: "loudness.open",
    label: "Loudness",
    group: "Edit",
    icon: "loudness",
    enabled: (ctx) => (ctx.loudness ?? null) !== null,
    run: (ctx) => ctx.loudness?.open(),
  },
  {
    id: "loudness.measureMix",
    label: "Measure the mix's loudness",
    group: "Edit",
    icon: "loudness",
    enabled: idle,
    run: async (ctx) => tell(ctx, await (service(ctx)?.measureMix() ?? { ok: false, message: "" })),
  },
  {
    id: "loudness.normalizeMix",
    label: "Normalise the mix",
    group: "Edit",
    enabled: (ctx) => !ctx.readOnly && idle(ctx),
    run: async (ctx) =>
      tell(ctx, await (service(ctx)?.normalizeMix() ?? { ok: false, message: "" })),
  },
  {
    id: "loudness.normalizeClips",
    label: "Normalise the selected clips",
    group: "Edit",
    enabled: (ctx) =>
      !ctx.readOnly && idle(ctx) && (service(ctx)?.selectedSubjects().length ?? 0) > 0,
    run: async (ctx) =>
      tell(ctx, await (service(ctx)?.normalizeClips() ?? { ok: false, message: "" })),
  },
  {
    id: "loudness.clearClips",
    label: "Clear the selected clips' normalisation",
    group: "Edit",
    enabled: (ctx) => !ctx.readOnly && normalisedSelection(ctx).length > 0,
    run: (ctx) => {
      const sequence = service(ctx)?.sequence();
      const clips = normalisedSelection(ctx).map((c) => c.id);
      if (!sequence || clips.length === 0) return;
      const result = ctx.store.dispatch({
        type: "loudness.clear",
        payload: { sequence: sequence.id, clips },
      });
      if (!result.ok) ctx.notify?.(result.error.message);
    },
  },
  {
    id: "loudness.clearMix",
    label: "Clear the mix's normalisation",
    group: "Edit",
    enabled: (ctx) => !ctx.readOnly && service(ctx)?.sequence()?.loudness !== undefined,
    run: (ctx) => {
      const sequence = service(ctx)?.sequence();
      if (!sequence) return;
      const result = ctx.store.dispatch({
        type: "loudness.clear",
        payload: { sequence: sequence.id, master: true },
      });
      if (!result.ok) ctx.notify?.(result.error.message);
    },
  },
];

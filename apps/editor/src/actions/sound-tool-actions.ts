// Actions for noise reduction and ducking (S8.3, decision 0053). Both listen first, as a job in
// the jobs list, and then change the project in one undo step. No default keys.

import type { Outcome } from "../audio/noise";
import { t } from "../i18n";
import { soundingSelection } from "./audio-effect-actions";
import type { Action, ActionContext } from "./registry";

/** Says how it went: a plain toast when it worked, a danger toast when not (cancel: nothing). */
function tell(ctx: ActionContext, outcome: Outcome | undefined): void {
  if (!outcome?.message) return;
  if (outcome.ok) ctx.inform?.(outcome.message);
  else ctx.notify?.(outcome.message);
}

/** The chain an inspector section names, else the selected clips. */
function chainOf(ctx: ActionContext, args?: Record<string, unknown>) {
  if (typeof args?.["track"] === "string") return { track: args["track"] };
  if (typeof args?.["master"] === "string") return { master: args["master"] };
  return { clips: soundingSelection(ctx).map((c) => c.id) };
}

const readOnly = (ctx: ActionContext) => (ctx.readOnly ? "This project is open read-only." : null);

export const SOUND_TOOL_ACTIONS: Action[] = [
  {
    id: "audioEffects.addNoise",
    label: "Add noise reduction",
    group: "Edit",
    icon: "add",
    enabled: (ctx) => !ctx.readOnly && ctx.noise?.busy === false,
    reason: readOnly,
    run: async (ctx, args) => {
      const target = chainOf(ctx, args);
      if ("clips" in target && target.clips.length === 0) {
        ctx.notify?.("Select a clip with sound to add an audio effect to.");
        return;
      }
      tell(ctx, await ctx.noise?.add(target));
    },
  },
  {
    id: "audioEffects.learnNoise",
    label: "Learn the noise again",
    group: "Edit",
    needsArgs: true,
    enabled: (ctx) => !ctx.readOnly && ctx.noise?.busy === false,
    reason: readOnly,
    run: async (ctx, args) => {
      const id = args?.["id"];
      if (typeof id === "string") tell(ctx, await ctx.noise?.relearn(chainOf(ctx, args), id));
    },
  },
  {
    id: "ducking.run",
    label: "Duck the selected clips under speech",
    group: "Edit",
    icon: "duck",
    enabled: (ctx) =>
      !ctx.readOnly && ctx.ducking?.busy === false && ctx.ducking.problem() === null,
    reason: (ctx) => readOnly(ctx) ?? (ctx.ducking?.busy ? null : (ctx.ducking?.problem() ?? null)),
    run: async (ctx) => tell(ctx, await ctx.ducking?.run()),
  },
  {
    id: "ducking.remove",
    label: "Remove the selected clips' ducking",
    group: "Edit",
    enabled: (ctx) => !ctx.readOnly && (ctx.ducking?.duckedSelection().length ?? 0) > 0,
    reason: readOnly,
    run: (ctx) => {
      const clips = ctx.ducking?.duckedSelection().map((c) => c.id) ?? [];
      if (clips.length === 0) return;
      const result = ctx.store.dispatch({ type: "audio.unduck", payload: { clips } });
      if (!result.ok) ctx.notify?.(result.error.message);
    },
  },
  {
    id: "ducking.voiceFromSelection",
    label: "Use the selected clips as the voice to duck under",
    group: "Edit",
    icon: "microphone",
    enabled: (ctx) => ctx.ducking != null && soundingSelection(ctx).length > 0,
    run: (ctx) => {
      if (!ctx.ducking?.voiceFromSelection()) return;
      const { voice } = ctx.ducking;
      if ("clips" in voice) ctx.inform?.(t("ducking.voiceSet", { count: voice.clips.length }));
    },
  },
];

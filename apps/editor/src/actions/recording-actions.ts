// Actions for recording and beats (S8.4): the voice-over bar, its microphone and its take, and
// marking the beats of the selected clips' sound as clip markers. No default keys: the record
// button sits in the bar, and people can give any of these a key in the keymap editor.

import { isBeatMarker, type Clip } from "@renderly/core";
import { t } from "../i18n";
import type { Action, ActionContext } from "./registry";

const voice = (ctx: ActionContext) => ctx.voiceOver?.service ?? null;

/** Selected clips on unlocked tracks that have beat markers. */
function markedSelection(ctx: ActionContext): Clip[] {
  const { selection, sequence } = ctx.view.get();
  const selected = new Set(selection);
  return (
    ctx.store.project.sequences
      .find((s) => s.id === sequence)
      ?.tracks.filter((track) => !track.locked)
      .flatMap((track) =>
        track.clips.filter((c) => selected.has(c.id) && c.markers?.some(isBeatMarker)),
      ) ?? []
  );
}

export const RECORDING_ACTIONS: Action[] = [
  {
    id: "voiceOver.open",
    label: "Record a voice-over",
    group: "Edit",
    icon: "microphone",
    enabled: (ctx) => ctx.voiceOver != null && (ctx.voiceOver.open || !ctx.readOnly),
    pressed: (ctx) => ctx.voiceOver?.open ?? false,
    run: (ctx) => ctx.voiceOver?.setOpen(!ctx.voiceOver.open),
  },
  {
    id: "voiceOver.microphone",
    label: "Turn on the microphone",
    group: "Edit",
    icon: "microphone",
    enabled: (ctx) => ctx.voiceOver?.open === true && voice(ctx)?.state === "off" && !ctx.readOnly,
    run: (ctx) => void voice(ctx)?.turnOn(),
  },
  {
    id: "voiceOver.record",
    label: "Start recording",
    group: "Edit",
    icon: "record",
    enabled: (ctx) => voice(ctx)?.state === "ready" && voice(ctx)?.blocked() === null,
    reason: (ctx) => (voice(ctx)?.state === "ready" ? (voice(ctx)?.blocked() ?? null) : null),
    run: (ctx) => void voice(ctx)?.record(),
  },
  {
    id: "voiceOver.stop",
    label: "Stop recording",
    group: "Edit",
    icon: "stop",
    enabled: (ctx) => ["counting", "recording"].includes(voice(ctx)?.state ?? "off"),
    run: (ctx) => void voice(ctx)?.stop(),
  },
  {
    id: "beats.mark",
    label: "Mark the beats of the selected clips",
    group: "Edit",
    icon: "beats",
    enabled: (ctx) => !ctx.readOnly && ctx.beats?.busy === false && ctx.beats.targets().length > 0,
    reason: (ctx) =>
      ctx.beats && !ctx.beats.busy && ctx.beats.targets().length === 0
        ? t("beats.error.noClips")
        : null,
    run: async (ctx) => {
      const outcome = await ctx.beats?.mark();
      if (!outcome?.message) return;
      if (outcome.ok) ctx.inform?.(outcome.message);
      else ctx.notify?.(outcome.message);
    },
  },
  {
    id: "beats.remove",
    label: "Remove beat markers from the selected clips",
    group: "Edit",
    enabled: (ctx) => !ctx.readOnly && markedSelection(ctx).length > 0,
    run: (ctx) => {
      const clips = markedSelection(ctx).map((c) => ({ clip: c.id, beats: [] }));
      if (clips.length === 0) return;
      const result = ctx.store.dispatch({ type: "clipMarker.setBeats", payload: { clips } });
      if (!result.ok) ctx.notify?.(result.error.message);
    },
  },
];

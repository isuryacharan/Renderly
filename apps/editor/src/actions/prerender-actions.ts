// Actions for rendered parts (S9.3, decision 0055): render the selection for smooth playback, let
// parts that cannot play smoothly be rendered by themselves, and delete what was rendered. Only
// playback reads rendered parts; export never does.

import { markedRange } from "@renderly/core";
import { t } from "../i18n";
import { prerender } from "../prerender/prerender";
import type { Action, ActionContext } from "./registry";

/** What "render" means now: the selected clips' span, else the marked range, else the playhead. */
function chosen(ctx: ActionContext): { from: number; to: number } | null {
  const { project } = ctx.store;
  const { selection, sequence: open, playhead } = ctx.view.get();
  const sequence = project.sequences.find((s) => s.id === open) ?? project.sequences[0];
  if (!sequence) return null;
  const ids = new Set(selection);
  const clips = sequence.tracks.flatMap((track) => track.clips.filter((clip) => ids.has(clip.id)));
  if (clips.length > 0)
    return {
      from: Math.min(...clips.map((clip) => clip.start)),
      to: Math.max(...clips.map((clip) => clip.start + clip.duration)),
    };
  if (sequence.range) return markedRange(sequence);
  return { from: playhead, to: playhead + 1 };
}

export const PRERENDER_ACTIONS: Action[] = [
  {
    id: "prerender.render",
    label: "Render the selection for playback",
    group: "Playback",
    icon: "render",
    enabled: (ctx) => prerender !== null && !ctx.readOnly && prerender.supported,
    reason: () => (prerender && !prerender.supported ? t("prerender.unsupported") : null),
    run: async (ctx) => {
      const range = chosen(ctx);
      if (!prerender || !range) return;
      const count = await prerender.render(range.from, range.to);
      if (count === null) ctx.notify?.(t("prerender.empty"), "info");
      else if (count === 0) ctx.notify?.(t("prerender.nothing"), "info");
      else ctx.inform?.(t("prerender.started", { count }));
    },
  },
  {
    id: "prerender.auto",
    label: "Render slow parts automatically",
    group: "Playback",
    icon: "render",
    enabled: () => prerender !== null && prerender.supported,
    reason: () => (prerender && !prerender.supported ? t("prerender.unsupported") : null),
    pressed: () => prerender?.automatic ?? false,
    run: (ctx) => {
      if (!prerender) return;
      prerender.setAutomatic(!prerender.automatic);
      ctx.inform?.(t(prerender.automatic ? "prerender.autoOn" : "prerender.autoOff"));
    },
  },
  {
    id: "prerender.clear",
    label: "Delete rendered parts",
    group: "Playback",
    icon: "delete",
    enabled: (ctx) => prerender !== null && !ctx.readOnly && prerender.count > 0,
    run: async (ctx) => {
      const count = (await prerender?.clear()) ?? 0;
      ctx.inform?.(t("prerender.deleted", { count }));
    },
  },
];

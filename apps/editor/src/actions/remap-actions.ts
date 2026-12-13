// Time remap actions (S9.6, decision 0056): keying a clip's source time, and its curve in the
// graph editor.

import { canRemap, isRemapped, isStill, type Clip } from "@renderly/core";
import { REMAP_PROPERTY } from "../graph/properties";
import { graphState } from "../graph/state";
import { t } from "../i18n";
import type { Action, ActionContext } from "./registry";

/** The selected clips on unlocked tracks that have a source time: video, sound, compounds. */
export function remappable(ctx: ActionContext): Clip[] {
  const { selection, sequence: id, source } = ctx.view.get();
  if (source) return [];
  const sequence =
    ctx.store.project.sequences.find((s) => s.id === id) ?? ctx.store.project.sequences[0];
  const selected = new Set(selection);
  return (
    sequence?.tracks
      .filter((track) => !track.locked)
      .flatMap((track) => track.clips)
      .filter(
        (clip) => selected.has(clip.id) && canRemap(clip) && !isStill(ctx.store.project, clip),
      ) ?? []
  );
}

const allRemapped = (ctx: ActionContext) => {
  const clips = remappable(ctx);
  return clips.length > 0 && clips.every(isRemapped);
};

export const REMAP_ACTIONS: readonly Action[] = [
  {
    id: "clip.remap",
    label: "Remap the time of the selected clips",
    group: "Timeline",
    icon: "time-remap",
    enabled: (ctx) => !ctx.readOnly && remappable(ctx).length > 0,
    reason: (ctx) => (remappable(ctx).length > 0 ? null : t("inspector.speed.remapWhy.select")),
    pressed: allRemapped,
    run: (ctx) => {
      const clips = remappable(ctx).map((c) => c.id);
      if (clips.length === 0) return;
      const result = ctx.store.dispatch({
        type: "clip.remap",
        payload: { clips, on: !allRemapped(ctx) },
      });
      if (!result.ok) ctx.notify?.(result.error.message, "danger");
    },
  },
  {
    id: "clip.remapGraph",
    label: "Edit the time remap in the graph editor",
    group: "Timeline",
    icon: "graph-editor",
    enabled: (ctx) => remappable(ctx).some(isRemapped),
    reason: (ctx) => (remappable(ctx).some(isRemapped) ? null : t("inspector.speed.remapWhy.none")),
    run: () => graphState.set({ property: REMAP_PROPERTY, open: true }),
  },
];

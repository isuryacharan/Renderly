// The effects library's actions (S3.4): apply an item to the selected clips, add it to the clip
// under the playhead, and mark it a favourite. Each runs with the item's key from its tile, so
// they take no keys and stay out of the palette. Registered with the other editor actions.

import { applyEffect, playheadTarget, selectedTargets } from "../effects/apply";
import { libraryPrefs } from "../effects/prefs";
import type { Action, ActionContext } from "./registry";

const writable = (ctx: ActionContext) => !ctx.readOnly;
const keyArg = (args?: Record<string, unknown>) =>
  typeof args?.["key"] === "string" ? args["key"] : null;

function apply(ctx: ActionContext, key: string | null, clips: string[], none: string): void {
  if (!key) return;
  if (clips.length === 0) {
    ctx.notify?.(none);
    return;
  }
  const result = applyEffect(ctx.store, key, clips);
  if (!result.ok) ctx.notify?.(result.message);
  // The preview of the item hovered is now the clip's own effect: stop showing it twice.
  ctx.link?.previewEffect(null);
}

export const EFFECT_ACTIONS: Action[] = [
  {
    id: "effects.apply",
    needsArgs: true,
    label: "Apply to the selected clips",
    group: "Edit",
    icon: "effect",
    enabled: writable,
    run: (ctx, args) =>
      apply(
        ctx,
        keyArg(args),
        selectedTargets(ctx.store, ctx.view),
        "Select a clip or an adjustment layer to apply the effect to.",
      ),
  },
  {
    id: "effects.addAtPlayhead",
    needsArgs: true,
    label: "Add to the clip at the playhead",
    group: "Edit",
    icon: "add",
    enabled: writable,
    run: (ctx, args) => {
      const clip = playheadTarget(ctx.store, ctx.view);
      apply(
        ctx,
        keyArg(args),
        clip ? [clip] : [],
        "Put the playhead over a clip to add the effect.",
      );
    },
  },
  {
    id: "effects.favourite",
    needsArgs: true,
    label: "Favourite",
    group: "Edit",
    icon: "favourite",
    run: (_ctx, args) => {
      const key = keyArg(args);
      if (key) libraryPrefs.toggleFavourite(key);
    },
  },
];

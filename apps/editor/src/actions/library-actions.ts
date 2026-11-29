// The library's Transitions and LUTs tabs (owner's requests of 2026-11-30): apply a transition to
// the cuts after the selected clips or to the cut nearest the playhead; apply a LUT to the selected
// clips or to the clip under the playhead; import a `.cube` file into the project. The tile actions
// run with the item's key from its tile, so they take no keys and stay out of the palette.
// Favourites go through `effects.favourite`, shared by every tab.

import { playheadTarget, selectedTargets } from "../effects/apply";
import {
  applyTransition,
  transitionClickTargets,
  transitionPlayheadTarget,
} from "../effects/transition-apply";
import type { Action, ActionContext } from "./registry";

const writable = (ctx: ActionContext) => !ctx.readOnly;
const keyArg = (args?: Record<string, unknown>) =>
  typeof args?.["key"] === "string" ? args["key"] : null;

function transition(ctx: ActionContext, key: string | null, clips: string[], none: string): void {
  if (!key) return;
  if (clips.length === 0) {
    ctx.notify?.(none);
    return;
  }
  const result = applyTransition(ctx.store, key, clips);
  if (!result.ok) ctx.notify?.(result.message);
}

async function lut(ctx: ActionContext, key: string | null, clips: string[], none: string) {
  if (!key || !ctx.luts) return;
  if (clips.length === 0) {
    ctx.notify?.(none);
    return;
  }
  const result = await ctx.luts.apply(key, clips);
  if (!result.ok) ctx.notify?.(result.message);
}

export const LIBRARY_ACTIONS: Action[] = [
  {
    id: "transitions.apply",
    needsArgs: true,
    label: "Add after the selected clips",
    group: "Edit",
    icon: "crossfade",
    enabled: writable,
    run: (ctx, args) =>
      transition(
        ctx,
        keyArg(args),
        transitionClickTargets(ctx.store, ctx.view),
        "Select a clip that another clip follows to add the transition after it.",
      ),
  },
  {
    id: "transitions.addAtPlayhead",
    needsArgs: true,
    label: "Add to the cut nearest the playhead",
    group: "Edit",
    icon: "add",
    enabled: writable,
    run: (ctx, args) => {
      const clip = transitionPlayheadTarget(ctx.store, ctx.view);
      transition(
        ctx,
        keyArg(args),
        clip ? [clip] : [],
        "Put two picture clips end to end to add a transition between them.",
      );
    },
  },
  {
    id: "luts.apply",
    needsArgs: true,
    label: "Apply to the selected clips",
    group: "Edit",
    icon: "image",
    enabled: (ctx) => writable(ctx) && Boolean(ctx.luts),
    run: (ctx, args) =>
      lut(
        ctx,
        keyArg(args),
        selectedTargets(ctx.store, ctx.view),
        "Select a clip or an adjustment layer to apply the LUT to.",
      ),
  },
  {
    id: "luts.addAtPlayhead",
    needsArgs: true,
    label: "Apply to the clip at the playhead",
    group: "Edit",
    icon: "add",
    enabled: (ctx) => writable(ctx) && Boolean(ctx.luts),
    run: (ctx, args) => {
      const clip = playheadTarget(ctx.store, ctx.view);
      return lut(
        ctx,
        keyArg(args),
        clip ? [clip] : [],
        "Put the playhead over a clip to apply the LUT.",
      );
    },
  },
  {
    id: "luts.import",
    label: "Import a LUT",
    group: "Media",
    icon: "import",
    enabled: (ctx) => writable(ctx) && Boolean(ctx.luts),
    run: (ctx) => ctx.luts?.importFile(),
  },
];

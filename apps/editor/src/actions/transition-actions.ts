// Transition actions (S3.3): put a transition on the cut at the end of the selected clips, put one
// transition on every cut of the sequence (one undo step), take transitions off. The transition
// itself is picked in the inspector's Transition section; adding starts with the crossfade.

import {
  clipEnd,
  secondsToFlicks,
  transitionOf,
  type Clip,
  type Sequence,
  type TransitionComponent,
} from "@renderly/core";
import { DEFAULT_TRANSITION, transitionLibrary } from "../effects/transitions";
import type { Action, ActionContext } from "./registry";

const sequenceOf = (ctx: ActionContext): Sequence | undefined => {
  const id = ctx.view.get().sequence;
  return ctx.store.project.sequences.find((s) => s.id === id) ?? ctx.store.project.sequences[0];
};

/** Selected picture clips on unlocked video tracks that another clip directly follows. */
function selectedCuts(ctx: ActionContext): Clip[] {
  const selected = new Set(ctx.view.get().selection);
  return (
    sequenceOf(ctx)
      ?.tracks.filter((t) => t.kind === "video" && !t.locked)
      .flatMap((t) =>
        t.clips.filter((c, i) => {
          const next = t.clips[i + 1];
          return (
            selected.has(c.id) &&
            c.media !== undefined &&
            next !== undefined &&
            next.media !== undefined &&
            next.start === clipEnd(c)
          );
        }),
      ) ?? []
  );
}

/** Selected clips that have a transition. */
const withTransition = (ctx: ActionContext) =>
  (sequenceOf(ctx)?.tracks ?? [])
    .filter((t) => !t.locked)
    .flatMap((t) => t.clips)
    .filter((c) => ctx.view.get().selection.includes(c.id) && transitionOf(c) !== undefined);

/**
 * The payload fields of a transition: `key`'s item with its defaults (length in whole frames is
 * the command's job), or, given a clip's transition, a copy of it.
 */
export function transitionFields(
  key: string,
  from?: TransitionComponent,
): Record<string, unknown> | null {
  if (from)
    return {
      pack: from.pack,
      item: from.item,
      version: from.version,
      duration: from.duration,
      overlap: from.overlap,
      easing: from.easing,
      params: from.params,
    };
  // From the index when the pack is not here yet: the project using it fetches it (ProjectPacks).
  const item = transitionLibrary.info(key);
  if (!item) return null;
  return {
    pack: item.pack,
    item: item.item,
    version: item.version,
    ...(item.hash ? { hash: item.hash } : {}),
    duration: secondsToFlicks(item.defaultDuration),
    overlap: item.overlap,
    easing: item.easing,
  };
}

export const TRANSITION_ACTIONS: Action[] = [
  {
    id: "transition.add",
    label: "Add a transition at the end of the selected clips",
    group: "Edit",
    icon: "crossfade",
    keys: ["Shift+T"],
    enabled: (ctx) => !ctx.readOnly && selectedCuts(ctx).length > 0,
    run: (ctx) => {
      const clips = selectedCuts(ctx).map((c) => c.id);
      const fields = transitionFields(DEFAULT_TRANSITION);
      if (!fields || clips.length === 0) return;
      const result = ctx.store.dispatch({ type: "transition.add", payload: { clips, ...fields } });
      if (!result.ok) ctx.notify?.(result.error.message);
    },
  },
  {
    id: "transition.applyToAll",
    label: "Apply the transition to every cut",
    group: "Edit",
    icon: "crossfade",
    enabled: (ctx) => !ctx.readOnly && sequenceOf(ctx) !== undefined,
    run: (ctx) => {
      const sequence = sequenceOf(ctx);
      if (!sequence) return;
      // The selected clip's transition, else the crossfade.
      const source = withTransition(ctx)[0];
      const own = source && transitionOf(source);
      const fields = transitionFields(DEFAULT_TRANSITION, own);
      if (!fields) return;
      if (own && !own.pack.startsWith("builtin.")) {
        const pinned = ctx.store.project.packs.find(
          (p) => p.id === own.pack && p.version === own.version,
        );
        if (pinned) fields["hash"] = pinned.hash;
      }
      const result = ctx.store.dispatch({
        type: "transition.applyToAll",
        payload: { sequence: sequence.id, ...fields },
      });
      if (!result.ok) ctx.notify?.(result.error.message);
    },
  },
  {
    id: "transition.remove",
    label: "Remove the transitions of the selected clips",
    group: "Edit",
    icon: "delete",
    enabled: (ctx) => !ctx.readOnly && withTransition(ctx).length > 0,
    run: (ctx) => {
      const clips = withTransition(ctx).map((c) => c.id);
      const result = ctx.store.dispatch({ type: "transition.remove", payload: { clips } });
      if (!result.ok) ctx.notify?.(result.error.message);
    },
  },
];

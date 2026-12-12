// Property links (S7.6): the expression of a property (from its row in the inspector), turning a
// text into a counter, and staggering the selected clips.

import { isText, type Clip, type Expression } from "@renderly/core";
import { t } from "../i18n";
import type { Action, ActionContext, ExpressionEditTarget } from "./registry";

/** The selected clips on unlocked tracks, in the order they were selected. */
export function staggerable(ctx: ActionContext): string[] {
  const { selection, sequence: id, source } = ctx.view.get();
  const sequence =
    ctx.store.project.sequences.find((s) => s.id === id) ?? ctx.store.project.sequences[0];
  if (!sequence || source) return [];
  const free = new Set(
    sequence.tracks
      .filter((track) => !track.locked && !track.magnetic)
      .flatMap((track) => track.clips.map((c) => c.id)),
  );
  return selection.filter((clip) => free.has(clip));
}

const target = (args?: Record<string, unknown>) => args?.["target"] as ExpressionEditTarget;

const hasCounter = (clip: Clip) =>
  clip.components.some((c) => (c as { type: string }).type === "counter");

function selectedTexts(ctx: ActionContext): Clip[] {
  const selected = new Set(ctx.view.get().selection);
  return ctx.store.project.sequences
    .flatMap((s) => s.tracks)
    .filter((track) => !track.locked)
    .flatMap((track) => track.clips)
    .filter((clip) => selected.has(clip.id) && isText(clip));
}

export const LINK_ACTIONS: Action[] = [
  {
    id: "expression.edit",
    label: "Expression or link…",
    group: "Edit",
    icon: "expression",
    needsArgs: true,
    enabled: (ctx) => !ctx.readOnly && (ctx.links ?? null) !== null,
    run: (ctx, args) => ctx.links?.edit(target(args)),
  },
  {
    id: "expression.remove",
    label: "Remove the expression",
    group: "Edit",
    icon: "close",
    needsArgs: true,
    enabled: (ctx) => !ctx.readOnly,
    run: (ctx, args) => {
      const { clips, component, effect, paths } = target(args);
      let problem: string | null = null;
      ctx.store.transaction(t("links.step.remove"), () => {
        for (const id of clips)
          for (const path of paths) {
            const held = (
              ctx.store.project.sequences
                .flatMap((s) => s.tracks.flatMap((track) => track.clips))
                .find((c) => c.id === id)?.components as
                { type: string; id?: string; exprs?: Record<string, Expression> }[] | undefined
            )?.some(
              (c) =>
                c.type === component &&
                (effect === undefined || c.id === effect) &&
                c.exprs?.[path],
            );
            if (!held) continue;
            const result = ctx.store.dispatch({
              type: "expr.remove",
              payload: {
                clip: id,
                component,
                ...(effect === undefined ? {} : { effect }),
                path,
              },
            });
            if (!result.ok) {
              problem = result.error.message;
              return false;
            }
          }
        return true;
      });
      if (problem) ctx.notify?.(problem);
    },
  },
  {
    id: "clip.stagger",
    label: "Stagger the selected clips…",
    group: "Timeline",
    icon: "stagger",
    enabled: (ctx) => !ctx.readOnly && (ctx.links ?? null) !== null && staggerable(ctx).length > 1,
    reason: () => "Select two or more clips on tracks whose magnet is off",
    run: (ctx) => ctx.links?.stagger(),
  },
  {
    id: "text.counter",
    label: "Show a counting number instead of the text",
    group: "Edit",
    icon: "expression",
    enabled: (ctx) => !ctx.readOnly && selectedTexts(ctx).length > 0,
    pressed: (ctx) => {
      const texts = selectedTexts(ctx);
      return texts.length > 0 && texts.every(hasCounter);
    },
    run: (ctx) => {
      // An edit running in the viewer ends first: its words are about to be replaced.
      ctx.textEditing?.commit();
      const texts = selectedTexts(ctx);
      const result = ctx.store.dispatch({
        type: "text.setCounter",
        payload: {
          clips: texts.map((c) => c.id),
          counter: texts.every(hasCounter) ? null : {},
        },
      });
      if (!result.ok) ctx.notify?.(result.error.message);
    },
  },
];

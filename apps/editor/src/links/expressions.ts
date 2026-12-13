// The inspector's side of property expressions (S7.6): the state a property row shows (its
// expression, or that it can have one) and the actions it runs (link-actions.ts).

import { isLive, propertyOf, type Clip, type Expression, type LinkBinding } from "@renderly/core";
import type { ExpressionState } from "@renderly/ui/react";
import { useActions } from "../actions/react";
import type { ExpressionEditTarget } from "../actions/registry";
import { pathWords, usesValue } from "./properties";

type Component = Record<string, unknown> & {
  type: string;
  id?: string;
  exprs?: Record<string, Expression>;
};

/** What a link reads, on one line. */
const linkWords = (name: string, binding: LinkBinding) =>
  isLive(binding)
    ? `${name}: ${pathWords(`${binding.component}.${binding.path}`)}`
    : `${name}: a kept curve`;

/**
 * Gives the expression state of a component's numbers on `clips`. `components` are the clips'
 * own (as stored), in the same order; `target` names the component for the commands.
 */
export function useExpressions(
  clips: readonly Clip[],
  components: readonly (Record<string, unknown> | undefined)[],
  target: { component: string; effect?: string | undefined },
) {
  const actions = useActions();
  /** `paths` move together (a linked scale is both axes); `unstored`: a value to store first. */
  return (paths: readonly string[], unstored?: unknown): ExpressionState | undefined => {
    const typed = components.map(
      (c) => ({ ...c, type: target.component }) as Component | undefined,
    );
    if (clips.length === 0 || paths.length === 0) return undefined;
    if (
      unstored === undefined &&
      !typed.every((c) => c && paths.every((path) => propertyOf(c, path) !== null))
    )
      return undefined;
    const held = typed.map((c) => paths.map((path) => c?.exprs?.[path]));
    const sources = new Set(held.flat().map((e) => e?.source));
    const first = held.flat().find((e) => e !== undefined);
    const args: ExpressionEditTarget = {
      clips: clips.map((c) => c.id),
      component: target.component,
      ...(target.effect === undefined ? {} : { effect: target.effect }),
      paths: [...paths],
      ...(unstored === undefined ? {} : { unstored }),
    };
    return {
      ...(first ? { source: sources.size === 1 ? first.source : null } : {}),
      ...(first
        ? {
            detail: Object.entries(first.links)
              .map(([name, binding]) => linkWords(name, binding))
              .join("\n"),
            usesValue: sources.size === 1 && usesValue(first.source),
          }
        : {}),
      onEdit: () => actions.run("expression.edit", { target: args }),
      onRemove: () => actions.run("expression.remove", { target: args }),
      onSound: (row) => actions.run("keyframes.fromSound", { target: args, row }),
    };
  };
}

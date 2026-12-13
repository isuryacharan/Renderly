// What the editor says about linkable numbers (S7.6): which ones a clip has, their names, and
// what the inspector shows of a clip whose numbers follow expressions. Which numbers exist comes
// from core's component registry, so a new component's fields turn up here by themselves.

import {
  hasPicture,
  componentDefaults,
  componentTypes,
  drivablePaths,
  drivenClip,
  effectItemKey,
  ITEM_COMPONENTS,
  propertyOf,
  type Clip,
  type Expression,
  type Key,
  type Project,
  type Sequence,
} from "@renderly/core";
import { effectLibrary } from "../effects/library";

type Component = Record<string, unknown> & {
  type: string;
  id?: string;
  keys?: Record<string, Key[]>;
  exprs?: Record<string, Expression>;
};

export interface LinkableProperty {
  component: string;
  effect?: string;
  path: string;
  label: string;
}

const words = (name: string) =>
  name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]/g, " ")
    .toLowerCase();

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A path in plain words: "position.x" is "position X", "style.strokes.0.width" "strokes 1 width". */
export function pathWords(path: string): string {
  return path
    .split(".")
    .filter((part, i) => !(i === 0 && (part === "style" || part === "params")))
    .map((part) =>
      /^\d+$/.test(part)
        ? String(Number(part) + 1)
        : /^[xy]$/.test(part)
          ? part.toUpperCase()
          : words(part),
    )
    .join(" ");
}

function componentName(component: Component, nth: number): string {
  if ((ITEM_COMPONENTS as readonly string[]).includes(component.type)) {
    const use = component as unknown as { pack: string; item: string; version: string };
    return effectLibrary.info(effectItemKey(use))?.name ?? use.item;
  }
  return sentence(words(component.type)) + (nth > 0 ? ` ${nth + 1}` : "");
}

/** Every number of a clip a link can read, named. */
export function linkableProperties(project: Project, clip: Clip): LinkableProperty[] {
  const held = clip.components as unknown as Component[];
  const media = project.media.find((m) => m.id === clip.media);
  // The components every such clip has, held or not (one it does not hold reads as its defaults).
  const implied = [
    ...(clip.media === undefined || (media && hasPicture(media)) ? ["transform"] : []),
    ...(media?.audio ? ["audio"] : []),
  ].filter((type) => componentTypes().includes(type) && !held.some((c) => c.type === type));
  const all = [...implied.map((type) => componentDefaults(type) as Component), ...held];
  const seen = new Map<string, number>();
  return all.flatMap((component) => {
    const nth = seen.get(component.type) ?? 0;
    seen.set(component.type, nth + 1);
    const name = componentName(component, nth);
    return drivablePaths(component).map((path) => ({
      component: component.type,
      ...(component.id === undefined ? {} : { effect: component.id }),
      path,
      label: `${name}: ${pathWords(path)}`,
    }));
  });
}

/** Whether an expression starts from the property's own value (its keys or its setting). */
export const usesValue = (source: string) => /\bvalue\b/.test(source);

/**
 * A clip as the inspector shows it: numbers that follow an expression show what it gives, except
 * where it starts from the property's own value; that one is shown, as it can still be changed.
 */
export function shownClip(sequence: Sequence | undefined, clip: Clip): Clip {
  const stored = clip.components as unknown as Component[];
  if (!sequence || !stored.some((c) => c.exprs)) return clip;
  const driven = drivenClip<Clip>(sequence, clip.id);
  if (!driven) return clip;
  const components = (driven.components as unknown as Component[]).map((component, i) => {
    const own = stored[i];
    const keys = { ...component.keys };
    for (const [path, expr] of Object.entries(own?.exprs ?? {})) {
      const property = usesValue(expr.source) && own ? propertyOf(own, path) : null;
      const [first, ...rest] = (property && keys[property.list]) || [];
      if (!property || !first) continue;
      const drive = (first.drive ?? []).map((d, axis) =>
        axis === (property.axis ?? 0) ? null : d,
      );
      keys[property.list] = [{ ...first, drive }, ...rest];
    }
    return { ...component, ...(component.keys ? { keys } : {}) };
  });
  return { ...clip, components: components as unknown as Clip["components"] };
}

/** True when an expression drives one of a component's `fields` (or an axis of one). */
export const followsExpression = (
  clip: { components: readonly unknown[] } | undefined,
  type: string,
  fields: readonly string[],
) =>
  ((clip?.components ?? []) as readonly Component[]).some(
    (c) =>
      c.type === type &&
      Object.keys(c.exprs ?? {}).some((path) => fields.includes(path.split(".")[0] as string)),
  );

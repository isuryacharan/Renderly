// Commands for property links (S7.6, decision 0044): set or remove a property's expression, and
// the counter of a text clip. What a command would break in the whole sequence (a cycle, a chain
// too long) is refused by `settleLinks`, which runs after every command.

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { componentDefaults, ITEM_COMPONENTS, LinkBinding, type Expression } from "./components";
import { componentOn, repeatableOn } from "./keyframe-commands";
import { isLive, linkNameProblem, namedComponent, parseProperty, propertyOf } from "./links";
import { maskOn } from "./mask-target";
import { Id, type Project } from "./schema";
import { COUNTER_GROUPINGS } from "./text-schema";
import { MAX_EXPRESSION_LENGTH } from "@renderly/expr";

type Component = Record<string, unknown> & { type: string; exprs?: Record<string, Expression> };

function locate(project: Draft<Project>, id: string, path: string) {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (!clip) continue;
      if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, path);
      return { sequence, track, clip };
    }
  throw new CommandError("not-found", `No clip ${id}`, path);
}

const Target = {
  clip: Id,
  component: z.string().min(1),
  /** The id of an effect, an audio effect or a mask (left out for a mask: the first). */
  effect: Id.optional(),
  /** One number: a field ("opacity", an effect's "params.amount") or a pair's axis ("position.x"). */
  path: z.string().min(1).max(128),
};

/**
 * Sets or replaces a property's expression. `links` bind the names it uses to other clips'
 * numbers. The component is added with its defaults when the clip has none. The expression sees
 * the property's own value (its keys or its setting) as `value`.
 */
export const SetExpression = defineCommand({
  type: "expr.set",
  payload: z.strictObject({
    ...Target,
    source: z.string().trim().min(1).max(MAX_EXPRESSION_LENGTH),
    links: z.record(z.string(), LinkBinding).default({}),
  }),
  label: ({ path, links, source }) =>
    Object.keys(links).length === 1 && source === Object.keys(links)[0]
      ? `Link ${path}`
      : `Set the expression of ${path}`,
  apply: (project, { clip: id, component: type, effect, path, source, links }) => {
    const { sequence, clip } = locate(project, id, "clip");
    const component = (
      type === "mask"
        ? maskOn(clip, effect, true)
        : effect !== undefined
          ? repeatableOn(clip, type, effect)
          : componentOn(clip, type)
    ) as Component;
    if (!propertyOf(component, path))
      throw new CommandError(
        "rejected",
        ITEM_COMPONENTS.includes(type) && path.startsWith("params.")
          ? `The ${type} has no number stored there; set it first`
          : `${type}.${path} is not a number an expression can drive`,
        "path",
      );
    for (const [name, binding] of Object.entries(links)) {
      const problem = linkNameProblem(name);
      if (problem) throw new CommandError("rejected", problem, `links.${name}`);
      if (!isLive(binding)) continue;
      const target = sequence.tracks.flatMap((t) => t.clips).find((c) => c.id === binding.clip);
      if (!target)
        throw new CommandError(
          "not-found",
          `${name} links to a clip that is not in this sequence`,
          `links.${name}`,
        );
      const held = namedComponent(target, binding.component, binding.effect);
      if (!held || !propertyOf(held, binding.path))
        throw new CommandError(
          "rejected",
          `${name} links to ${binding.component}.${binding.path}, which is not a number of that clip`,
          `links.${name}`,
        );
    }
    const parsed = parseProperty({ source, links });
    if (!parsed.ok)
      throw new CommandError(
        "rejected",
        `${parsed.error.message} (at character ${parsed.error.offset + 1})`,
        "source",
      );
    const old = component.exprs?.[path];
    (component.exprs ??= {})[path] = {
      source,
      links: JSON.parse(JSON.stringify(links)) as Record<string, LinkBinding>,
      // The right half of a split goes on counting time from where the left one did.
      ...(old?.offset !== undefined ? { offset: old.offset } : {}),
      ...(old?.seed !== undefined ? { seed: old.seed } : {}),
    };
  },
});

/** Takes a property's expression away: it goes back to its keys or its setting. */
export const RemoveExpression = defineCommand({
  type: "expr.remove",
  payload: z.strictObject(Target),
  label: ({ path }) => `Remove the expression of ${path}`,
  apply: (project, { clip: id, component: type, effect, path }) => {
    const { clip } = locate(project, id, "clip");
    const component = (clip.components as Component[]).find(
      (c) => c.type === type && (effect === undefined || c["id"] === effect) && c.exprs?.[path],
    );
    if (!component?.exprs)
      throw new CommandError("not-found", `${type}.${path} has no expression`, "path");
    Reflect.deleteProperty(component.exprs, path);
    if (Object.keys(component.exprs).length === 0) delete component.exprs;
  },
});

/**
 * Makes text clips count: their words become a number (the `counter` component), which keys or an
 * expression move through `component.setMany`, the keyframe commands and `expr.set`. Fields left
 * out keep their value; null takes the counter away and the text shows its words again.
 */
export const SetCounter = defineCommand({
  type: "text.setCounter",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    counter: z
      .strictObject({
        value: z.number().optional(),
        decimals: z.int().optional(),
        prefix: z.string().optional(),
        suffix: z.string().optional(),
        grouping: z.enum(COUNTER_GROUPINGS).optional(),
      })
      .nullable(),
  }),
  label: ({ counter }) => (counter === null ? "Remove the counter" : "Change the counter"),
  apply: (project, { clips, counter }) => {
    for (const id of clips) {
      const { track, clip } = locate(project, id, "clips");
      const components = clip.components as Component[];
      if (track.kind !== "text" || !components.some((c) => c.type === "text"))
        throw new CommandError("rejected", `Clip ${id} is not a text clip`, "clips");
      const at = components.findIndex((c) => c.type === "counter");
      if (counter === null) {
        if (at >= 0) components.splice(at, 1);
        continue;
      }
      if (at < 0) components.push(componentDefaults("counter") as Component);
      const target = components[at < 0 ? components.length - 1 : at] as Component;
      for (const [field, value] of Object.entries(counter))
        if (value !== undefined) target[field] = value;
    }
  },
});

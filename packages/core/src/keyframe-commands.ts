// Keyframe commands: add (several fields of several clips at one time, as one step), remove,
// move and ease. Times in payloads are timeline flicks; keys are stored in clip time. Adding a key
// never changes the motion (keyframes.ts `insertKey`): it only marks the value already there.

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { componentDefaults, componentTypes, REPEATABLE_COMPONENTS } from "./components";
import {
  applyBezier,
  applyEase,
  colourToKey,
  insertKey,
  isHexColour,
  keyToColour,
  type Key,
  type KeyValue,
} from "./keyframes";
import { getPath, hasPath, setPath } from "./paths";
import { Flicks, Id, type Clip, type Project } from "./schema";

type DClip = Draft<Clip>;
type Component = Record<string, unknown> & { keys?: Record<string, Key[]> };

function findClip(project: Draft<Project>, id: string): DClip {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip) {
        if (track.locked)
          throw new CommandError("rejected", `Track ${track.id} is locked`, "clips");
        return clip;
      }
    }
  throw new CommandError("not-found", `No clip ${id}`, "clips");
}

/** The component of `type` on a clip, added with its defaults when the clip has none. */
export function componentOn(clip: DClip, type: string): Component {
  if (!componentTypes().includes(type))
    throw new CommandError("not-found", `No component type ${type}`, "component");
  if (REPEATABLE_COMPONENTS.includes(type))
    throw new CommandError("rejected", `Name the ${type} by its id`, "effect");
  const components = clip.components as Component[];
  let found = components.find((c) => c["type"] === type);
  if (!found) {
    found = componentDefaults(type) as Component;
    components.push(found);
  }
  return found;
}

/**
 * Where a keyframe command reads and writes a field: a component's own fields, or, for an effect
 * (named by its id), the effect's parameters. The keys sit on the component either way.
 */
export interface FieldTarget {
  component: Component;
  has(field: string): boolean;
  get(field: string): unknown;
  set(field: string, value: unknown): void;
}

/** The effect component `id` on a clip. */
export function effectOn(clip: DClip | Clip, id: string): Component {
  const found = (clip.components as Component[]).find(
    (c) => c["type"] === "effect" && c["id"] === id,
  );
  if (!found) throw new CommandError("not-found", `The clip has no effect ${id}`, "effect");
  return found;
}

/** The fields keyframes act on: an effect's parameters, or a component (added when `add`). */
function fieldTarget(
  clip: DClip,
  type: string,
  effect: string | undefined,
  add: boolean,
): FieldTarget | null {
  if (effect !== undefined) {
    if (type !== "effect")
      throw new CommandError("rejected", "Only effects are named by an id", "effect");
    const component = effectOn(clip, effect);
    const params = (component["params"] ??= {}) as Record<string, unknown>;
    return {
      component,
      has: (field) => field in params,
      get: (field) => params[field],
      set: (field, value) => {
        params[field] = value;
      },
    };
  }
  const component = add
    ? componentOn(clip, type)
    : (clip.components as Component[]).find((c) => c["type"] === type);
  if (!component) return null;
  // A field may be a path into the component ("style.size" of a text, paths.ts).
  return {
    component,
    has: (field) => field !== "keys" && field !== "type" && hasPath(component, field),
    get: (field) => getPath(component, field),
    set: (field, value) => {
      setPath(component, field, value);
    },
  };
}

/** Only numbers and lists of numbers can be animated, and colours (as their components). */
function animatable(component: Component, field: string, read?: unknown): KeyValue {
  const value = read === undefined ? component[field] : read;
  if (isHexColour(value)) return colourToKey(value);
  const numeric =
    typeof value === "number" ||
    (Array.isArray(value) && value.every((v) => typeof v === "number"));
  if (!numeric) throw new CommandError("rejected", `${field} cannot be animated`, "fields");
  return JSON.parse(JSON.stringify(value)) as KeyValue;
}

/** The clip time of timeline time `t`, which must fall inside the clip. */
function clipTime(clip: DClip, t: number): number {
  const local = t - clip.start;
  if (local < 0 || local > clip.duration)
    throw new CommandError("rejected", "The time is outside the clip", "time");
  return local;
}

/**
 * Puts a key at clip time `t` (keeping the motion), and returns it. `value` is the field's value
 * when it does not sit on the component itself (an effect's parameter).
 */
export function keyAt(component: Component, field: string, t: number, value?: unknown): Key {
  const keys = (component.keys ??= {});
  const list = keys[field];
  if (!list || list.length === 0) {
    const key: Key = { t, v: animatable(component, field, value), ease: "auto" };
    keys[field] = [key];
    return key;
  }
  const next = insertKey(list, t);
  keys[field] = next;
  return next.find((k) => k.t === t) as Key;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const AddKeyframes = defineCommand({
  type: "keyframe.add",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    component: z.string().min(1),
    /** An effect's id, with `component` "effect": `fields` are its parameters. */
    effect: Id.optional(),
    /** Fields keyed together (a section's group key passes all of them). */
    fields: z.array(z.string().min(1)).min(1),
    /** Timeline time. */
    time: Flicks,
  }),
  label: ({ fields }) => (fields.length === 1 ? `Add ${fields[0]} keyframe` : "Add keyframes"),
  apply: (project, { clips, component, effect, fields, time }) => {
    for (const id of clips) {
      const clip = findClip(project, id);
      const target = fieldTarget(clip, component, effect, true) as FieldTarget;
      const t = clipTime(clip, time);
      for (const field of fields) {
        if (!target.has(field))
          throw new CommandError(
            "rejected",
            effect
              ? `The effect has no stored value for ${field}; set it first`
              : `The ${component} component has no field ${field}`,
            "fields",
          );
        keyAt(target.component, field, t, target.get(field));
      }
    }
  },
});

/** The keys of a field, which must exist. */
function keysOf(
  project: Draft<Project>,
  clipId: string,
  component: string,
  field: string,
  effect?: string,
) {
  const clip = findClip(project, clipId);
  const target = fieldTarget(clip, component, effect, false)?.component;
  const list = target?.keys?.[field];
  if (!target || !list || list.length === 0)
    throw new CommandError("not-found", `${field} has no keyframes`, "field");
  return { clip, target, list };
}

export const RemoveKeyframes = defineCommand({
  type: "keyframe.remove",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    component: z.string().min(1),
    effect: Id.optional(),
    fields: z.array(z.string().min(1)).min(1),
    time: Flicks,
  }),
  label: ({ fields }) =>
    fields.length === 1 ? `Remove ${fields[0]} keyframe` : "Remove keyframes",
  apply: (project, { clips, component, effect, fields, time }) => {
    let removed = 0;
    for (const id of clips)
      for (const field of fields) {
        const clip = findClip(project, id);
        const access = fieldTarget(clip, component, effect, false);
        const target = access?.component;
        const list = target?.keys?.[field];
        if (!access || !target || !list) continue;
        const t = time - clip.start;
        const at = list.findIndex((k) => k.t === t);
        if (at < 0) continue;
        const [key] = list.splice(at, 1);
        removed++;
        // The last key goes: the property keeps its value, so nothing jumps.
        if (list.length === 0 && key) {
          // A colour goes back to its "#rrggbb" form.
          access.set(
            field,
            isHexColour(access.get(field)) && Array.isArray(key.v) ? keyToColour(key.v) : key.v,
          );
          delete target.keys?.[field];
          if (target.keys && Object.keys(target.keys).length === 0) delete target.keys;
        }
      }
    if (removed === 0) throw new CommandError("not-found", "No keyframe at that time", "time");
  },
});

export const MoveKeyframe = defineCommand({
  type: "keyframe.move",
  payload: z.strictObject({
    clip: Id,
    component: z.string().min(1),
    effect: Id.optional(),
    fields: z.array(z.string().min(1)).min(1),
    /**
     * Keys of other components (or effects) at the same time that move with these, as one step:
     * the timeline's diamond stands for every key at its time.
     */
    also: z
      .array(
        z.strictObject({
          component: z.string().min(1),
          effect: Id.optional(),
          fields: z.array(z.string().min(1)).min(1),
        }),
      )
      .optional(),
    /** Timeline times. */
    from: Flicks,
    to: Flicks,
  }),
  label: () => "Move keyframe",
  apply: (project, { clip: clipId, component, effect, fields, also, from, to }) => {
    for (const group of [{ component, effect, fields }, ...(also ?? [])])
      for (const field of group.fields) {
        const { clip, list } = keysOf(project, clipId, group.component, field, group.effect);
        const source = from - clip.start;
        const target = clipTime(clip, to);
        const key = list.find((k) => k.t === source);
        if (!key) throw new CommandError("not-found", "No keyframe at that time", "from");
        if (target !== source && list.some((k) => k.t === target))
          throw new CommandError("rejected", "There is already a keyframe there", "to");
        key.t = target;
        list.sort((a, b) => a.t - b.t);
      }
  },
});

export const EaseKeyframe = defineCommand({
  type: "keyframe.ease",
  payload: z
    .strictObject({
      clips: z.array(Id).min(1),
      component: z.string().min(1),
      effect: Id.optional(),
      fields: z.array(z.string().min(1)).min(1),
      time: Flicks,
      /** A named easing, or (with `bezier`) a curve preset's easing for the span after the key. */
      preset: z.enum(["linear", "ease-in", "ease-out", "ease-in-out", "auto", "hold"]).optional(),
      /** A cubic Bézier [x1, y1, x2, y2] (an easing curve preset, S3.10); x in 0..1. */
      bezier: z
        .tuple([
          z.number().min(0).max(1),
          z.number().min(-2).max(3),
          z.number().min(0).max(1),
          z.number().min(-2).max(3),
        ])
        .optional(),
    })
    .refine((p) => (p.preset === undefined) !== (p.bezier === undefined), {
      message: "needs either `preset` or `bezier`",
    }),
  label: ({ clips }) => `Change ${plural(clips.length, "keyframe")}' easing`,
  apply: (project, { clips, component, effect, fields, time, preset, bezier }) => {
    let changed = 0;
    for (const id of clips)
      for (const field of fields) {
        const clip = findClip(project, id);
        const target = fieldTarget(clip, component, effect, false)?.component;
        const list = target?.keys?.[field];
        if (!target?.keys || !list) continue;
        const at = list.findIndex((k) => k.t === time - clip.start);
        if (at < 0) continue;
        if (bezier && at === list.length - 1)
          throw new CommandError("rejected", "The last keyframe has no span after it", "time");
        target.keys[field] = bezier
          ? applyBezier(list, at, bezier)
          : applyEase(list, at, preset ?? "auto");
        changed++;
      }
    if (changed === 0) throw new CommandError("not-found", "No keyframe at that time", "time");
  },
});

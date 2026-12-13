// Keyframe commands: add (several fields of several clips at one time, as one step), remove,
// move and ease. Times in payloads are timeline flicks; keys are stored in clip time. Adding a key
// never changes the motion (keyframes.ts `insertKey`): it only marks the value already there.

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { maskOn } from "./mask-target";
import {
  componentDefaults,
  componentTypes,
  ITEM_COMPONENTS,
  OWN_COMMAND_COMPONENTS,
  REPEATABLE_COMPONENTS,
} from "./components";
import {
  applyBezier,
  applyEase,
  behaviourOf,
  colourToKey,
  insertKey,
  isHexColour,
  keyToColour,
  placeBehaviour,
  type Key,
  type KeyValue,
} from "./keyframes";
import {
  axisField,
  axisOf,
  isSeparable,
  isSeparated,
  joinKeys,
  keyFields,
  separateKeys,
} from "./pairs";
import { getPath, hasPath, setPath } from "./paths";
import { hasCurvedPath, smoothPath } from "./motion-path";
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
  if (type === "remap") {
    // Added and removed by `clip.remap`; its keys are edited like any others (decision 0056).
    const remap = (clip.components as Component[]).find((c) => c["type"] === "remap");
    if (!remap) throw new CommandError("rejected", "The clip has no time remap", "component");
    return remap;
  }
  if (OWN_COMMAND_COMPONENTS[type] !== undefined)
    throw new CommandError("rejected", `The ${type} component is never keyed`, "component");
  if (type === "mask") return maskOn(clip, undefined, true) as Component;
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

/** The effect `id` on a clip, or the clip's generator by its id (they share their commands). */
export function effectOn(clip: DClip | Clip, id: string): Component {
  const found = (clip.components as Component[]).find(
    (c) => ITEM_COMPONENTS.includes(c["type"] as string) && c["id"] === id,
  );
  if (!found) throw new CommandError("not-found", `The clip has no effect ${id}`, "effect");
  return found;
}

/** The repeatable component of `type` named `id` on a clip (an effect or an audio effect). */
export function repeatableOn(clip: DClip | Clip, type: string, id: string): Component {
  const found = (clip.components as Component[]).find((c) => c["type"] === type && c["id"] === id);
  if (!found) throw new CommandError("not-found", `The clip has no ${type} ${id}`, "effect");
  return found;
}

/** The fields keyframes act on: an effect's parameters, or a component (added when `add`). */
function fieldTarget(
  clip: DClip,
  type: string,
  effect: string | undefined,
  add: boolean,
): FieldTarget | null {
  // A mask is named by its id too (version 28); without one, the first.
  if (type === "mask") {
    const mask = maskOn(clip, effect, add);
    return mask ? componentTarget(mask, type) : null;
  }
  if (effect !== undefined) {
    if (!REPEATABLE_COMPONENTS.includes(type))
      throw new CommandError("rejected", "Only effects are named by an id", "effect");
    if (!ITEM_COMPONENTS.includes(type)) {
      // An audio effect (S8.2): its own fields, named by its id.
      const component = repeatableOn(clip, type, effect);
      return {
        component,
        has: (field) =>
          field !== "keys" && field !== "type" && field !== "id" && field in component,
        get: (field) => component[field],
        set: (field, value) => {
          component[field] = value;
        },
      };
    }
    const component = repeatableOn(clip, type, effect);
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
  return componentTarget(component, type);
}

/** A component's own fields as a keyframe target. */
function componentTarget(component: Component, type: string): FieldTarget {
  // One axis of a separated pair ("position.x", S5.3) reads and writes the pair's element.
  const axis = (field: string) => {
    const found = axisOf(field);
    if (!found || !isSeparable(type, found.pair)) return null;
    if (!isSeparated(component, found.pair))
      throw new CommandError(
        "rejected",
        `${found.pair} is keyed as a pair: separate it to key ${field}`,
        "fields",
      );
    return { pair: component[found.pair] as number[], index: found.index };
  };
  // A field may be a path into the component ("style.size" of a text, paths.ts).
  return {
    component,
    has: (field) => {
      const a = axis(field);
      if (a) return Array.isArray(a.pair);
      return field !== "keys" && field !== "type" && hasPath(component, field);
    },
    get: (field) => {
      const a = axis(field);
      return a ? a.pair[a.index] : getPath(component, field);
    },
    set: (field, value) => {
      const a = axis(field);
      if (a) a.pair[a.index] = value as number;
      else setPath(component, field, value);
    },
  };
}

/** The key lists a command names: a separated pair named whole stands for both axes. */
const expand = (
  target: FieldTarget | null | undefined,
  effect: string | undefined,
  fields: readonly string[],
) =>
  !target || effect !== undefined
    ? [...fields]
    : [...new Set(fields.flatMap((field) => keyFields(target.component, field)))];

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
    /** An effect's id, with `component` "effect" (or a generator's): `fields` are its parameters. */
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
      for (const field of expand(target, effect, fields)) {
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
    for (const id of clips) {
      const owner = findClip(project, id);
      for (const field of expand(fieldTarget(owner, component, effect, false), effect, fields)) {
        const clip = owner;
        const access = fieldTarget(clip, component, effect, false);
        const target = access?.component;
        const list = target?.keys?.[field];
        if (!access || !target || !list) continue;
        const t = time - clip.start;
        const at = list.findIndex((k) => k.t === t);
        if (at < 0) continue;
        const behaviour = behaviourOf(list);
        const [key] = list.splice(at, 1);
        placeBehaviour(list, behaviour);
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
    for (const group of [{ component, effect, fields }, ...(also ?? [])]) {
      const owner = findClip(project, clipId);
      const names = expand(
        fieldTarget(owner, group.component, group.effect, false),
        group.effect,
        group.fields,
      );
      for (const field of names) {
        const { clip, list } = keysOf(project, clipId, group.component, field, group.effect);
        const source = from - clip.start;
        const target = clipTime(clip, to);
        const key = list.find((k) => k.t === source);
        if (!key) throw new CommandError("not-found", "No keyframe at that time", "from");
        if (target !== source && list.some((k) => k.t === target))
          throw new CommandError("rejected", "There is already a keyframe there", "to");
        const behaviour = behaviourOf(list);
        key.t = target;
        list.sort((a, b) => a.t - b.t);
        placeBehaviour(list, behaviour);
      }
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
    for (const id of clips) {
      const owner = findClip(project, id);
      for (const field of expand(fieldTarget(owner, component, effect, false), effect, fields)) {
        const clip = owner;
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
    }
    if (changed === 0) throw new CommandError("not-found", "No keyframe at that time", "time");
  },
});

/** Every key list on a clip, with where it sits: each component's (and each effect's) by field. */
function keyListsOf(clip: DClip): { component: Component; field: string; list: Key[] }[] {
  const found: { component: Component; field: string; list: Key[] }[] = [];
  for (const component of clip.components as Component[])
    for (const [field, list] of Object.entries(component.keys ?? {}))
      // A ducked clip's volume from before (S8.3) is kept, not shown: no key of it is edited.
      if (field !== "unducked") found.push({ component, field, list });
  return found;
}

export const EaseKeyframesAt = defineCommand({
  type: "keyframe.easeAt",
  payload: z
    .strictObject({
      /** Every key of these clips at `time`, on any property (components and effects alike). */
      clips: z.array(Id).min(1),
      /** Timeline time. */
      time: Flicks,
      preset: z.enum(["linear", "ease-in", "ease-out", "ease-in-out", "auto", "hold"]).optional(),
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
  label: () => "Change the easing of every keyframe there",
  apply: (project, { clips, time, preset, bezier }) => {
    let changed = 0;
    for (const id of clips) {
      const clip = findClip(project, id);
      for (const { component, field, list } of keyListsOf(clip)) {
        const at = list.findIndex((k) => k.t === time - clip.start);
        // A Bézier shapes the span after a key: the last key of a list has none, so it is left.
        if (at < 0 || (bezier && at === list.length - 1)) continue;
        (component.keys as Record<string, Key[]>)[field] = bezier
          ? applyBezier(list, at, bezier)
          : applyEase(list, at, preset ?? "auto");
        changed++;
      }
    }
    if (changed === 0) throw new CommandError("not-found", "No keyframe at that time", "time");
  },
});

const Behaviour = z.enum(["hold", "loop", "pingPong", "continue"]);

export const SetKeyBehaviour = defineCommand({
  type: "keyframe.behaviour",
  payload: z
    .strictObject({
      clips: z.array(Id).min(1),
      component: z.string().min(1),
      effect: Id.optional(),
      fields: z.array(z.string().min(1)).min(1),
      /** What the property does before its first key. Left out: unchanged. */
      before: Behaviour.optional(),
      /** What the property does after its last key. Left out: unchanged. */
      after: Behaviour.optional(),
    })
    .refine((p) => p.before !== undefined || p.after !== undefined, "sets nothing"),
  label: () => "Change what happens outside the keyframes",
  apply: (project, { clips, component, effect, fields, before, after }) => {
    for (const id of clips)
      for (const field of fields) {
        const { list } = keysOf(project, id, component, field, effect);
        const now = behaviourOf(list);
        placeBehaviour(list, { before: before ?? now.before, after: after ?? now.after });
      }
  },
});

/**
 * Keys a pair per axis, or as one list again (S5.3). Separating keeps the motion exactly;
 * rejoining keeps it too, and is refused where the axes move with different timing (pairs.ts).
 */
export const SeparateKeyframes = defineCommand({
  type: "keyframe.separate",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    component: z.string().min(1),
    /** The pair: "position", "scale" or "anchor". */
    field: z.string().min(1),
    /** True to key per axis, false to key the pair as one list. */
    separated: z.boolean(),
  }),
  label: ({ field, separated }) => `${separated ? "Separate" : "Join"} ${field}`,
  apply: (project, { clips, component, field, separated }) => {
    if (!isSeparable(component, field))
      throw new CommandError("rejected", `${field} cannot be separated`, "field");
    for (const id of clips) {
      const clip = findClip(project, id);
      const target = componentOn(clip, component) as Component & { separated?: string[] };
      if (isSeparated(target, field) === separated) continue;
      const x = axisField(field, 0);
      const y = axisField(field, 1);
      if (separated) {
        const list = target.keys?.[field];
        if (list && hasCurvedPath(list))
          throw new CommandError(
            "rejected",
            `${field} follows a curved path: make its path straight to key X and Y separately`,
            "field",
          );
        if (list && list.length > 0 && target.keys) {
          const [xs, ys] = separateKeys(list);
          Reflect.deleteProperty(target.keys, field);
          target.keys[x] = xs;
          target.keys[y] = ys;
        }
        target.separated = [...(target.separated ?? []), field];
        continue;
      }
      const pair = target[field] as number[];
      const joined = joinKeys(target.keys?.[x], target.keys?.[y], [pair[0] ?? 0, pair[1] ?? 0]);
      if (!joined.ok)
        throw new CommandError(
          "rejected",
          `${field}'s axes move with different timing from ${Math.round((joined.at / 705_600_000) * 100) / 100} s into the clip: give them the same keys and easing to join them`,
          "field",
        );
      if (target.keys) {
        Reflect.deleteProperty(target.keys, x);
        Reflect.deleteProperty(target.keys, y);
        if (joined.keys) target.keys[field] = joined.keys;
        if (Object.keys(target.keys).length === 0) delete target.keys;
      }
      target.separated = (target.separated ?? []).filter((f) => f !== field);
      if (target.separated.length === 0) delete target.separated;
    }
  },
});

/** A handle: [time offset in whole flicks, progress offset]. */
const Handle = z.tuple([z.int(), z.number().min(-16).max(16)]);
const Tangent = z.tuple([z.number().min(-64).max(64), z.number().min(-64).max(64)]);

/**
 * Edits one key of one key list (the graph editor, S5.3): its time, its value, its handles. A
 * drag in the graph is one gesture over this command, so one undo step. `field` is the key list's
 * name ("opacity", "position", "position.x"). Handles keep their direction: `out` leaves the key
 * forwards, `in` arrives from before it; null removes a written handle (the ease derives it again).
 */
export const SetKeyframe = defineCommand({
  type: "keyframe.set",
  payload: z.strictObject({
    clip: Id,
    component: z.string().min(1),
    effect: Id.optional(),
    field: z.string().min(1),
    /** Timeline time of the key. */
    time: Flicks,
    /** A new timeline time for it. */
    to: Flicks.optional(),
    value: z.union([z.number(), z.array(z.number()).min(1).max(4)]).optional(),
    in: Handle.nullable().optional(),
    out: Handle.nullable().optional(),
    /** Spatial tangents of a pair's key (S5.4); null removes one. */
    pathIn: Tangent.nullable().optional(),
    pathOut: Tangent.nullable().optional(),
    ease: z.enum(["linear", "auto", "bezier", "hold"]).optional(),
  }),
  label: () => "Change keyframe",
  apply: (project, payload) => {
    const { clip: clipId, component, effect, field, time, to } = payload;
    const { clip, list } = keysOf(project, clipId, component, field, effect);
    const key = list.find((k) => k.t === time - clip.start);
    if (!key) throw new CommandError("not-found", "No keyframe at that time", "time");
    if (payload.value !== undefined) {
      const same = Array.isArray(key.v)
        ? Array.isArray(payload.value) && payload.value.length === key.v.length
        : typeof payload.value === "number";
      if (!same) throw new CommandError("rejected", "The value is not like the key's", "value");
      key.v = Array.isArray(payload.value) ? [...payload.value] : payload.value;
    }
    if (payload.out === null) delete key.out;
    else if (payload.out) {
      if (payload.out[0] < 0)
        throw new CommandError("rejected", "An out handle leaves its key forwards", "out");
      key.out = [payload.out[0], payload.out[1]];
    }
    if (payload.in === null) delete key.in;
    else if (payload.in) {
      if (payload.in[0] > 0)
        throw new CommandError("rejected", "An in handle arrives from before its key", "in");
      key.in = [payload.in[0], payload.in[1]];
    }
    for (const side of ["pathIn", "pathOut"] as const) {
      const tangent = payload[side];
      if (tangent === undefined) continue;
      if (tangent === null) {
        Reflect.deleteProperty(key, side);
        continue;
      }
      if (!Array.isArray(key.v) || key.v.length !== 2)
        throw new CommandError("rejected", "Only a pair's keys follow a path", side);
      key[side] = [tangent[0], tangent[1]];
    }
    if (payload.ease) key.ease = payload.ease;
    if (to !== undefined && to !== time) {
      const target = clipTime(clip, to);
      if (list.some((k) => k !== key && k.t === target))
        throw new CommandError("rejected", "There is already a keyframe there", "to");
      key.t = target;
      list.sort((a, b) => a.t - b.t);
    }
  },
});

/**
 * Shapes a pair's motion path (S5.4) on every clip given: "smooth" writes tangents through every
 * key (motion-path.ts `smoothPath`), "straight" removes them, so each span runs in a straight line
 * again. One undo step. A pair keyed per axis has no path and is refused.
 */
export const ShapeKeyframePath = defineCommand({
  type: "keyframe.path",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    component: z.string().min(1),
    field: z.string().min(1),
    shape: z.enum(["smooth", "straight"]),
  }),
  label: ({ shape }) => (shape === "smooth" ? "Smooth motion path" : "Straight motion path"),
  apply: (project, { clips, component, field, shape }) => {
    let changed = 0;
    for (const id of clips) {
      const clip = findClip(project, id);
      const target = componentOn(clip, component) as Component & { separated?: string[] };
      if (isSeparated(target, field))
        throw new CommandError(
          "rejected",
          `${field} is keyed per axis: join it to give it a path`,
          "field",
        );
      const list = target.keys?.[field];
      if (!list || list.length < 2) continue;
      if (!list.every((k) => Array.isArray(k.v) && k.v.length === 2))
        throw new CommandError("rejected", `${field} is not a pair`, "field");
      if (!target.keys) continue;
      target.keys[field] =
        shape === "smooth"
          ? smoothPath(list)
          : list.map((k) => {
              const rest = { ...k };
              delete rest.pathIn;
              delete rest.pathOut;
              return rest;
            });
      changed++;
    }
    if (changed === 0)
      throw new CommandError("rejected", `No clip has two or more ${field} keys`, "field");
  },
});

/**
 * Turns auto-orient on or off (S5.4): the layer turns to follow its motion path. Off removes the
 * flag, so the transform is stored as before version 23. One undo step.
 */
export const SetAutoOrient = defineCommand({
  type: "transform.autoOrient",
  payload: z.strictObject({ clips: z.array(Id).min(1), on: z.boolean() }),
  label: ({ on }) => (on ? "Orient along the path" : "Stop orienting along the path"),
  apply: (project, { clips, on }) => {
    for (const id of clips) {
      const target = componentOn(findClip(project, id), "transform") as Component & {
        autoOrient?: boolean;
      };
      if (on) target.autoOrient = true;
      else delete target.autoOrient;
    }
  },
});

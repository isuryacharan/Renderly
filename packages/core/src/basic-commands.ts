// The first commands: project name, markers, and component fields. Timeline edits (insert,
// ripple, trim, ...) arrive in S1.3 on the same registry.

import type { Draft } from "immer";
import { placesClip } from "./evaluate";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { maskOn } from "./mask-target";
import { getPath, hasPath, pathParts, setPath } from "./paths";
import {
  componentDefaults,
  componentTypes,
  OWN_COMMAND_COMPONENTS,
  REPEATABLE_COMPONENTS,
} from "./components";
import { keyAt } from "./keyframe-commands";
import { canAnimate, colourToKey, isHexColour, type Key } from "./keyframes";
import { isRemapped } from "./remap";
import { axisField, isSeparable, isSeparated } from "./pairs";
import { Flicks, Id, MARKER_COLORS, type Project } from "./schema";

function findSequence(project: Draft<Project>, id: string) {
  const sequence = project.sequences.find((s) => s.id === id);
  if (!sequence) throw new CommandError("not-found", `No sequence ${id}`, "sequence");
  return sequence;
}

function findClip(project: Draft<Project>, id: string) {
  for (const sequence of project.sequences) {
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip) return clip;
    }
  }
  throw new CommandError("not-found", `No clip ${id}`, "clip");
}

export const SetProjectName = defineCommand({
  type: "project.rename",
  payload: z.strictObject({ name: z.string().trim().min(1) }),
  label: () => "Rename project",
  apply: (project, { name }) => {
    project.name = name;
  },
});

export const AddMarker = defineCommand({
  type: "marker.add",
  payload: z.strictObject({
    sequence: Id,
    id: Id,
    t: Flicks,
    name: z.string().default(""),
    color: z.enum(MARKER_COLORS).default("accent"),
    note: z.string().default(""),
  }),
  label: () => "Add marker",
  apply: (project, { sequence, id, t, name, color, note }) => {
    const markers = findSequence(project, sequence).markers;
    // Markers stay sorted by time; equal times keep insertion order.
    const at = markers.findIndex((m) => m.t > t);
    markers.splice(at < 0 ? markers.length : at, 0, { id, t, name, color, note });
  },
});

/** Changes a marker's name, colour or note; fields left out keep their value. */
export const SetMarker = defineCommand({
  type: "marker.set",
  payload: z
    .strictObject({
      sequence: Id,
      id: Id,
      name: z.string().optional(),
      color: z.enum(MARKER_COLORS).optional(),
      note: z.string().optional(),
    })
    .refine((p) => Object.keys(p).length > 2, "sets nothing"),
  label: () => "Edit marker",
  apply: (project, { sequence, id, name, color, note }) => {
    const marker = findSequence(project, sequence).markers.find((m) => m.id === id);
    if (!marker) throw new CommandError("not-found", `No marker ${id}`, "id");
    if (name !== undefined) marker.name = name;
    if (color !== undefined) marker.color = color;
    if (note !== undefined) marker.note = note;
  },
});

export const MoveMarker = defineCommand({
  type: "marker.move",
  payload: z.strictObject({ sequence: Id, id: Id, t: Flicks }),
  label: () => "Move marker",
  apply: (project, { sequence, id, t }) => {
    const markers = findSequence(project, sequence).markers;
    const marker = markers.find((m) => m.id === id);
    if (!marker) throw new CommandError("not-found", `No marker ${id}`, "id");
    markers.splice(markers.indexOf(marker), 1);
    marker.t = t;
    const at = markers.findIndex((m) => m.t > t);
    markers.splice(at < 0 ? markers.length : at, 0, marker);
  },
});

export const RemoveMarker = defineCommand({
  type: "marker.remove",
  payload: z.strictObject({ sequence: Id, id: Id }),
  label: () => "Remove marker",
  apply: (project, { sequence, id }) => {
    const markers = findSequence(project, sequence).markers;
    const index = markers.findIndex((m) => m.id === id);
    if (index < 0) throw new CommandError("not-found", `No marker ${id}`, "id");
    markers.splice(index, 1);
  },
});

const FieldValue = z.union([
  z.number(),
  z.boolean(),
  z.string(),
  z.array(z.number()).min(1).max(4),
]);

/** The component of `type` on a clip, added with its defaults when the clip has none. */
function componentOf(
  clip: Draft<Project>["sequences"][number]["tracks"][number]["clips"][number],
  type: string,
) {
  const components = clip.components as Record<string, unknown>[];
  let target = components.find((c) => c["type"] === type);
  if (!target) {
    target = componentDefaults(type);
    components.push(target);
  }
  return target;
}

/** Mattes change only through `matte.set`; a mask id goes only with the mask component. */
function refuseMatte(component: string, mask: string | undefined): void {
  if (component === "matte")
    throw new CommandError("rejected", "Mattes change through matte.set", "component");
  if (mask !== undefined && component !== "mask")
    throw new CommandError("rejected", "Only masks are named by a mask id", "mask");
}

/**
 * Sets one field of a component on several clips in one step (the inspector and the viewer's
 * handles). Clips without the component get it, with its defaults. `value` goes to every clip, or
 * `values` gives one per clip, in order. With `index`, only that element of a vector field
 * changes (position X, scale Y). Values are checked against the component's schema when the store
 * validates the result.
 */
export const SetComponentFieldMany = defineCommand({
  type: "component.setMany",
  payload: z
    .strictObject({
      clips: z.array(Id).min(1),
      component: z.string().min(1),
      field: z
        .string()
        .min(1)
        .refine(
          (f) => !["type", "keys", "exprs"].includes(f),
          "cannot set `type`, `keys` or `exprs`",
        ),
      index: z.int().min(0).max(3).optional(),
      value: FieldValue.optional(),
      values: z.array(FieldValue).optional(),
      /** A mask by its id (version 28); left out, the clip's first mask (made when it has none). */
      mask: Id.optional(),
      /**
       * Timeline time of the edit. Where the field is animated, the value goes into the key at
       * that time (added without changing the motion, if there is none); elsewhere it is the value.
       */
      time: Flicks.optional(),
      /**
       * Record mode (S5.2): with `time`, a field that is not animated gets a key list too, its
       * first key at that time holding the new value.
       */
      record: z.boolean().optional(),
    })
    .refine((p) => (p.value === undefined) !== (p.values === undefined), {
      message: "needs exactly one of `value` or `values`",
    })
    .refine((p) => !p.record || p.time !== undefined, {
      message: "record mode needs a `time`",
      path: ["record"],
    })
    .refine((p) => p.values === undefined || p.values.length === p.clips.length, {
      message: "`values` needs one value per clip",
      path: ["values"],
    }),
  label: ({ field, clips }) =>
    `Change ${field}${clips.length > 1 ? ` on ${clips.length} clips` : ""}`,
  apply: (project, { clips, component, field, index, value, values, time, record, mask }) => {
    if (!componentTypes().includes(component))
      throw new CommandError("not-found", `No component type ${component}`, "component");
    if (REPEATABLE_COMPONENTS.includes(component))
      throw new CommandError("rejected", "Effects change through the effect commands", "component");
    refuseMatte(component, mask);
    // A time remap (S9.6) is added by its own command only; its keys are edited like any others.
    const remapped =
      component === "remap" && clips.every((id) => isRemapped(findClip(project, id)));
    if (OWN_COMMAND_COMPONENTS[component] !== undefined && !remapped)
      throw new CommandError("rejected", OWN_COMMAND_COMPONENTS[component], "component");
    // A field may be a path into the component ("style.size" of a text, paths.ts).
    if (!((pathParts(field)[0] as string) in componentDefaults(component)))
      throw new CommandError(
        "rejected",
        `The ${component} component has no field ${field}`,
        "field",
      );
    clips.forEach((id, i) => {
      const clip = findClip(project, id);
      const target = (
        component === "mask" ? maskOn(clip, mask, true) : componentOf(clip, component)
      ) as Record<string, unknown> & {
        keys?: Record<string, Key[]>;
      };
      const next = values ? values[i] : value;
      if (field.includes(".") && !hasPath(target, field))
        throw new CommandError(
          "rejected",
          `The ${component} component has no field ${field}`,
          "field",
        );
      // A separated pair (S5.3): each axis is its own field, animated or not.
      if (isSeparable(component, field) && isSeparated(target, field)) {
        const pair = target[field] as number[];
        const axes = index === undefined ? [0, 1] : [index];
        for (const i of axes) {
          const v = index === undefined ? (Array.isArray(next) ? next[i] : undefined) : next;
          if (typeof v !== "number" || i > 1)
            throw new CommandError("rejected", `${field} has no element ${i}`, "index");
          const axis = axisField(field, i);
          if (time !== undefined && (target.keys?.[axis]?.length ?? 0) > 0) {
            const local = time - clip.start;
            if (local < 0 || local > clip.duration)
              throw new CommandError(
                "rejected",
                `${axis} is animated: put the playhead on the clip`,
                "time",
              );
            keyAt(target, axis, local, pair[i]).v = v;
          } else pair[i] = v;
        }
        return;
      }
      // An animated field: edit the key at the time (a plain value would be ignored).
      let holder: Record<string, unknown> = target;
      let slot = field;
      const recorded = record === true && canAnimate(getPath(target, field));
      if (time !== undefined && (recorded || (target.keys?.[field]?.length ?? 0) > 0)) {
        const local = time - clip.start;
        if (local < 0 || local > clip.duration)
          throw new CommandError(
            "rejected",
            recorded
              ? "Recording keys: put the playhead on the clip"
              : `${field} is animated: put the playhead on the clip`,
            "time",
          );
        holder = keyAt(target, field, local, getPath(target, field)) as unknown as Record<
          string,
          unknown
        >;
        slot = "v";
      }
      if (index === undefined) {
        // A colour's keys hold its components (keyframes.ts).
        setPath(holder, slot, slot === "v" && isHexColour(next) ? colourToKey(next) : next);
        return;
      }
      const current = getPath(holder, slot);
      if (!Array.isArray(current) || typeof next !== "number" || index >= current.length)
        throw new CommandError("rejected", `${field} has no element ${index}`, "index");
      current[index] = next;
    });
  },
});

/** Puts a component back to its defaults on several clips (keyframes go too). */
export const ResetComponent = defineCommand({
  type: "component.reset",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    component: z.string().min(1),
    /** A mask by its id (version 28); left out, the first. */
    mask: Id.optional(),
  }),
  label: ({ component }) => `Reset ${component}`,
  apply: (project, { clips, component, mask }) => {
    if (!componentTypes().includes(component))
      throw new CommandError("not-found", `No component type ${component}`, "component");
    if (REPEATABLE_COMPONENTS.includes(component))
      throw new CommandError("rejected", "Effects change through the effect commands", "component");
    if (OWN_COMMAND_COMPONENTS[component] !== undefined)
      throw new CommandError("rejected", OWN_COMMAND_COMPONENTS[component], "component");
    refuseMatte(component, mask);
    for (const id of clips) {
      const clip = findClip(project, id);
      const components = clip.components as Record<string, unknown>[];
      if (component === "mask") {
        // A mask keeps its id and how it combines; its values go back to the defaults.
        const target = maskOn(clip, mask, false);
        const at = target ? components.indexOf(target) : -1;
        if (at >= 0)
          components[at] = {
            ...componentDefaults("mask"),
            ...(target?.["id"] !== undefined ? { id: target["id"] } : {}),
            mode: target?.["mode"] ?? "add",
          };
        continue;
      }
      const at = components.findIndex((c) => c["type"] === component);
      if (at < 0) continue;
      // A reset changes the component's values, not what the clip refers to (decision 0042).
      const parent = placesClip(component) ? components[at]?.["parent"] : undefined;
      components[at] = {
        ...componentDefaults(component),
        ...(parent !== undefined ? { parent } : {}),
      };
    }
  },
});

/**
 * Sets one field of a clip's component, e.g. the transform's opacity. The value is checked against
 * the component's schema when the store validates the result.
 */
export const SetComponentField = defineCommand({
  type: "component.set",
  payload: z.strictObject({
    clip: Id,
    component: z.string().min(1),
    field: z
      .string()
      .min(1)
      .refine(
        (f) => !["type", "keys", "exprs"].includes(f),
        "cannot set `type`, `keys` or `exprs`",
      ),
    value: z.union([z.number(), z.boolean(), z.string(), z.array(z.number()).min(1).max(4)]),
    /** A mask by its id (version 28); left out, the first. */
    mask: Id.optional(),
  }),
  label: ({ field }) => `Change ${field}`,
  apply: (project, { clip, component, field, value, mask }) => {
    refuseMatte(component, mask);
    if (REPEATABLE_COMPONENTS.includes(component))
      throw new CommandError("rejected", "Effects change through the effect commands", "component");
    if (OWN_COMMAND_COMPONENTS[component] !== undefined)
      throw new CommandError("rejected", OWN_COMMAND_COMPONENTS[component], "component");
    const owner = findClip(project, clip);
    const components = owner.components as Record<string, unknown>[];
    const target =
      component === "mask"
        ? (maskOn(owner, mask, false) ?? undefined)
        : components.find((c) => c["type"] === component);
    if (!target)
      throw new CommandError(
        "not-found",
        `Clip ${clip} has no ${component} component`,
        "component",
      );
    if (!(field in target))
      throw new CommandError(
        "rejected",
        `The ${component} component has no field ${field}`,
        "field",
      );
    target[field] = value;
  },
});

// `keyframe.bake` (S8.5, decision 0054): writes a value for every frame of a stretch of the
// timeline into a property, as ordinary keyframes. What the values come from (a sound's level or
// its beats, sound-frames.ts) was worked out before: they travel in the payload, so the command
// gives the same project wherever it runs, and nothing follows the sound afterwards.

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { drivableRange, ITEM_COMPONENTS, type Expression } from "./components";
import { componentOn, repeatableOn } from "./keyframe-commands";
import { replaceFrames, undrivenAt, type FrameValue, type Key, type KeyValue } from "./keyframes";
import { propertyOf } from "./links";
import { maskOn } from "./mask-target";
import { Flicks, Id, type Project } from "./schema";
import { flicksPerFrame, type Rate } from "./time";

type Component = Record<string, unknown> & {
  type: string;
  keys?: Record<string, Key[]>;
  exprs?: Record<string, Expression>;
};

/** The most keyframes one property of a clip may get from one bake. */
export const MAX_BAKED_KEYS = 20_000;

export const BakeKeyframes = defineCommand({
  type: "keyframe.bake",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    component: z.string().min(1),
    /** The id of an effect, an audio effect or a mask (left out for a mask: the first). */
    effect: Id.optional(),
    /** Numbers that take the same values: one, or both axes of a pair ("scale.x", "scale.y"). */
    paths: z.array(z.string().min(1).max(128)).min(1).max(4),
    /** Timeline time of the first value. */
    start: Flicks,
    /** The property's value at every frame of the sequence from `start` on. */
    values: z.array(z.number()).min(1).max(2_000_000),
  }),
  label: ({ paths }) =>
    `Keyframes from a sound on ${paths.length > 1 ? (paths[0] as string).replace(/\.[xy]$/, "") : paths[0]}`,
  apply: (project: Draft<Project>, { clips, component: type, effect, paths, start, values }) => {
    let reached = 0;
    for (const id of clips) {
      const sequence = project.sequences.find((s) =>
        s.tracks.some((t) => t.clips.some((c) => c.id === id)),
      );
      const track = sequence?.tracks.find((t) => t.clips.some((c) => c.id === id));
      const clip = track?.clips.find((c) => c.id === id);
      if (!sequence || !track || !clip)
        throw new CommandError("not-found", `No clip ${id}`, "clips");
      if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clips");
      const frame = flicksPerFrame(sequence.fps as Rate);
      // The frames of the values that the clip shows.
      const from = Math.max(0, Math.ceil((clip.start - start) / frame));
      const to = Math.min(values.length, Math.ceil((clip.start + clip.duration - start) / frame));
      if (from >= to) continue;
      reached++;
      const component = (
        type === "mask"
          ? maskOn(clip, effect, true)
          : effect !== undefined
            ? repeatableOn(clip, type, effect)
            : componentOn(clip, type)
      ) as Component;
      // Paths that share a list of keys (a pair keyed whole) are written together.
      const lists = new Map<string, { base: KeyValue; axes: (0 | 1 | undefined)[] }>();
      for (const path of paths) {
        const property = propertyOf(component, path);
        if (!property)
          throw new CommandError(
            "rejected",
            ITEM_COMPONENTS.includes(type)
              ? `The ${type} has no number stored there; set it first`
              : `${type}.${path} is not a number that can be keyed`,
            "paths",
          );
        if (component.exprs?.[path])
          throw new CommandError(
            "rejected",
            `${path} follows an expression, which keyframes would not change: remove the expression first`,
            "paths",
          );
        const range = drivableRange(type, path) ?? {};
        for (let n = from; n < to; n++) {
          const v = values[n] as number;
          if (v < (range.min ?? -Infinity) || v > (range.max ?? Infinity))
            throw new CommandError("rejected", `${path} cannot be ${v}`, "values");
        }
        const list = lists.get(property.list);
        if (list) list.axes.push(property.axis);
        else lists.set(property.list, { base: property.base, axes: [property.axis] });
      }
      for (const [name, { base, axes }] of lists) {
        // Plain copies: the keys are read many times over, which a draft makes slow.
        const held = component.keys?.[name];
        const own = held && (JSON.parse(JSON.stringify(held)) as Key[]);
        const whole = !Array.isArray(base) || axes.length === base.length;
        const frames: FrameValue[] = [];
        for (let n = from; n < to; n++) {
          const t = start + n * frame - clip.start;
          const value = values[n] as number;
          if (!Array.isArray(base)) frames.push({ t, v: value });
          else {
            // The other axis of a pair keeps moving as it did.
            const v = whole || !own?.length ? [...base] : [...(undrivenAt(own, t) as number[])];
            for (const axis of axes) v[axis ?? 0] = value;
            frames.push({ t, v });
          }
        }
        const keys = replaceFrames(own, base, frames, frame, clip.duration);
        if (keys.length > MAX_BAKED_KEYS)
          throw new CommandError(
            "rejected",
            `This would make ${keys.length} keyframes on one property (at most ${MAX_BAKED_KEYS}): use a shorter clip, or beats instead of the level`,
            "values",
          );
        (component.keys ??= {})[name] = keys;
      }
    }
    if (reached === 0)
      throw new CommandError("rejected", "The sound does not play while the clips do", "clips");
  },
});

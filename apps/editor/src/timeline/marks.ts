// What the timeline marks on a clip: its keyframe times (every keyed property of every component,
// effects' parameters included) and whether it has effects. Pure functions of the clip, cached by
// the clip object: the store never changes a clip in place, so a clip that did not change keeps
// its entry and a redraw of hundreds of clips costs one lookup each.

import { ITEM_COMPONENTS, type Clip } from "@renderly/core";

/** Fields keyed at one time on one component (an effect is named by its id). */
export interface KeyGroup {
  component: string;
  effect?: string;
  fields: string[];
}

/** A clip's keys by clip time (sorted), each with what is keyed there. */
export type KeyTimes = ReadonlyMap<number, readonly KeyGroup[]>;

/** "on" when any effect is enabled, "off" when it has effects and all are off, else null. */
export type EffectState = "on" | "off" | null;

interface Marks {
  keys: KeyTimes;
  effects: EffectState;
}

const cache = new WeakMap<Clip, Marks>();

type Component = {
  type: string;
  id?: unknown;
  enabled?: unknown;
  keys?: Record<string, readonly { t: number }[]>;
};

function compute(clip: Clip): Marks {
  const byTime = new Map<number, KeyGroup[]>();
  let any = false;
  let enabled = false;
  for (const c of clip.components as readonly Component[]) {
    if (c.type === "effect") {
      any = true;
      if (c.enabled !== false) enabled = true;
    }
    if (!c.keys) continue;
    const effect =
      (ITEM_COMPONENTS as readonly string[]).includes(c.type) && typeof c.id === "string"
        ? c.id
        : undefined;
    for (const [field, list] of Object.entries(c.keys)) {
      // The volume from before a ducking (S8.3) is kept with the clip, not shown.
      if (field === "unducked") continue;
      for (const key of list) {
        // A looping list keeps keys from before a trim (schema 19): they are not on the clip.
        // Nor are a time remap's keys past its end (S9.6): trims never cut those.
        if (key.t < 0 || key.t > clip.duration) continue;
        let groups = byTime.get(key.t);
        if (!groups) byTime.set(key.t, (groups = []));
        let group = groups.find((g) => g.component === c.type && g.effect === effect);
        if (!group) {
          group = { component: c.type, ...(effect === undefined ? {} : { effect }), fields: [] };
          groups.push(group);
        }
        if (!group.fields.includes(field)) group.fields.push(field);
      }
    }
  }
  const keys = new Map([...byTime].sort((a, b) => a[0] - b[0]));
  return { keys, effects: any ? (enabled ? "on" : "off") : null };
}

function marksOf(clip: Clip): Marks {
  let marks = cache.get(clip);
  if (!marks) cache.set(clip, (marks = compute(clip)));
  return marks;
}

/** Every keyframe time of a clip (clip time), deduplicated, with what is keyed at each. */
export const clipKeyTimes = (clip: Clip): KeyTimes => marksOf(clip).keys;

/** Whether the clip has effects, and whether any is on. */
export const clipEffects = (clip: Clip): EffectState => marksOf(clip).effects;

/**
 * The `keyframe.move` payload that retimes every key at clip time `t` (timeline time `from`) to
 * timeline time `to`; null when nothing is keyed there.
 */
export function moveKeysPayload(clip: Clip, from: number, to: number) {
  const [first, ...also] = clipKeyTimes(clip).get(from - clip.start) ?? [];
  if (!first) return null;
  return {
    clip: clip.id,
    component: first.component,
    ...(first.effect === undefined ? {} : { effect: first.effect }),
    fields: [...first.fields],
    ...(also.length > 0
      ? {
          also: also.map((g) => ({
            component: g.component,
            ...(g.effect === undefined ? {} : { effect: g.effect }),
            fields: [...g.fields],
          })),
        }
      : {}),
    from,
    to,
  };
}

// Effect commands (S3.2): pack effects on clips and adjustment layers. An effect names its item
// as pack/item@version; the project's `packs` list pins each pack it uses with its content hash
// (AGENTS rule 7), so `effect.add` records it and `effect.remove` drops a pack nothing uses any
// more. Parameter values are what the control shows; numbers and points can be keyframed through
// the keyframe commands with `component: "effect"` and the effect's id. `effect.update` (S3.5)
// moves a clip's effect to another version of its pack, explicitly and as one undo step.

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { EffectParamValue, Keys } from "./components";
import { effectOn, keyAt } from "./keyframe-commands";
import { canAnimate, colourToKey, isHexColour, type Key } from "./keyframes";
import { Flicks, Id, type Clip, type Project } from "./schema";

type DClip = Draft<Clip>;
type Component = Record<string, unknown> & { keys?: Record<string, Key[]> };

const VERSION = z.string().regex(/^\d+\.\d+\.\d+$/, "must be MAJOR.MINOR.PATCH");
const HASH = z.string().regex(/^sha256-[A-Za-z0-9+/=]+$/, "must be a sha256 content hash");

function unlocked(project: Draft<Project>, id: string): DClip {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (!clip) continue;
      if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clips");
      if (track.kind === "audio")
        throw new CommandError("rejected", "Effects go on picture clips", "clips");
      return clip;
    }
  throw new CommandError("not-found", `No clip ${id}`, "clips");
}

const effectsOfClip = (clip: Clip | DClip) =>
  (clip.components as Component[]).filter((c) => c["type"] === "effect");

/** A generator is its clip's picture: it shares the parameter commands, not the list's. */
function refuseGenerator(component: Component, why: string): void {
  if (component["type"] === "generator") throw new CommandError("rejected", why, "id");
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Drops packs from the project's list that no effect, transition or other item uses (the app's own packs never
 * list).
 */
export function dropUnusedPack(project: Draft<Project>, pack: string, version: string): void {
  const used = project.sequences.some((s) =>
    s.tracks.some((t) =>
      t.clips.some(
        (c) =>
          (c.sticker?.pack === pack && c.sticker.version === version) ||
          (c.components as Component[]).some(
            (e) =>
              ((e["type"] === "effect" ||
                // A generator clip's item (version 32).
                e["type"] === "generator" ||
                e["type"] === "transitionOut" ||
                // A caption clip's style (version 16).
                e["type"] === "captionStyle") &&
                e["pack"] === pack &&
                e["version"] === version) ||
              // A text's animation slots (version 13).
              (e["type"] === "textAnimation" &&
                ["in", "out", "loop"].some((slot) => {
                  const use = e[slot] as { pack?: string; version?: string } | undefined;
                  return use?.pack === pack && use.version === version;
                })),
          ),
      ),
    ),
  );
  if (!used) project.packs = project.packs.filter((p) => !(p.id === pack && p.version === version));
}

/**
 * Pins a pack in the project's list with its content hash (AGENTS rule 7), for an effect or a
 * transition about to use it. The app's own `builtin.` packs are never listed.
 */
export function pinPack(
  project: Draft<Project>,
  pack: string,
  version: string,
  hash: string | undefined,
): void {
  if (pack.startsWith("builtin.")) return;
  if (!hash)
    throw new CommandError("rejected", "A pack item needs the pack's content hash", "hash");
  const pinned = project.packs.find((p) => p.id === pack && p.version === version);
  if (pinned && pinned.hash !== hash)
    throw new CommandError(
      "rejected",
      `The project already uses another copy of ${pack}@${version}; a published version never changes`,
      "hash",
    );
  if (!pinned) project.packs.push({ id: pack, version, hash });
}

/** Puts an effect on clips, after their other effects. */
export const AddEffect = defineCommand({
  type: "effect.add",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    /** The effect's id on each clip (made by the caller, so the command is deterministic). */
    id: Id,
    pack: z.string().min(1).max(64),
    item: z.string().min(1).max(64),
    version: VERSION,
    /** The pack's content hash; needed for every pack but the app's own (`builtin.`). */
    hash: HASH.optional(),
    /** Values to start from; every parameter left out is at the item's default. */
    params: z.record(z.string(), EffectParamValue).default({}),
  }),
  label: ({ clips, item }) => `Add ${item}${clips.length > 1 ? ` to ${clips.length} clips` : ""}`,
  apply: (project, { clips, id, pack, item, version, hash, params }) => {
    pinPack(project, pack, version, hash);
    for (const clipId of clips) {
      const clip = unlocked(project, clipId);
      if (effectsOfClip(clip).some((e) => e["id"] === id))
        throw new CommandError("rejected", `The clip already has an effect ${id}`, "id");
      (clip.components as Component[]).push({
        type: "effect",
        id,
        pack,
        item,
        version,
        enabled: true,
        params: JSON.parse(JSON.stringify(params)) as Record<string, unknown>,
      });
    }
  },
});

export const RemoveEffect = defineCommand({
  type: "effect.remove",
  payload: z.strictObject({ clips: z.array(Id).min(1), id: Id }),
  label: ({ clips }) => `Remove ${plural(clips.length > 1 ? clips.length : 1, "effect")}`,
  apply: (project, { clips, id }) => {
    const packs = new Set<string>();
    for (const clipId of clips) {
      const clip = unlocked(project, clipId);
      const effect = effectOn(clip, id);
      refuseGenerator(effect, "Delete the clip to remove its generator");
      packs.add(JSON.stringify([effect["pack"], effect["version"]]));
      const list = clip.components as Component[];
      list.splice(list.indexOf(effect), 1);
    }
    for (const key of packs) {
      const [pack, version] = JSON.parse(key) as [string, string];
      dropUnusedPack(project, pack, version);
    }
  },
});

/**
 * Changes an effect on clips: one parameter (or one element of a point, with `index`), and/or
 * whether it is on. With `time`, an animated parameter takes the value into its key there (added
 * without changing the motion when there is none), as `component.setMany` does.
 */
export const SetEffect = defineCommand({
  type: "effect.set",
  payload: z
    .strictObject({
      clips: z.array(Id).min(1),
      id: Id,
      param: z.string().min(1).optional(),
      value: EffectParamValue.optional(),
      index: z.int().min(0).max(1).optional(),
      enabled: z.boolean().optional(),
      time: Flicks.optional(),
      /** Record mode (S5.2): with `time`, a parameter that can animate is keyed there. */
      record: z.boolean().optional(),
    })
    .refine((p) => (p.param === undefined) === (p.value === undefined), {
      message: "`param` and `value` go together",
    })
    .refine((p) => p.param !== undefined || p.enabled !== undefined, "changes nothing"),
  label: ({ param, enabled }) =>
    param ? `Change ${param}` : enabled ? "Turn effect on" : "Turn effect off",
  apply: (project, { clips, id, param, value, index, enabled, time, record }) => {
    for (const clipId of clips) {
      const clip = unlocked(project, clipId);
      const effect = effectOn(clip, id);
      if (enabled !== undefined) {
        refuseGenerator(effect, "Turn the clip off to hide its generator");
        effect["enabled"] = enabled;
      }
      if (param === undefined || value === undefined) continue;
      const params = (effect["params"] ??= {}) as Record<string, unknown>;
      let holder: Record<string, unknown> = params;
      let slot = param;
      const recorded = record === true && canAnimate(params[param] ?? value);
      if (time !== undefined && (recorded || (effect.keys?.[param]?.length ?? 0) > 0)) {
        const local = time - clip.start;
        if (local < 0 || local > clip.duration)
          throw new CommandError(
            "rejected",
            recorded
              ? "Recording keys: put the playhead on the clip"
              : `${param} is animated: put the playhead on the clip`,
            "time",
          );
        holder = keyAt(effect, param, local, params[param] ?? value) as unknown as Record<
          string,
          unknown
        >;
        slot = "v";
      }
      let next = JSON.parse(JSON.stringify(value)) as unknown;
      // A colour's keys hold its components (keyframes.ts).
      if (slot === "v" && isHexColour(next)) next = colourToKey(next);
      if (index === undefined) {
        holder[slot] = next;
        continue;
      }
      const current = holder[slot];
      if (!Array.isArray(current) || typeof next !== "number" || index >= current.length)
        throw new CommandError("rejected", `${param} has no element ${index}`, "index");
      current[index] = next;
    }
  },
});

/** Moves an effect to `to` among the clip's effects (the order stylize effects run in). */
export const MoveEffect = defineCommand({
  type: "effect.move",
  payload: z.strictObject({ clip: Id, id: Id, to: z.int().min(0) }),
  label: () => "Reorder effects",
  apply: (project, { clip: clipId, id, to }) => {
    const clip = unlocked(project, clipId);
    const list = clip.components as Component[];
    const effects = effectsOfClip(clip);
    const effect = effectOn(clip, id);
    refuseGenerator(effect, "A clip's generator has no place among its effects");
    if (to >= effects.length)
      throw new CommandError("rejected", `The clip has ${effects.length} effects`, "to");
    const from = effects.indexOf(effect);
    if (from === to) return;
    const reordered = effects.map((e) => JSON.parse(JSON.stringify(e)) as Component);
    const [moved] = reordered.splice(from, 1);
    reordered.splice(to, 0, moved as Component);
    // Effects keep their places in the component list; only which effect sits where changes.
    const slots = list.flatMap((c, i) => (c["type"] === "effect" ? [i] : []));
    slots.forEach((slot, i) => (list[slot] = reordered[i] as Component));
  },
});

/**
 * Moves one clip's effect to another version of its pack ("update this clip", S3.5). Installing
 * a newer version never changes a clip: clips stay pinned until this runs, as one undo step. The
 * caller maps the stored values onto the new version's parameters (`mapEffectValues` in
 * `@renderly/packs`: by key, keeping values whose type still fits, new defaults otherwise) and
 * passes the result, so the command stays deterministic. The new version is pinned like
 * `effect.add` pins one, and the old one is dropped once nothing uses it.
 */
export const UpdateEffect = defineCommand({
  type: "effect.update",
  payload: z.strictObject({
    clip: Id,
    id: Id,
    version: VERSION,
    hash: HASH,
    params: z.record(z.string(), EffectParamValue).default({}),
    keys: Keys.default({}),
  }),
  label: ({ version }) => `Update effect to ${version}`,
  apply: (project, { clip: clipId, id, version, hash, params, keys }) => {
    const clip = unlocked(project, clipId);
    const effect = effectOn(clip, id);
    const pack = effect["pack"] as string;
    const from = effect["version"] as string;
    if (pack.startsWith("builtin."))
      throw new CommandError("rejected", "The app's own effects update with the app", "clip");
    if (from === version)
      throw new CommandError("rejected", `The effect already uses ${pack}@${version}`, "version");
    const pinned = project.packs.find((p) => p.id === pack && p.version === version);
    if (pinned && pinned.hash !== hash)
      throw new CommandError(
        "rejected",
        `The project already uses another copy of ${pack}@${version}; a published version never changes`,
        "hash",
      );
    if (!pinned) project.packs.push({ id: pack, version, hash });
    effect["version"] = version;
    effect["params"] = JSON.parse(JSON.stringify(params)) as Record<string, unknown>;
    if (Object.keys(keys).length > 0) effect.keys = JSON.parse(JSON.stringify(keys)) as never;
    else delete effect.keys;
    dropUnusedPack(project, pack, from);
  },
});

// Commands for S3.10's pack item types, one undo step each:
// - `sticker.add` puts a sticker clip on a video track, pinning its pack like an effect's.
// - `animation.apply` turns an animation preset into ordinary transform keyframes on clips,
//   relative to how each clip is set; the person can edit them like any other keys. A camera clip
//   (S7.4) gets keys on its viewfinder that move the picture the same way.
// Curve presets need no command of their own: a speed curve goes through `clip.speed` and an
// easing through `keyframe.ease` with `bezier`. Adjustment presets go through `component.setMany`.

import type { Draft } from "immer";
import { z } from "./zod";
import { CommandError, defineCommand } from "./commands";
import { componentDefaults } from "./components";
import { pinPack } from "./effect-commands";
import { componentOn } from "./keyframe-commands";
import { applyBezier, NAMED_EASINGS, valueAt, type BezierCurve, type Key } from "./keyframes";
import { isSeparated } from "./pairs";
import { Flicks, Id, type Clip, type Project } from "./schema";
import { AddClips } from "./timeline-commands";
import { flicksPerFrame } from "./time";
import { isCamera } from "./timeline";

type DClip = Draft<Clip>;
type Component = Record<string, unknown> & { keys?: Record<string, Key[]> };

const VERSION = z.string().regex(/^\d+\.\d+\.\d+$/, "must be MAJOR.MINOR.PATCH");
const HASH = z.string().regex(/^sha256-[A-Za-z0-9+/=]+$/, "must be a sha256 content hash");

/** A sticker clip's size in the frame when it is added: half the frame's height (or width). */
export const STICKER_SCALE = 0.5;

/** Adds a sticker clip; its pack is pinned first (the app's own `builtin.` packs never are). */
export const AddSticker = defineCommand({
  type: "sticker.add",
  payload: z.strictObject({
    track: Id,
    mode: z.enum(["overwrite", "insert"]).default("overwrite"),
    /** The new clip's id (made by the caller, so the command is deterministic). */
    id: Id,
    start: Flicks,
    duration: z.int().positive(),
    pack: z.string().min(1).max(64),
    item: z.string().min(1).max(64),
    version: VERSION,
    /** The pack's content hash; needed for every pack but the app's own. */
    hash: HASH.optional(),
  }),
  label: ({ item }) => `Add the ${item} sticker`,
  apply: (project, { track, mode, id, start, duration, pack, item, version, hash }) => {
    pinPack(project, pack, version, hash);
    const transform = {
      ...componentDefaults("transform"),
      scale: [STICKER_SCALE, STICKER_SCALE],
    };
    const payload = AddClips.payload.parse({
      track,
      mode,
      clips: [
        {
          id,
          sticker: { pack, item, version },
          start,
          duration,
          components: [transform],
        },
      ],
    });
    AddClips.apply(project, payload);
  },
});

// --- animation presets ---

const Ease = z.union([
  z.enum(["linear", "hold", "easeIn", "easeOut", "easeInOut"]),
  z.tuple([
    z.number().min(0).max(1),
    z.number().min(-2).max(3),
    z.number().min(0).max(1),
    z.number().min(-2).max(3),
  ]),
]);

function presetKeys<V extends z.ZodType>(value: V) {
  return z
    .array(z.strictObject({ t: z.number().min(0).max(1), v: value, ease: Ease.default("linear") }))
    .min(1)
    .max(64);
}

const Factor = z.number().min(0.001).max(100);

/** An animation preset as the pack item has it (manifest.ts `animationSchema`). */
export const AnimationPreset = z.strictObject({
  kind: z.enum(["in", "out", "combo"]),
  /** Flicks an "in" or "out" preset runs for (the clip's length when shorter). */
  duration: z.int().positive().optional(),
  keys: z.strictObject({
    opacity: presetKeys(z.number().min(0).max(1)).optional(),
    scale: presetKeys(z.union([Factor, z.tuple([Factor, Factor])])).optional(),
    position: presetKeys(z.tuple([z.number(), z.number()])).optional(),
    rotation: presetKeys(z.number()).optional(),
  }),
});
export type AnimationPresetValue = z.infer<typeof AnimationPreset>;

/** Half a second: an "in" or "out" preset that names no duration. */
export const DEFAULT_ANIMATION_DURATION = 352_800_000;

type Property = "opacity" | "scale" | "position" | "rotation";
type Value = number | number[];

/** The clip's own value of a property at clip time `t` (from its keys when it has some). */
function baseValue(transform: Component, property: Property, t: number): Value {
  const keys = transform.keys?.[property];
  if (keys && keys.length > 0) return valueAt(keys, t);
  const own = transform[property];
  return Array.isArray(own) ? [...(own as number[])] : (own as number);
}

/** A preset value made absolute against the clip's own value. */
function absolute(property: Property, base: Value, v: number | number[]): Value {
  const pair = (x: Value): [number, number] => (Array.isArray(x) ? [x[0] ?? 0, x[1] ?? 0] : [x, x]);
  switch (property) {
    case "opacity":
      return Math.min(1, Math.max(0, (base as number) * (v as number)));
    case "rotation":
      return (base as number) + (v as number);
    case "scale": {
      const [bx, by] = pair(base);
      const [fx, fy] = pair(v);
      return [Math.max(1e-6, bx * fx), Math.max(1e-6, by * fy)];
    }
    case "position": {
      const [bx, by] = pair(base);
      const [dx, dy] = pair(v);
      return [bx + dx, by + dy];
    }
  }
}

const curveOf = (ease: z.infer<typeof Ease>): BezierCurve | null =>
  Array.isArray(ease)
    ? (ease as unknown as BezierCurve)
    : typeof ease === "string"
      ? (NAMED_EASINGS[ease] ?? null)
      : null;

type PresetKeys = AnimationPresetValue["keys"];

/** A preset property's value at `t` (0-1 over its span), straight between its keys. */
function presetAt(
  keys: PresetKeys["scale"] | PresetKeys["rotation"],
  t: number,
  rest: number,
): [number, number] {
  const pair = (v: number | number[]): [number, number] =>
    Array.isArray(v) ? [v[0] ?? rest, v[1] ?? rest] : [v, v];
  if (!keys || keys.length === 0) return [rest, rest];
  const list = [...keys].sort((a, b) => a.t - b.t);
  const after = list.findIndex((k) => k.t >= t);
  const b = list[after < 0 ? list.length - 1 : after] as (typeof list)[number];
  const a = after > 0 ? (list[after - 1] as (typeof list)[number]) : b;
  const u = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
  const [from, to] = [pair(a.v), pair(b.v)];
  return [from[0] + (to[0] - from[0]) * u, from[1] + (to[1] - from[1]) * u];
}

/**
 * A preset for a camera's viewfinder (decision 0043): keys that move the picture as the preset
 * moves a clip. A viewfinder shows the inverse of its own movement, so a picture growing by `f`,
 * turning by `r` and moved by `d` on screen needs a viewfinder `1/f` the size, turned `-r` and moved
 * by `-d` in its own axes. `turned` is the camera's own rotation and `scaled` its size where the
 * preset meets it: a camera already zoomed in moves less for the same movement on screen.
 */
function cameraKeys(
  keys: PresetKeys,
  aspect: number,
  turned: number,
  scaled: readonly [number, number],
): PresetKeys {
  const scale = keys.scale?.map((k) => ({
    ...k,
    v: (Array.isArray(k.v) ? [1 / (k.v[0] ?? 1), 1 / (k.v[1] ?? 1)] : 1 / k.v) as typeof k.v,
  }));
  const rotation = keys.rotation?.map((k) => ({ ...k, v: -k.v }));
  const position = keys.position?.map((k) => {
    const [fx, fy] = presetAt(keys.scale, k.t, 1);
    const [r] = presetAt(keys.rotation, k.t, 0);
    const turn = (x: number, y: number, degrees: number): [number, number] => {
      const a = (degrees * Math.PI) / 180;
      return [Math.cos(a) * x - Math.sin(a) * y, Math.sin(a) * x + Math.cos(a) * y];
    };
    // In units of the frame's height, so turning keeps lengths.
    const [x, y] = turn(-(k.v[0] ?? 0) * aspect, -(k.v[1] ?? 0), -r);
    const [vx, vy] = turn((x / fx) * scaled[0], (y / fy) * scaled[1], turned);
    return { ...k, v: [vx / aspect, vy] as [number, number] };
  });
  return {
    ...(scale ? { scale } : {}),
    ...(rotation ? { rotation } : {}),
    ...(position ? { position } : {}),
  };
}

/**
 * Applies an animation preset to clips as ordinary transform keyframes, in one step. The preset's
 * span is the first `duration` of each clip ("in"), its last ("out") or all of it ("combo"); keys
 * the clip already had for the same property inside that span are replaced, the rest are kept, so
 * an "in" and an "out" preset can be combined. Values are relative to the clip's own value where
 * the preset meets the rest of the clip (its end for "in", its start otherwise). With `stretch` the
 * preset runs over the whole clip whatever its kind. A camera clip is keyed on its viewfinder, so
 * that what it films moves as the preset says (`cameraKeys`); it has no opacity to key.
 */
export const ApplyAnimation = defineCommand({
  type: "animation.apply",
  payload: z.strictObject({
    clips: z.array(Id).min(1),
    /** The preset's name, for the undo step. */
    name: z.string().max(80).default("animation"),
    preset: AnimationPreset,
    /** Scale the preset's times to the clip's whole length. */
    stretch: z.boolean().optional(),
  }),
  label: ({ name, clips }) => `Apply ${name}${clips.length > 1 ? ` to ${clips.length} clips` : ""}`,
  apply: (project, { clips, preset, stretch }) => {
    if (Object.keys(preset.keys).length === 0)
      throw new CommandError("rejected", "The preset animates nothing", "preset.keys");
    for (const id of clips) {
      const { clip, frame, aspect } = pictureClip(project, id);
      const length = clip.duration;
      const span =
        preset.kind === "combo" || stretch
          ? length
          : Math.min(length, preset.duration ?? DEFAULT_ANIMATION_DURATION);
      const from = preset.kind === "out" ? length - span : 0;
      const to = from + span;
      const anchor = preset.kind === "in" ? to : from;
      const camera = isCamera(clip);
      const transform = componentOn(clip, camera ? "camera" : "transform");
      const moves = camera
        ? cameraKeys(
            preset.keys,
            aspect,
            baseValue(transform, "rotation", anchor) as number,
            baseValue(transform, "scale", anchor) as [number, number],
          )
        : preset.keys;
      if (Object.keys(moves).length === 0)
        throw new CommandError(
          "rejected",
          "A camera has no opacity: this preset moves nothing on it",
          "clips",
        );
      for (const property of ["opacity", "scale", "position", "rotation"] as const) {
        const keys = moves[property];
        if (!keys) continue;
        if (isSeparated(transform, property))
          throw new CommandError(
            "rejected",
            `${property} is keyed per axis: join it to apply an animation`,
            "preset.keys",
          );
        const base = baseValue(transform, property, anchor);
        // Preset keys on whole frames of the sequence, in order; a later key at the same frame wins.
        const made = new Map<number, { v: Value; ease: z.infer<typeof Ease> }>();
        for (const key of keys) {
          const t = Math.min(to, Math.max(from, from + Math.round((key.t * span) / frame) * frame));
          made.set(t, { v: absolute(property, base, key.v), ease: key.ease });
        }
        const kept = (transform.keys?.[property] ?? []).filter((k) => k.t < from || k.t > to);
        let list: Key[] = [
          ...kept.map((k) => ({ ...k })),
          ...[...made].map(([t, { v, ease }]) => ({
            t,
            v,
            ease: ease === "hold" ? ("hold" as const) : ("linear" as const),
          })),
        ].sort((a, b) => a.t - b.t);
        // Eased spans: from each preset key to the next preset key.
        const times = [...made.keys()].sort((a, b) => a - b);
        times.forEach((t, i) => {
          const next = times[i + 1];
          const curve = curveOf((made.get(t) as { ease: z.infer<typeof Ease> }).ease);
          if (next === undefined || !curve) return;
          list = applyBezier(
            list,
            list.findIndex((k) => k.t === t),
            curve,
          );
        });
        transform.keys = { ...(transform.keys ?? {}), [property]: list };
      }
    }
  },
});

/** A clip on a video track (or an adjustment layer's track), unlocked, with its sequence's frame
 *  length and shape. */
function pictureClip(
  project: Draft<Project>,
  id: string,
): { clip: DClip; frame: number; aspect: number } {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (!clip) continue;
      if (track.locked) throw new CommandError("rejected", `Track ${track.id} is locked`, "clips");
      if (track.kind === "audio")
        throw new CommandError("rejected", "Animation presets go on picture clips", "clips");
      return {
        clip,
        frame: flicksPerFrame(sequence.fps),
        aspect: sequence.width / sequence.height,
      };
    }
  throw new CommandError("not-found", `No clip ${id}`, "clips");
}

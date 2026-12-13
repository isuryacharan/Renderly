// Applying S3.10's pack items, each as one undo step through commands:
// - an animation preset: `animation.apply` (ordinary transform keys on the clips);
// - a speed curve preset: `clip.speed` with the curve;
// - an easing curve preset: `keyframe.ease` with its Bézier, on every key the clips have at the
//   playhead (the span after it);
// - an adjustment preset: the clips' `adjust` values (every field, as the colour presets do);
// - a sticker: `sticker.add` at the playhead, on the top video track with room (else a new one).

import {
  createId,
  flicksPerFrame,
  FLICKS_PER_SECOND,
  ADJUST_FIELDS,
  ITEM_COMPONENTS,
  type ProjectStore,
  type ViewStore,
  type Clip,
} from "@renderly/core";
import { currentSequence } from "../effects/apply";
import { effectLibrary } from "../effects/library";
import { libraryPrefs } from "../effects/prefs";
import { itemLibrary, type ItemEntry, type PresetEntry, type StickerEntry } from "./library";

export type ApplyResult = { ok: true } | { ok: false; message: string };

const fail = (message: string): ApplyResult => ({ ok: false, message });

/** Applies the preset `key` to `clips` (its pack is fetched first when it is not here). */
export async function applyItem(
  store: ProjectStore,
  view: ViewStore,
  key: string,
  clips: readonly string[],
  /** An animation preset's keys run over the whole clip instead of its own time. */
  stretch = false,
): Promise<ApplyResult> {
  const loaded = await itemLibrary.load(key);
  if (!loaded.ok) return loaded;
  const result =
    loaded.item.kind === "sticker"
      ? addSticker(store, view, loaded.item)
      : applyPreset(store, view, loaded.item, clips, stretch);
  if (result.ok) libraryPrefs.used(key);
  return result;
}

export function applyPreset(
  store: ProjectStore,
  view: ViewStore,
  entry: PresetEntry,
  clips: readonly string[],
  stretch = false,
): ApplyResult {
  if (clips.length === 0) return fail("Select a picture clip to apply the preset to.");
  const name = entry.def.name;
  if (entry.kind === "animation") {
    const { kind, duration, keys } = entry.def;
    const result = store.dispatch({
      type: "animation.apply",
      payload: {
        clips: [...clips],
        name,
        ...(stretch ? { stretch: true } : {}),
        preset: {
          kind,
          ...(duration === undefined ? {} : { duration: Math.round(duration * FLICKS_PER_SECOND) }),
          keys,
        },
      },
    });
    return result.ok ? { ok: true } : fail(result.error.message);
  }
  if (entry.kind === "curve") {
    if (entry.def.kind === "speed") {
      const result = store.dispatch({
        type: "clip.speed",
        payload: { clips: [...clips], curve: entry.def.points ?? [] },
      });
      return result.ok ? { ok: true } : fail(result.error.message);
    }
    return easeAtPlayhead(store, view, clips, entry.def.bezier ?? [0, 0, 1, 1], name);
  }
  const values = entry.def.values as Record<string, number | undefined>;
  const ok = store.transaction(`Apply ${name}`, () =>
    ADJUST_FIELDS.every(
      (field) =>
        store.dispatch({
          type: "component.setMany",
          payload: { clips: [...clips], component: "adjust", field, value: values[field] ?? 0 },
        }).ok,
    ),
  );
  return ok ? { ok: true } : fail("The adjustment preset could not be applied.");
}

type Keyed = { type: string; id?: string; keys?: Record<string, { t: number }[]> };

/** Eases the span after every key the clips have at the playhead, by `bezier`, in one step. */
function easeAtPlayhead(
  store: ProjectStore,
  view: ViewStore,
  clips: readonly string[],
  bezier: readonly number[],
  name: string,
): ApplyResult {
  const playhead = view.get().playhead;
  const all = store.project.sequences.flatMap((s) => s.tracks.flatMap((t) => t.clips));
  const targets: { clip: Clip; component: Keyed; field: string }[] = [];
  for (const id of clips) {
    const clip = all.find((c) => c.id === id);
    if (!clip) continue;
    const t = playhead - clip.start;
    for (const component of clip.components as Keyed[])
      for (const [field, list] of Object.entries(component.keys ?? {})) {
        const at = list.findIndex((k) => k.t === t);
        if (at >= 0 && at < list.length - 1) targets.push({ clip, component, field });
      }
  }
  if (targets.length === 0)
    return fail("Put the playhead on a keyframe that has another after it to apply the easing.");
  let failure: string | null = null;
  store.transaction(`Apply ${name}`, () =>
    targets.every(({ clip, component, field }) => {
      const result = store.dispatch({
        type: "keyframe.ease",
        payload: {
          clips: [clip.id],
          component: component.type,
          ...((ITEM_COMPONENTS as readonly string[]).includes(component.type) && component.id
            ? { effect: component.id }
            : {}),
          fields: [field],
          time: playhead,
          bezier,
        },
      });
      if (!result.ok) failure = result.error.message;
      return result.ok;
    }),
  );
  return failure ? fail(failure) : { ok: true };
}

/** A clip with no source a library item makes: what its command needs besides its place. */
interface Made {
  /** The undo step's name. */
  label: string;
  /** Seconds it lasts where there is room. */
  seconds: number;
  type: "sticker.add" | "generator.add";
  payload: { pack: string; item: string; version: string; hash?: string };
}

/**
 * Adds a sticker or a generator at the playhead for its length (to the next clip, at least a
 * frame), on the top unlocked video track with room there, else on a new video track above the
 * others; one undo step, and the new clip is selected.
 */
function addMade(store: ProjectStore, view: ViewStore, made: Made): ApplyResult {
  const sequence = currentSequence(store, view);
  if (!sequence) return fail("There is no sequence to add it to.");
  const frame = flicksPerFrame(sequence.fps);
  const start = Math.floor(view.get().playhead / frame) * frame;
  const wanted = Math.max(frame, Math.round((made.seconds * FLICKS_PER_SECOND) / frame) * frame);
  const room = (clips: readonly Clip[]) => {
    if (clips.some((c) => c.start <= start && start < c.start + c.duration)) return 0;
    const next = clips.find((c) => c.start > start)?.start ?? Infinity;
    return Math.floor((Math.min(start + wanted, next) - start) / frame) * frame;
  };
  const track = [...sequence.tracks]
    .reverse()
    .find((t) => t.kind === "video" && !t.locked && !t.magnetic && room(t.clips) >= frame);
  const id = createId();
  let failure: string | null = null;
  const ok = store.transaction(made.label, () => {
    let trackId = track?.id;
    if (!trackId) {
      trackId = createId();
      const added = store.dispatch({
        type: "track.add",
        payload: { sequence: sequence.id, id: trackId, kind: "video" },
      });
      if (!added.ok) return ((failure = added.error.message), false);
    }
    const result = store.dispatch({
      type: made.type,
      payload: {
        track: trackId,
        id,
        start,
        duration: track ? room(track.clips) : wanted,
        ...made.payload,
      },
    });
    if (!result.ok) failure = result.error.message;
    return result.ok;
  });
  if (!ok) return fail(failure ?? "It could not be added.");
  view.set({ selection: [id] });
  return { ok: true };
}

/** Adds a sticker at the playhead for its default length. */
export const addSticker = (store: ProjectStore, view: ViewStore, entry: StickerEntry) =>
  addMade(store, view, {
    label: `Add the ${entry.def.name} sticker`,
    seconds: entry.def.duration,
    type: "sticker.add",
    payload: {
      pack: entry.pack,
      item: entry.def.id,
      version: entry.version,
      ...(entry.builtin ? {} : { hash: entry.hash }),
    },
  });

/** How long a new generator clip is (its edges drag to any length). */
const GENERATOR_SECONDS = 5;

/**
 * Adds the generator `key` at the playhead (S12.1). The index says all its clip names, so it goes
 * on before its pack is here: the project using it is what fetches the pack, as with effects.
 */
export function addGenerator(store: ProjectStore, view: ViewStore, key: string): ApplyResult {
  const item = effectLibrary.info(key);
  if (!item) return fail("That generator is not in the library.");
  const result = addMade(store, view, {
    label: `Add ${item.name}`,
    seconds: GENERATOR_SECONDS,
    type: "generator.add",
    payload: {
      pack: item.pack,
      item: item.item,
      version: item.version,
      ...(item.pack.startsWith("builtin.") ? {} : { hash: item.hash }),
    },
  });
  if (result.ok) libraryPrefs.used(key);
  return result;
}

export type { ItemEntry };

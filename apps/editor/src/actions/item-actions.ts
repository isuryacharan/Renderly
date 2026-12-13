// S3.10's library tabs and "Save as pack item": apply a preset (animation, curve or adjustment)
// to the selected clips or the clip at the playhead, add a sticker at the playhead, save a clip's
// animation, speed curve or colour as an item of the personal pack, and export that pack as a zip; add a generator (S12.1) at the playhead and give one another variation.
// The tile and save actions run with arguments (an item's key; a kind and a name), so they take
// no keys and stay out of the palette; exporting the personal pack is an ordinary action.

import { isGenerator, type Clip } from "@renderly/core";
import { playheadTarget, presetTargets } from "../effects/apply";
import { generatorOf, nextSeed } from "../effects/generators";
import { addGenerator, applyItem } from "../items/apply";
import {
  adjustmentFromClip,
  animationFromClip,
  curveFromClip,
  personalPack,
  type SavedKind,
} from "../items/personal-pack";
import type { Action, ActionContext } from "./registry";

const writable = (ctx: ActionContext) => !ctx.readOnly;
const keyArg = (args?: Record<string, unknown>) =>
  typeof args?.["key"] === "string" ? args["key"] : null;

async function apply(ctx: ActionContext, key: string | null, clips: string[], stretch = false) {
  if (!key) return;
  const result = await applyItem(ctx.store, ctx.view, key, clips, stretch);
  if (!result.ok) ctx.notify?.(result.message);
}

function generate(ctx: ActionContext, args?: Record<string, unknown>) {
  const key = keyArg(args);
  if (!key) return;
  const result = addGenerator(ctx.store, ctx.view, key);
  if (!result.ok) ctx.notify?.(result.message);
}

/** The selected generator clips (S12.1), on unlocked tracks. */
function selectedGenerators(ctx: ActionContext): Clip[] {
  const selected = new Set(ctx.view.get().selection);
  return ctx.store.project.sequences.flatMap((s) =>
    s.tracks
      .filter((track) => !track.locked)
      .flatMap((track) => track.clips.filter((c) => selected.has(c.id) && isGenerator(c))),
  );
}

/** The one selected clip, for saving its settings. */
function selectedClip(ctx: ActionContext): Clip | null {
  const selection = ctx.view.get().selection;
  if (selection.length !== 1) return null;
  for (const sequence of ctx.store.project.sequences)
    for (const track of sequence.tracks)
      for (const clip of track.clips) if (clip.id === selection[0]) return clip;
  return null;
}

const FROM_CLIP = {
  animation: [
    animationFromClip,
    "The clip has no position, scale, rotation or opacity keys to save.",
  ],
  curve: [curveFromClip, "The clip has no speed curve to save."],
  adjustment: [adjustmentFromClip, "The clip's colour is unchanged: there is nothing to save."],
} as const;

async function save(ctx: ActionContext, args?: Record<string, unknown>) {
  const kind = args?.["kind"] as SavedKind | undefined;
  const name = typeof args?.["name"] === "string" ? args["name"].trim() : "";
  if (!kind || !(kind in FROM_CLIP) || !name) return;
  const clip = selectedClip(ctx);
  if (!clip) {
    ctx.notify?.("Select one clip to save its settings as a pack item.");
    return;
  }
  const [make, none] = FROM_CLIP[kind];
  const def = make(clip, name);
  if (!def) {
    ctx.notify?.(none);
    return;
  }
  const result = await personalPack.save(kind, def);
  if (result.ok) ctx.inform?.(`Saved "${name}" to My presets. Export the pack to share it.`);
  else ctx.notify?.(`"${name}" could not be saved: ${result.problems.join("; ")}`);
}

async function exportPack(ctx: ActionContext) {
  const archive = await personalPack.archive();
  if (!archive) {
    ctx.notify?.("My presets is empty: save a preset as a pack item first.");
    return;
  }
  const errors = archive.issues.filter((i) => i.severity === "error");
  if (errors.length > 0) {
    ctx.notify?.(`My presets does not validate: ${errors[0]?.message ?? ""}`);
    return;
  }
  const blob = new Blob([archive.bytes as BlobPart], { type: "application/zip" });
  const picker = (window as { showSaveFilePicker?: (o: unknown) => Promise<FileSystemFileHandle> })
    .showSaveFilePicker;
  if (picker && !navigator.webdriver) {
    try {
      const handle = await picker({
        suggestedName: archive.name,
        types: [{ description: "Renderly pack", accept: { "application/zip": [".zip"] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      ctx.inform?.(`Exported ${archive.name}.`);
    } catch {
      // cancelled
    }
    return;
  }
  // A download (also what automated browsers get, so the check can read the file).
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = archive.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  ctx.inform?.(`Exported ${archive.name}.`);
}

export const ITEM_ACTIONS: Action[] = [
  {
    id: "presets.apply",
    needsArgs: true,
    label: "Apply to the selected clips",
    group: "Edit",
    icon: "effect",
    enabled: writable,
    run: (ctx, args) => {
      const selected = presetTargets(ctx.store, ctx.view);
      const clip = playheadTarget(ctx.store, ctx.view);
      return apply(
        ctx,
        keyArg(args),
        selected.length > 0 ? selected : clip ? [clip] : [],
        (args as { stretch?: unknown } | undefined)?.stretch === true,
      );
    },
  },
  {
    id: "presets.addAtPlayhead",
    needsArgs: true,
    label: "Apply to the clip at the playhead",
    group: "Edit",
    icon: "add",
    enabled: writable,
    run: (ctx, args) => {
      const clip = playheadTarget(ctx.store, ctx.view);
      return apply(ctx, keyArg(args), clip ? [clip] : []);
    },
  },
  {
    id: "stickers.apply",
    needsArgs: true,
    label: "Add the sticker at the playhead",
    group: "Edit",
    icon: "image",
    enabled: writable,
    run: (ctx, args) => apply(ctx, keyArg(args), []),
  },
  {
    id: "stickers.addAtPlayhead",
    needsArgs: true,
    label: "Add the sticker at the playhead",
    group: "Edit",
    icon: "add",
    enabled: writable,
    run: (ctx, args) => apply(ctx, keyArg(args), []),
  },
  {
    id: "generators.apply",
    needsArgs: true,
    label: "Add the generator at the playhead",
    group: "Edit",
    icon: "generator",
    enabled: writable,
    run: generate,
  },
  {
    id: "generators.addAtPlayhead",
    needsArgs: true,
    label: "Add the generator at the playhead",
    group: "Edit",
    icon: "add",
    enabled: writable,
    run: generate,
  },
  {
    id: "generators.variation",
    label: "Another variation of the generator",
    group: "Edit",
    icon: "generator",
    enabled: (ctx) => writable(ctx) && selectedGenerators(ctx).length > 0,
    reason: (ctx) => (selectedGenerators(ctx).length === 0 ? "Select a generator clip" : null),
    run: (ctx) =>
      void ctx.store.transaction("Change the generator's variation", () =>
        selectedGenerators(ctx).every((clip) => {
          const result = ctx.store.dispatch({
            type: "generator.seed",
            payload: { clip: clip.id, seed: nextSeed(generatorOf(clip)?.seed ?? 0) },
          });
          if (!result.ok) ctx.notify?.(result.error.message);
          return result.ok;
        }),
      ),
  },
  {
    id: "items.save",
    needsArgs: true,
    label: "Save as pack item",
    group: "Edit",
    icon: "saved",
    enabled: (ctx) => ctx.view.get().selection.length === 1,
    run: save,
  },
  {
    id: "items.exportPersonalPack",
    label: "Export My presets as a pack",
    group: "Project",
    icon: "export",
    enabled: () => true,
    run: exportPack,
  },
];

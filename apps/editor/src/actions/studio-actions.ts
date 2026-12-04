// Pack Studio's actions (S3.6): open and close the developer mode, open a pack folder, reload it,
// run the checks again, and choose what the item is shown on. None has a default key, so none can
// clash with the keymap; all are in the palette. Registered next to the app's actions.

import { studio } from "../studio/studio";
import type { Action, ActionContext } from "./registry";

const open = (ctx: ActionContext) => ctx.studio?.open === true;
const canPick = () =>
  typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function";

export const STUDIO_ACTIONS: readonly Action[] = [
  {
    id: "studio.toggle",
    label: "Pack Studio",
    group: "Help",
    icon: "pack-studio",
    enabled: (ctx) => !!ctx.studio,
    pressed: open,
    run: (ctx) => ctx.studio?.setOpen(!ctx.studio.open),
  },
  {
    id: "studio.openFolder",
    label: "Open a pack folder",
    group: "Help",
    icon: "folder-open",
    enabled: (ctx) => open(ctx) && canPick(),
    run: async (ctx) => {
      try {
        await studio.pickFolder();
      } catch (error) {
        // Closing the picker is not a failure.
        if (error instanceof DOMException && error.name === "AbortError") return;
        ctx.notify?.(error instanceof Error ? error.message : String(error));
      }
    },
  },
  {
    id: "studio.reconnect",
    label: "Reconnect the pack folder",
    group: "Help",
    icon: "reconnect",
    enabled: (ctx) => open(ctx) && studio.current.reconnect,
    run: () => studio.reconnect(),
  },
  {
    id: "studio.reload",
    label: "Reload the pack",
    group: "Help",
    icon: "refresh",
    enabled: (ctx) => open(ctx) && studio.current.folder !== null && !studio.current.reconnect,
    run: () => studio.reload(true),
  },
  {
    id: "studio.check",
    label: "Run the checks again",
    group: "Help",
    icon: "check",
    enabled: (ctx) => open(ctx) && studio.current.shown !== null && !studio.current.checking,
    run: () => studio.runChecks(),
  },
  {
    id: "studio.onSample",
    label: "Show on the sample picture",
    group: "Help",
    icon: "image",
    enabled: open,
    pressed: (ctx) => open(ctx) && studio.current.target === "sample",
    run: () => studio.setTarget("sample"),
  },
  {
    id: "studio.onClip",
    label: "Show on the selected clip",
    group: "Help",
    icon: "video",
    // Transitions need two clips and a cut: they show on the two sample pictures only.
    enabled: (ctx) => open(ctx) && studio.current.shown?.kind !== "transition",
    pressed: (ctx) => open(ctx) && studio.current.target === "clip",
    run: () => studio.setTarget("clip"),
  },
];

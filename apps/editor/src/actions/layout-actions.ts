// Actions for fitting the editor to the person (S2.10): the command palette, the keymap editor,
// the panel layouts and the interface scale (decision 0025).

import { applyScale, SCALES, scaleLabel, scaleSupported, uiScale } from "../scale";
import type { Action, ActionContext } from "./registry";

const hasLayout = (ctx: ActionContext) => (ctx.layout ?? null) !== null;

export const LAYOUT_ACTIONS: Action[] = [
  {
    id: "help.palette",
    label: "Find an action",
    group: "Help",
    icon: "search",
    keys: ["Mod+K", "Mod+Shift+P"],
    enabled: (ctx) => ctx.showPalette !== undefined,
    run: (ctx) => ctx.showPalette?.(),
  },
  {
    id: "help.keymap",
    label: "Change keyboard shortcuts…",
    group: "Help",
    icon: "keyboard",
    enabled: (ctx) => ctx.showKeymap !== undefined,
    run: (ctx) => ctx.showKeymap?.(),
  },
  {
    id: "help.printShortcuts",
    label: "Print the shortcuts",
    group: "Help",
    icon: "print",
    run: (ctx) => {
      ctx.showShortcuts();
      // Print once the list is on screen.
      requestAnimationFrame(() => requestAnimationFrame(() => print()));
    },
  },
  ...(
    [
      ["edit", "Layout for editing", "Alt+1"],
      ["colour", "Layout for colour", "Alt+2"],
      ["vertical", "Layout for vertical video", "Alt+3"],
      ["captions", "Layout for captions", "Alt+4"],
    ] as const
  ).map(([preset, label, key]): Action => ({
    id: `layout.${preset}`,
    label,
    group: "Layout",
    keys: [key],
    enabled: hasLayout,
    pressed: (ctx) => ctx.layout?.matching() === preset,
    run: (ctx) => {
      ctx.layout?.apply({ preset });
      // The panel layout keeps no library tab: the captions layout opens the caption editor.
      if (preset === "captions") ctx.libraryTab?.("captions");
    },
  })),
  {
    id: "layout.library",
    label: "Show the library",
    group: "Layout",
    enabled: hasLayout,
    pressed: (ctx) => ctx.layout?.shown("library") ?? false,
    run: (ctx) => ctx.layout?.toggle("library"),
  },
  {
    id: "layout.inspector",
    label: "Show the inspector",
    group: "Layout",
    enabled: hasLayout,
    pressed: (ctx) => ctx.layout?.shown("inspector") ?? false,
    run: (ctx) => ctx.layout?.toggle("inspector"),
  },
  {
    id: "layout.save",
    label: "Save the layout…",
    group: "Layout",
    icon: "layout",
    enabled: hasLayout,
    run: (ctx) => ctx.layout?.saveAs(),
  },
  {
    id: "layout.apply",
    label: "Use a saved layout",
    group: "Layout",
    needsArgs: true,
    enabled: (ctx) => (ctx.layout?.saved().length ?? 0) > 0,
    run: (ctx, args) => {
      const name = args?.["name"];
      if (typeof name === "string") ctx.layout?.apply({ saved: name });
    },
  },
  {
    id: "layout.remove",
    label: "Delete a saved layout",
    group: "Layout",
    icon: "delete",
    needsArgs: true,
    enabled: hasLayout,
    run: (ctx, args) => {
      const name = args?.["name"];
      if (typeof name === "string") ctx.layout?.remove(name);
    },
  },
  // Interface size: one action per step, so the palette finds "interface 125". No default keys
  // (Ctrl and = or - is the browser's own page zoom).
  ...SCALES.map((scale): Action => ({
    id: `interface.scale${Math.round(scale * 100)}`,
    label: `Interface size ${scaleLabel(scale)}`,
    group: "Layout",
    enabled: scaleSupported,
    pressed: () => uiScale() === scale,
    run: () => applyScale(scale),
  })),
];

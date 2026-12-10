// Actions for the scopes (S6.4): the scopes panel, which scopes it shows, and the viewer's
// magnifier. The Colour layout (Alt+2) shows the panel; these work in any layout.

import type { ScopeKind } from "@renderly/engine";
import type { IconName } from "@renderly/ui/react";
import type { Action, ActionContext } from "./registry";

const scope = (kind: ScopeKind, label: string, icon: IconName): Action => ({
  id: `scopes.${kind}`,
  label,
  group: "Viewer",
  icon,
  enabled: (ctx) => (ctx.scopes ?? null) !== null,
  pressed: (ctx) => ctx.scopes?.shows(kind) ?? false,
  run: (ctx: ActionContext) => {
    // Choosing a scope while the panel is hidden shows the panel too.
    if (!ctx.scopes?.shows(kind) && !ctx.layout?.shown("scopes")) ctx.layout?.toggle("scopes");
    ctx.scopes?.toggle(kind);
  },
});

export const SCOPE_ACTIONS: Action[] = [
  {
    id: "layout.scopes",
    label: "Show the scopes",
    group: "Layout",
    icon: "scopes",
    enabled: (ctx) => (ctx.layout ?? null) !== null,
    pressed: (ctx) => ctx.layout?.shown("scopes") ?? false,
    run: (ctx) => ctx.layout?.toggle("scopes"),
  },
  scope("histogram", "Histogram", "histogram"),
  scope("waveform", "Waveform", "waveform-scope"),
  scope("parade", "RGB parade", "parade"),
  scope("vectorscope", "Vectorscope", "vectorscope"),
  {
    id: "viewer.magnifier",
    label: "Magnifier",
    group: "Viewer",
    icon: "magnifier",
    enabled: (ctx) => ctx.viewer !== null && ctx.link !== null,
    pressed: (ctx) => ctx.viewer?.magnifier ?? false,
    run: (ctx) => ctx.viewer?.setMagnifier(!ctx.viewer.magnifier),
  },
];

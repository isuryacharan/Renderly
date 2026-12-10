// Actions added by the app quality pass (S2.11): the performance HUD, preview quality and the
// tour. Kept apart from editor-actions.ts; registered next to it by the editor frame. None has a
// default key, so none can clash with the keymap.

import { diagnostics } from "../diagnostics";
import { t } from "../i18n";
import { updates } from "../update/updates";
import type { Action, ActionContext } from "./registry";

const hasPreview = (ctx: ActionContext) => !!ctx.preview;

const quality = (id: string, label: string, value: "auto" | 1 | 0.5 | 0.25): Action => ({
  id,
  label,
  group: "Viewer",
  enabled: hasPreview,
  pressed: (ctx) => ctx.preview?.quality === value,
  run: (ctx) => ctx.preview?.setQuality(value),
});

export const APP_ACTIONS: readonly Action[] = [
  {
    id: "viewer.hud",
    label: "Performance overlay",
    group: "Viewer",
    icon: "performance",
    enabled: hasPreview,
    pressed: (ctx) => ctx.preview?.hud ?? false,
    run: (ctx) => ctx.preview?.setHud(!ctx.preview.hud),
  },
  quality("viewer.qualityAuto", "Preview quality: Auto", "auto"),
  quality("viewer.qualityFull", "Preview quality: Full", 1),
  quality("viewer.qualityHalf", "Preview quality: 1/2", 0.5),
  quality("viewer.qualityQuarter", "Preview quality: 1/4", 0.25),
  {
    id: "help.tour",
    label: "Show the tour",
    group: "Help",
    icon: "tour",
    enabled: (ctx) => !!ctx.openTour,
    run: (ctx) => ctx.openTour?.(),
  },
  {
    id: "help.diagnostics",
    label: "Diagnostics",
    group: "Help",
    icon: "info",
    enabled: (ctx) => !!ctx.openDiagnostics && diagnostics.available,
    run: (ctx) => ctx.openDiagnostics?.(),
  },
  {
    id: "help.reportProblem",
    label: "Report a problem",
    group: "Help",
    icon: "report-problem",
    enabled: (ctx) => !!ctx.openReportProblem,
    run: (ctx) => ctx.openReportProblem?.(),
  },
  {
    // A new version is waiting (update/updates.ts): save, then restart into it. Refused, with
    // the reason, while another tab has a project open.
    id: "app.update",
    label: "Restart to update",
    group: "Project",
    icon: "update",
    enabled: () => updates.ready,
    run: (ctx) =>
      void updates.restart().then((result) => {
        if (result === "blocked") ctx.notify?.(t("app.update.blocked"), "info");
      }),
  },
  {
    id: "help.browserFeatures",
    label: "Browser features",
    group: "Help",
    icon: "info",
    enabled: (ctx) => !!ctx.openBrowserFeatures,
    run: (ctx) => ctx.openBrowserFeatures?.(),
  },
];

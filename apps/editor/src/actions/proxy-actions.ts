// Actions for proxies (S9.1, decision 0048): play proxies in the preview, make and remove them for
// one item or for all footage that needs them. The project's proxies live in the editor's session
// (`projectProxies`); export never reads them.

import { t } from "../i18n";
import { projectProxies } from "../proxies/proxies";
import type { Action, ActionContext } from "./registry";

const mediaArg = (args?: Record<string, unknown>): string | null =>
  typeof args?.media === "string" ? args.media : null;

const canMake = (ctx: ActionContext): boolean => projectProxies !== null && !ctx.readOnly;

function makeAll(ctx: ActionContext): void {
  if (!projectProxies) return;
  const count = projectProxies.make();
  if (count > 0) ctx.inform?.(t("bin.proxy.started", { count }));
  else ctx.notify?.(t("bin.proxy.none"), "info");
}

export const PROXY_ACTIONS: Action[] = [
  {
    id: "proxies.toggle",
    label: "Play proxies",
    group: "Viewer",
    icon: "proxy",
    enabled: () => projectProxies !== null,
    pressed: () => projectProxies?.on ?? false,
    run: () => projectProxies?.setOn(!projectProxies.on),
  },
  {
    id: "proxies.makeAll",
    label: "Make proxies",
    group: "Media",
    icon: "proxy",
    enabled: (ctx) => canMake(ctx) && (projectProxies?.missing().length ?? 0) > 0,
    reason: (ctx) =>
      ctx.readOnly ? null : projectProxies?.missing().length ? null : t("bin.proxy.none"),
    run: makeAll,
  },
  {
    id: "proxies.removeAll",
    label: "Remove all proxies",
    group: "Media",
    icon: "delete",
    enabled: (ctx) => canMake(ctx) && (projectProxies?.made().length ?? 0) > 0,
    run: async (ctx) => {
      const count = (await projectProxies?.remove()) ?? 0;
      ctx.inform?.(t("bin.proxy.removed", { count }));
    },
  },
  {
    id: "proxies.make",
    needsArgs: true,
    label: "Make proxy",
    group: "Media",
    icon: "proxy",
    enabled: canMake,
    run: (ctx, args) => {
      const media = mediaArg(args);
      if (!media || !projectProxies) return;
      const count = projectProxies.make([media]);
      if (count > 0) ctx.inform?.(t("bin.proxy.started", { count }));
    },
  },
  {
    id: "proxies.remove",
    needsArgs: true,
    label: "Remove proxy",
    group: "Media",
    icon: "delete",
    enabled: canMake,
    run: async (ctx, args) => {
      const media = mediaArg(args);
      if (!media || !projectProxies) return;
      const count = await projectProxies.remove([media]);
      ctx.inform?.(t("bin.proxy.removed", { count }));
    },
  },
  {
    // The suggestion's main button: proxies on, and made for every item that needs one.
    id: "proxies.accept",
    needsArgs: true,
    label: "Make proxies",
    group: "Media",
    icon: "proxy",
    enabled: canMake,
    run: (ctx) => {
      projectProxies?.setOn(true);
      makeAll(ctx);
    },
  },
  {
    id: "proxies.dismiss",
    needsArgs: true,
    label: "Not now",
    group: "Media",
    enabled: () => projectProxies !== null,
    run: () => projectProxies?.dismiss(),
  },
];

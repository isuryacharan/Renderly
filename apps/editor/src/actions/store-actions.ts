// The pack store's actions (S3.8): open the store and the attributions panel, install, update and
// uninstall packs, sideload one from a folder or a zip, read the index again, copy credits. The
// per-pack actions run with the pack's id from their button (`needsArgs`). None has a default key.
//
// They use only `ctx.notify` and `ctx.storeUi`, so the store screen outside the editor (the
// `#/store` route) runs the same actions with a context of its own (`runStoreAction`).

import type { DirectoryHandleLike } from "@renderly/packs";
import { t } from "../i18n";
import { packStore } from "../store/store";
import type { SideloadResult } from "../store/pack-store";
import type { Action, ActionContext } from "./registry";

const idArg = (args?: Record<string, unknown>) =>
  typeof args?.["id"] === "string" ? args["id"] : null;
const nameOf = (id: string) =>
  packStore.pack(id)?.latest.name ?? packStore.installedVersions(id)[0]?.name ?? id;

interface DirectoryPicker {
  showDirectoryPicker?(options: object): Promise<DirectoryHandleLike>;
}

/** Asks for a zip file (a hidden file input, so it works in every browser). */
function pickZip(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".zip,application/zip";
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.click();
  });
}

function sideloaded(ctx: Pick<ActionContext, "notify">, result: SideloadResult): void {
  if (result.ok) say(ctx, null, t("store.sideloaded", { name: result.name }));
  else say(ctx, t("store.sideloadFailed", { problems: result.problems.slice(0, 3).join("; ") }));
}

/** Tells the person why something failed, or what happened when it worked. */
function say(ctx: Pick<ActionContext, "notify">, problem: string | null, done = ""): void {
  if (problem) ctx.notify?.(problem);
  else if (done) ctx.notify?.(done, "info");
}

export const STORE_ACTIONS: Action[] = [
  {
    id: "store.open",
    label: "Pack store",
    group: "Project",
    icon: "store",
    enabled: (ctx) => Boolean(ctx.storeUi),
    run: (ctx) => ctx.storeUi?.open(),
  },
  {
    id: "store.attributions",
    label: "Attributions",
    group: "Project",
    icon: "credits",
    enabled: (ctx) => Boolean(ctx.storeUi),
    run: (ctx) => ctx.storeUi?.openAttributions(),
  },
  {
    id: "store.install",
    needsArgs: true,
    label: "Install",
    group: "Project",
    icon: "download",
    run: async (ctx, args) => {
      const id = idArg(args);
      if (!id) return;
      const version = typeof args?.["version"] === "string" ? args["version"] : undefined;
      const problem = await packStore.install(id, version);
      say(ctx, problem, t("store.installed", { name: nameOf(id) }));
    },
  },
  {
    id: "store.update",
    needsArgs: true,
    label: "Update",
    group: "Project",
    icon: "refresh",
    run: async (ctx, args) => {
      const id = idArg(args);
      if (!id) return;
      const problem = await packStore.update(id);
      say(ctx, problem, t("store.updated", { name: nameOf(id) }));
    },
  },
  {
    id: "store.uninstall",
    needsArgs: true,
    label: "Uninstall",
    group: "Project",
    icon: "delete",
    run: async (ctx, args) => {
      const id = idArg(args);
      if (!id) return;
      const name = nameOf(id);
      const problem = await packStore.uninstall(id);
      say(ctx, problem, t("store.uninstalled", { name }));
    },
  },
  {
    id: "store.sideloadFolder",
    label: "Install a pack from a folder",
    group: "Project",
    icon: "folder-open",
    enabled: () => typeof window !== "undefined" && "showDirectoryPicker" in window,
    run: async (ctx) => {
      const picker = window as unknown as DirectoryPicker;
      let folder: DirectoryHandleLike | undefined;
      try {
        folder = await picker.showDirectoryPicker?.({ mode: "read", id: "renderly-packs" });
      } catch {
        return; // cancelled
      }
      if (folder) sideloaded(ctx, await packStore.sideloadFolder(folder));
    },
  },
  {
    id: "store.sideloadZip",
    label: "Install a pack from a file",
    group: "Project",
    icon: "pack",
    run: async (ctx) => {
      const file = await pickZip();
      if (!file) return;
      // A pack archive is small (the format's limits keep it to a few megabytes), not media.
      sideloaded(ctx, await packStore.sideloadArchive(new Uint8Array(await file.arrayBuffer())));
    },
  },
  {
    id: "store.refresh",
    label: "Check the store again",
    group: "Project",
    icon: "refresh",
    enabled: () => packStore.configured,
    run: () => packStore.refresh(),
  },
  {
    id: "store.copyCredits",
    needsArgs: true,
    label: "Copy as text",
    group: "Project",
    icon: "copy",
    run: async (ctx, args) => {
      const text = typeof args?.["text"] === "string" ? args["text"] : "";
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        say(ctx, null, t("store.credits.copied"));
      } catch {
        ctx.notify?.(t("store.credits.copyFailed"));
      }
    },
  },
];

/** Runs a store action outside the editor (the store screen), with only a way to tell the person. */
export function runStoreAction(
  id: string,
  args: Record<string, unknown> | undefined,
  context: Pick<ActionContext, "notify" | "storeUi">,
): void {
  const action = STORE_ACTIONS.find((a) => a.id === id);
  if (!action) return;
  void action.run(context as ActionContext, args);
}

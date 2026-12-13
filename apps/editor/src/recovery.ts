// "Save a copy and reload" (S2.11): when the interface fails, the project open in this tab is
// written as a new project next to it, as it is in memory (edits not yet saved included), before
// the page reloads. The copy has its own id, so it never competes with the original's writer.
// Copied media, LUTs, caches and packs are copied with it; linked media keep their place in the
// project and are relinked in the copy the way a duplicate's are.

import { createId, type Project } from "@renderly/core";
import { copyDir, createProject, subdir, type Dir } from "@renderly/storage";
import { t } from "./i18n";

interface OpenProject {
  root: Dir;
  folder: string;
  project: () => Project;
}

let open: OpenProject | null = null;
/** Set by the error screen before the failed tree unmounts, so the editor's cleanup keeps it. */
let crashed = false;

export function markCrashed(): void {
  crashed = true;
}

/** The editor says which project it has open; the returned function forgets it. */
export function registerOpenProject(entry: OpenProject): () => void {
  open = entry;
  return () => {
    if (open === entry && !crashed) open = null;
  };
}

export const hasOpenProject = () => open !== null;

/** Writes the copy; resolves with its name. */
export async function saveRecoveryCopy(): Promise<string> {
  if (!open) throw new Error(t("app.error.noProject"));
  const { root, folder } = open;
  const project = open.project();
  const name = t("app.error.copyName", { name: project.name });
  const copy = await createProject(root, { ...project, id: createId(), name, revision: 0 });
  const source = await subdir(root, folder, false);
  const target = await subdir(root, copy, false);
  for (const part of ["media", "luts", "images", "cache", "packs"])
    await copyDir(
      await subdir(source, part),
      await subdir(target, part),
      part === "cache" ? ["prerender"] : [],
    );
  return name;
}

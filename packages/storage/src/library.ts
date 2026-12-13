// What the home screen does to projects: rename, duplicate, delete to a recycle bin, restore,
// delete for good, and restore from a backup. A rename and a backup restore go through a session,
// like every edit, so a project open in another tab is never changed behind that tab's back.

import { createId, parseProject, serialiseProject, type Project } from "@renderly/core";
import { keepBackup, readBackup } from "./backups";
import {
  copyDir,
  freeName,
  list,
  moveDir,
  readText,
  remove,
  subdir,
  writeText,
  type Dir,
} from "./fs";
import {
  createProject,
  listProjects,
  META_FILE,
  metaText,
  PROJECT_FILE,
  readCover,
  readMeta,
  type ProjectEntry,
} from "./projects";
import { ProjectSession } from "./session";

/** Deleted projects wait here until restored or deleted for good. */
export const RECYCLE = ".recycle";

export type RenameResult = "renamed" | "open-elsewhere";

export async function renameProject(
  root: Dir,
  folder: string,
  name: string,
): Promise<RenameResult> {
  const session = await ProjectSession.open(await subdir(root, folder, false), {
    autosave: { debounce: 0 },
  });
  try {
    if (session.role !== "writer") return "open-elsewhere";
    const result = session.store.dispatch({ type: "project.rename", payload: { name } });
    if (!result.ok) throw new Error(result.error.message);
    return "renamed";
  } finally {
    await session.close();
  }
}

async function readProject(dir: Dir): Promise<Project> {
  const result = parseProject((await readText(dir, PROJECT_FILE)) ?? "");
  if (!result.ok) throw new Error(`${dir.name} does not hold a valid project`);
  return result.project;
}

/**
 * Copies a project under a new id and name, with its copied media, cache (and so its cover, but
 * not its rendered ranges) and packs. Backups stay with the original. Returns the new folder.
 */
export async function duplicateProject(root: Dir, folder: string, name: string): Promise<string> {
  const source = await subdir(root, folder, false);
  const project = await readProject(source);
  const copy = await createProject(root, { ...project, id: createId(), name, revision: 0 });
  const target = await subdir(root, copy, false);
  for (const part of ["media", "cache", "packs"]) {
    // Rendered ranges can be gigabytes and are made again where they are needed.
    const skip = part === "cache" ? ["prerender"] : [];
    await copyDir(await subdir(source, part), await subdir(target, part), skip);
  }
  const from = await readMeta(source);
  const to = await readMeta(target);
  if (from?.cover && to && (await readCover(target, from)))
    await writeText(target, META_FILE, metaText({ ...to, cover: from.cover }));
  return copy;
}

/** Moves a project to the recycle bin. */
export async function recycleProject(root: Dir, folder: string): Promise<void> {
  const bin = await subdir(root, RECYCLE);
  await moveDir(root, folder, bin, await freeName(bin, folder));
}

export async function listRecycled(root: Dir): Promise<ProjectEntry[]> {
  return listProjects(await subdir(root, RECYCLE));
}

/** Moves a project back out of the recycle bin. Returns its folder. */
export async function restoreProject(root: Dir, folder: string): Promise<string> {
  const bin = await subdir(root, RECYCLE);
  const name = await freeName(root, folder);
  await moveDir(bin, folder, root, name);
  return name;
}

/** Deletes a recycled project and everything in its folder. Cannot be undone. */
export async function purgeProject(root: Dir, folder: string): Promise<void> {
  await remove(await subdir(root, RECYCLE), folder);
}

export type BackupRestoreResult =
  | { result: "restored"; kept: string }
  /** Another tab is editing the project: restoring there would change it behind its back. */
  | { result: "open-elsewhere" };

/**
 * Restores backup `name` (from `listBackups`) as the project's current version. It goes through
 * a session, like a rename, so it is refused while another tab writes the project; the version it
 * replaces is first kept as a backup of its own (`kept`), so the restore can be undone.
 */
export async function restoreFromBackup(
  root: Dir,
  folder: string,
  name: string,
  now = Date.now(),
): Promise<BackupRestoreResult> {
  const dir = await subdir(root, folder, false);
  const session = await ProjectSession.open(dir, { autosave: { debounce: 0 } });
  try {
    if (session.role !== "writer") return { result: "open-elsewhere" };
    // Read and check the backup before anything is written.
    const chosen = parseProject(await readBackup(dir, name));
    if (!chosen.ok) throw new Error(`The backup ${name} does not hold a valid project`);
    const kept = await keepBackup(
      dir,
      serialiseProject(session.store.project),
      session.store.revision,
      now,
    );
    await session.restore(name);
    return { result: "restored", kept };
  } finally {
    await session.close();
  }
}

/** Every file name in a project folder, recursively (for tests and the "on disk" view). */
export async function listFiles(dir: Dir, prefix = ""): Promise<string[]> {
  const names: string[] = [];
  for (const entry of await list(dir)) {
    const path = `${prefix}${entry.name}`;
    if (entry.kind === "directory")
      names.push(...(await listFiles(await subdir(dir, entry.name, false), `${path}/`)));
    else names.push(path);
  }
  return names;
}

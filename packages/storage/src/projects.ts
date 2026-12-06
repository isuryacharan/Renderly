// A project is a folder:
//
//   holiday-edit-d27a5e/
//     project.json        the edit
//     project.meta.json   name, cover, duration, modified: all the home screen reads
//     backups/            rolling copies of project.json
//     media/              copied media (linked media stays where it is)
//     cache/              thumbnails, waveforms, proxies, the cover: safe to delete
//     packs/              pack items the project uses, so it opens offline

import {
  parseProject,
  sequenceDuration,
  serialiseProject,
  type MigrateResult,
  type Project,
} from "@renderly/core";
import { fileStamp, list, readText, remove, subdir, writeText, type Dir } from "./fs";

export const PROJECT_FILE = "project.json";
export const META_FILE = "project.meta.json";
export const FOLDERS = ["backups", "media", "cache", "packs"] as const;

export interface ProjectMeta {
  format: "renderly-meta";
  version: 2;
  id: string;
  name: string;
  /**
   * The home screen's picture of the project, a path in the project folder (`COVER_FILE`), or
   * null when there is none (no picture yet, or nothing on the timeline).
   */
  cover: string | null;
  /** Length of the first sequence, in flicks. */
  duration: number;
  /** When the project was last saved (ms since 1970). */
  modified: number;
  revision: number;
}

/** Where a project's cover is kept: a small JPEG in the cache, so it is safe to delete. */
export const COVER_FILE = "cache/cover.jpg";

export function metaOf(
  project: Project,
  modified: number,
  cover: string | null = null,
): ProjectMeta {
  const main = project.sequences[0];
  return {
    format: "renderly-meta",
    version: 2,
    id: project.id,
    name: project.name,
    cover,
    duration: main ? sequenceDuration(main) : 0,
    modified,
    revision: project.revision,
  };
}

export const metaText = (meta: ProjectMeta): string => `${JSON.stringify(meta, null, 2)}\n`;

/**
 * A meta file's contents as the current version, or null when it is not a meta file. Version 1
 * had no cover; version 2 adds `cover` (null when there is none). A newer version is read for the
 * fields this version knows, so its project still shows on the home screen.
 */
export function upgradeMeta(value: unknown): ProjectMeta | null {
  if (typeof value !== "object" || value === null) return null;
  const meta = value as Record<string, unknown>;
  if (meta.format !== "renderly-meta" || typeof meta.id !== "string") return null;
  if (meta.version === 1) return { ...meta, version: 2, cover: null } as unknown as ProjectMeta;
  const cover = typeof meta.cover === "string" && isCoverPath(meta.cover) ? meta.cover : null;
  return { ...meta, cover } as unknown as ProjectMeta;
}

/** A cover path stays inside the project folder: plain names, no `..`, no absolute paths. */
function isCoverPath(path: string): boolean {
  const parts = path.split("/");
  return (
    parts.length <= 4 &&
    parts.every((part) => /^[\w.-]+$/.test(part) && part !== "." && part !== "..")
  );
}

/** `Holiday edit!` with id `d27a5e…` → `holiday-edit-d27a5e`. */
export function folderName(name: string, id: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${slug || "project"}-${id.slice(0, 6)}`;
}

export interface ProjectEntry {
  folder: string;
  meta: ProjectMeta;
}

/** Creates the project's folder with its layout and first save. Returns the folder name. */
export async function createProject(
  root: Dir,
  project: Project,
  now = Date.now(),
): Promise<string> {
  const folder = folderName(project.name, project.id);
  const dir = await subdir(root, folder);
  if ((await readText(dir, PROJECT_FILE)) !== null)
    throw new Error(`${folder} already holds a project`);
  for (const name of FOLDERS) await subdir(dir, name);
  await writeText(dir, PROJECT_FILE, serialiseProject(project));
  await writeText(dir, META_FILE, metaText(metaOf(project, now)));
  return folder;
}

export function parseMeta(text: string | null): ProjectMeta | null {
  if (text === null) return null;
  try {
    return upgradeMeta(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The project in `dir`'s meta, or null when it has none that can be read. */
export async function readMeta(dir: Dir): Promise<ProjectMeta | null> {
  return parseMeta(await readText(dir, META_FILE));
}

/** Walks `path` (a/b/c.jpg) from `dir`: the folder holding the file, and the file's name. */
async function locate(dir: Dir, path: string, create: boolean): Promise<[Dir, string]> {
  const parts = path.split("/");
  const name = parts.pop() ?? path;
  let at = dir;
  for (const part of parts) at = await subdir(at, part, create);
  return [at, name];
}

/**
 * Keeps `picture` as the project's cover (null: no cover) and names it in the meta file. The
 * picture is written first, so the meta never names a cover that is not there. Leaves a folder
 * without a readable meta file alone.
 */
export async function writeCover(dir: Dir, picture: Blob | null): Promise<void> {
  const meta = await readMeta(dir);
  if (!meta) return;
  if (picture) {
    const [folder, name] = await locate(dir, COVER_FILE, true);
    await writeText(folder, name, picture);
  }
  // Read again: a save may have rewritten the meta while the picture was written.
  const latest = (await readMeta(dir)) ?? meta;
  const cover = picture ? COVER_FILE : null;
  if (latest.cover !== cover) await writeText(dir, META_FILE, metaText({ ...latest, cover }));
  if (!picture) {
    const [folder, name] = await locate(dir, COVER_FILE, true);
    await remove(folder, name).catch(() => undefined);
  }
}

/** The cover the meta names, as a file, or null when there is none or it cannot be read. */
export async function readCover(dir: Dir, meta: ProjectMeta): Promise<File | null> {
  if (!meta.cover) return null;
  try {
    const [folder, name] = await locate(dir, meta.cover, false);
    return await (await folder.getFileHandle(name)).getFile();
  } catch {
    return null;
  }
}

/** Every project in a location, newest first. Folders without a readable meta file are skipped. */
export async function listProjects(root: Dir): Promise<ProjectEntry[]> {
  const found: ProjectEntry[] = [];
  for (const entry of await list(root)) {
    if (entry.kind !== "directory" || entry.name.startsWith(".")) continue;
    const meta = parseMeta(await readText(await subdir(root, entry.name, false), META_FILE));
    if (meta) found.push({ folder: entry.name, meta });
  }
  return found.sort((a, b) => b.meta.modified - a.meta.modified);
}

export interface Loaded {
  dir: Dir;
  /** The project file's text exactly as read, and its modification stamp. */
  text: string;
  stamp: number;
  result: MigrateResult;
}

export async function loadProject(root: Dir, folder: string): Promise<Loaded> {
  const dir = await subdir(root, folder, false);
  return loadFrom(dir);
}

export async function loadFrom(dir: Dir): Promise<Loaded> {
  const text = await readText(dir, PROJECT_FILE);
  if (text === null) throw new Error(`No ${PROJECT_FILE} in ${dir.name}`);
  return {
    dir,
    text,
    stamp: (await fileStamp(dir, PROJECT_FILE)) ?? 0,
    result: parseProject(text),
  };
}

export async function deleteProject(root: Dir, folder: string): Promise<void> {
  await remove(root, folder);
}

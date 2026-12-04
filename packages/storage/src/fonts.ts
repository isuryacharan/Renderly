// Font shelves on directory handles (S4.2): the project's fonts/ folder and this browser's font
// cache, both `FontFileShelf`s for the font library (@renderly/fonts), which checks every copy
// against the hash the project recorded.
//
// Layout:
// - project: fonts/<face id>.<subset>.<ttf|otf>, named by the project's `fonts` entries. Part of
//   the project (not a cache): copying the folder keeps them.
// - cache: <OPFS>/font-cache/files/<sha-256 hex>.<ext>, shared by every project in this browser
//   and never changed in place, plus requests/<name>.json, what a fetch of a catalogue style
//   gave (subsets, ranges, hashes), so adding a style another project has fetched needs no network.

import type { ProjectFontFile } from "@renderly/core";
import type { FontFileShelf } from "@renderly/fonts";
import { readText, remove, subdir, writeText, type Dir } from "./fs";

const isNotFound = (error: unknown) =>
  error instanceof DOMException &&
  (error.name === "NotFoundError" || error.name === "TypeMismatchError");

async function readBytes(dir: Dir, name: string): Promise<Uint8Array | null> {
  try {
    const file = await (await dir.getFileHandle(name)).getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/** Writes a whole file atomically (`createWritable` swaps it in on close). */
async function writeBytes(dir: Dir, name: string, bytes: Uint8Array): Promise<void> {
  const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
  try {
    await writable.write(bytes as Uint8Array<ArrayBuffer>);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
}

async function folder(dir: Dir, name: string, create: boolean): Promise<Dir | null> {
  try {
    return await subdir(dir, name, create);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

const fileName = (path: string) => path.replace(/^fonts\//, "");

/** Writes a font file into the project's fonts/ folder; returns the path the project records. */
export async function saveFontFile(project: Dir, name: string, bytes: Uint8Array): Promise<string> {
  await writeBytes(await subdir(project, "fonts"), name, bytes);
  return `fonts/${name}`;
}

/** The bytes of a project font file (fonts/<name>), or null when it is missing. */
export async function readFontFile(project: Dir, path: string): Promise<Uint8Array | null> {
  const fonts = await folder(project, "fonts", false);
  return fonts ? readBytes(fonts, fileName(path)) : null;
}

/** Deletes a project font file (used by tests and clean-up; undo needs the files, so not by commands). */
export async function removeFontFile(project: Dir, path: string): Promise<void> {
  const fonts = await folder(project, "fonts", false);
  if (fonts) await remove(fonts, fileName(path));
}

/**
 * The project's fonts/ folder as a shelf. It keeps copies found elsewhere only while `writable`
 * says so (a read-only tab must not write into the project).
 */
export function projectFontShelf(
  project: Dir,
  writable: () => boolean = () => true,
): FontFileShelf {
  return {
    name: "project",
    read: (file) => readFontFile(project, file.file),
    write: async (file, bytes) => {
      if (writable()) await saveFontFile(project, fileName(file.file), bytes);
    },
  };
}

/** What fetching a catalogue style gave: its files by subset, kept by the font cache. */
export interface CachedRequest {
  files: { subset: string; unicodeRange: string | null; hash: string; ext: "ttf" | "otf" }[];
}

export interface FontCache extends FontFileShelf {
  /** The bytes of a file by its hash ("sha256-<hex>") and extension. */
  bytes(hash: string, ext: string): Promise<Uint8Array | null>;
  keep(hash: string, ext: string, bytes: Uint8Array): Promise<void>;
  request(name: string): Promise<CachedRequest | null>;
  keepRequest(name: string, request: CachedRequest): Promise<void>;
}

const hex = (hash: string) => hash.replace(/^sha256-/, "");
const extOf = (file: ProjectFontFile) => (file.file.endsWith(".otf") ? "otf" : "ttf");

/** A font cache under `root` (the app's is `browserFontCache`). */
export function fontCacheShelf(root: Dir): FontCache {
  const files = (create: boolean) => folder(root, "files", create);
  const requests = (create: boolean) => folder(root, "requests", create);
  const cache: FontCache = {
    name: "cache",
    async bytes(hash, ext) {
      if (!/^sha256-[0-9a-f]{64}$/.test(hash)) return null;
      const dir = await files(false);
      return dir ? readBytes(dir, `${hex(hash)}.${ext}`) : null;
    },
    async keep(hash, ext, bytes) {
      if (!/^sha256-[0-9a-f]{64}$/.test(hash)) return;
      const dir = await files(true);
      if (dir) await writeBytes(dir, `${hex(hash)}.${ext}`, bytes);
    },
    read: (file) => cache.bytes(file.hash, extOf(file)),
    write: (file, bytes) => cache.keep(file.hash, extOf(file), bytes),
    async request(name) {
      if (!/^[a-z0-9-]+$/.test(name)) return null;
      const dir = await requests(false);
      const text = dir ? await readText(dir, `${name}.json`) : null;
      try {
        return text ? (JSON.parse(text) as CachedRequest) : null;
      } catch {
        return null;
      }
    },
    async keepRequest(name, request) {
      if (!/^[a-z0-9-]+$/.test(name)) return;
      const dir = await requests(true);
      if (dir) await writeText(dir, `${name}.json`, JSON.stringify(request));
    },
  };
  return cache;
}

/** This browser's font cache: `font-cache/` in the origin's private file system (OPFS). */
export async function browserFontCache(): Promise<FontCache> {
  return fontCacheShelf(await subdir(await navigator.storage.getDirectory(), "font-cache"));
}

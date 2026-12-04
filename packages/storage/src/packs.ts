// Pack shelves on directory handles (S3.5): the project's own `packs/` folder and this browser's
// pack cache, both `PackShelf`s for `resolvePack` (@renderly/packs). Copies are checked against
// their content hash when read (by the resolver) and before they are kept (`savePack`); a copy
// left half-written by a crash fails that check and is written again from the next shelf.
//
// Layout:
// - project: packs/<id>@<version>/<the pack's files>. A project pins one copy of each version,
//   so the folder reads like the project's `packs` list and travels with the project.
// - cache: <OPFS>/pack-cache/<id>/<version>/<hash as a name>/<the pack's files>, shared by every
//   project in this browser; several versions, and copies of one version with different contents,
//   sit side by side and are never changed in place.

import {
  hashToName,
  isSkipped,
  nameToHash,
  pinFitsFolder,
  type PackFiles,
  type PackPin,
  type PackShelf,
} from "@renderly/packs";
import { remove, subdir, type Dir } from "./fs";

const isNotFound = (error: unknown) =>
  error instanceof DOMException &&
  (error.name === "NotFoundError" || error.name === "TypeMismatchError");

/** The folder at `path` under `root`, or null when any part is missing (with `create`, made). */
async function folderAt(root: Dir, path: readonly string[], create: boolean): Promise<Dir | null> {
  let dir = root;
  try {
    for (const part of path) dir = await subdir(dir, part, create);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  return dir;
}

/** Every file under a folder, by path from it (dot-files skipped, as the pack loader does). */
async function readAll(dir: Dir): Promise<Record<string, Uint8Array>> {
  const out: Record<string, Uint8Array> = {};
  const walk = async (folder: Dir, prefix: string): Promise<void> => {
    for await (const entry of folder.values()) {
      if (isSkipped(entry.name)) continue;
      if (entry.kind === "directory") await walk(entry as Dir, `${prefix}${entry.name}/`);
      else {
        const file = await (entry as FileSystemFileHandle).getFile();
        out[prefix + entry.name] = new Uint8Array(await file.arrayBuffer());
      }
    }
  };
  await walk(dir, "");
  return out;
}

/** Writes a pack's files into an empty folder (subfolders as their paths say). */
async function writeAll(dir: Dir, files: PackFiles): Promise<void> {
  for (const [path, data] of Object.entries(files)) {
    const parts = path.split("/");
    const name = parts.pop() ?? "";
    let folder = dir;
    for (const part of parts) folder = await subdir(folder, part);
    const writable = await (await folder.getFileHandle(name, { create: true })).createWritable();
    try {
      await writable.write(data as Uint8Array<ArrayBuffer>);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
  }
}

interface Layout {
  /** The folder names from the shelf's root to a pin's copy. */
  path(pin: PackPin): string[];
  /** Every pin under the root. */
  list(root: Dir): Promise<PackPin[]>;
}

async function names(dir: Dir, kind: "file" | "directory"): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of dir.values()) if (entry.kind === kind) out.push(entry.name);
  return out.sort();
}

const PROJECT_LAYOUT: Layout = {
  path: (pin) => [`${pin.id}@${pin.version}`],
  // The project's copies carry no hash in their names: its `packs` list says which it pins.
  list: async () => [],
};

const CACHE_LAYOUT: Layout = {
  path: (pin) => [pin.id, pin.version, hashToName(pin.hash)],
  list: async (root) => {
    const pins: PackPin[] = [];
    for (const id of await names(root, "directory")) {
      const byId = await subdir(root, id, false);
      for (const version of await names(byId, "directory"))
        for (const hash of await names(await subdir(byId, version, false), "directory")) {
          const pin = { id, version, hash: nameToHash(hash) };
          if (pinFitsFolder(pin)) pins.push(pin);
        }
    }
    return pins;
  },
};

/**
 * A shelf over a folder. `root` is resolved lazily (`create` false: a missing folder reads as
 * empty), so a project without packs never gets an empty `packs/` folder.
 */
function folderShelf(
  name: string,
  root: (create: boolean) => Promise<Dir | null>,
  layout: Layout,
): PackShelf {
  return {
    name,
    async read(pin) {
      if (!pinFitsFolder(pin)) return null;
      const base = await root(false);
      const dir = base && (await folderAt(base, layout.path(pin), false));
      if (!dir) return null;
      const files = await readAll(dir);
      return Object.keys(files).length > 0 ? files : null;
    },
    async write(pin, files) {
      if (!pinFitsFolder(pin)) throw new Error(`${pin.id}@${pin.version} cannot be kept`);
      const base = await root(true);
      if (!base) throw new Error(`No folder for the ${name}`);
      const path = layout.path(pin);
      const parent = await folderAt(base, path.slice(0, -1), true);
      const last = path.at(-1) ?? "";
      if (!parent) throw new Error(`No folder for ${path.join("/")}`);
      // A copy is replaced whole: an earlier, half-written one must not leave files behind.
      await remove(parent, last);
      await writeAll(await subdir(parent, last), files);
    },
    async remove(pin) {
      if (!pinFitsFolder(pin)) return;
      const base = await root(false);
      const path = layout.path(pin);
      const parent = base && (await folderAt(base, path.slice(0, -1), false));
      if (parent) await remove(parent, path.at(-1) ?? "");
    },
    async list() {
      const base = await root(false);
      return base ? layout.list(base) : [];
    },
  };
}

/** The project's own packs: `packs/` in its folder, copied there when the project first uses one. */
export function projectPackShelf(project: Dir): PackShelf {
  return folderShelf("project", (create) => folderAt(project, ["packs"], create), PROJECT_LAYOUT);
}

/** A pack cache under `root` (the app's is `browserPackCache`). */
export function packCacheShelf(root: Dir): PackShelf {
  return folderShelf("cache", async () => root, CACHE_LAYOUT);
}

/** This browser's pack cache: `pack-cache/` in the origin's private file system (OPFS). */
export async function browserPackCache(): Promise<PackShelf> {
  return packCacheShelf(await subdir(await navigator.storage.getDirectory(), "pack-cache"));
}

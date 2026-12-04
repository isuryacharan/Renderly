// A pack in a folder on disk, read through Node's file system: the CLI's counterpart of the app's
// `directorySource` (File System Access handles). It lists the same files (dot-files and dot-folders
// skipped by the same rule) and reads by byte range, so the validator sees exactly what it sees
// in the app.

import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { isSkipped, type PackSource } from "@renderly/packs";

/** Every file under `folder` (skipping what the app skips), by path with "/" separators. */
export async function listFolder(folder: string): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (isSkipped(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, `${prefix}${entry.name}/`);
      else if (entry.isFile()) sizes.set(prefix + entry.name, (await stat(full)).size);
    }
  };
  await walk(folder, "");
  return sizes;
}

export async function folderSource(folder: string): Promise<PackSource> {
  const sizes = await listFolder(folder);
  const readRange = async (path: string, start: number, end: number): Promise<Uint8Array> => {
    const size = sizes.get(path);
    if (size === undefined) throw new Error(`no file ${path}`);
    const from = Math.max(0, Math.min(start, size));
    const length = Math.max(0, Math.min(end, size) - from);
    const out = new Uint8Array(length);
    if (length === 0) return out;
    const file = await open(join(folder, ...path.split("/")), "r");
    try {
      let done = 0;
      while (done < length) {
        const { bytesRead } = await file.read(out, done, length - done, from + done);
        if (bytesRead === 0) break;
        done += bytesRead;
      }
      return done === length ? out : out.subarray(0, done);
    } finally {
      await file.close();
    }
  };
  return {
    files: async () => sizes,
    read: (path) => readRange(path, 0, sizes.get(path) ?? 0),
    readRange,
  };
}

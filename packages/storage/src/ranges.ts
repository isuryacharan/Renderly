// Prerendered ranges on disk (S9.3, decision 0055): `cache/prerender/<key>.mp4` in the project's
// folder, one file a range, named by the hash of everything its pictures depend on. A store of its
// own beside the analysis cache, with its own limit: ranges are large and quick to make again.
//
// Safe to delete at any time. A file only appears whole (`createWritable` swaps it in on close) and
// ends with a box holding its own length, so one cut short by anything else is told apart. Only the
// project's writer tab writes; every tab reads.

import { evictionPlan, type IndexEntry } from "./analysis";
import { readText, remove, subdir, writeText, type Dir } from "./fs";

export const DEFAULT_RANGE_LIMIT = 2 * 1024 * 1024 * 1024;
const FILE = /^([0-9a-f]{32})\.mp4$/;
const TAIL = 16;
const INDEX = "index.json";

/** The last box of a range file: an ignored `free` box holding the whole file's length. */
export function rangeTail(bytesBefore: number): Uint8Array {
  const out = new Uint8Array(TAIL);
  const view = new DataView(out.buffer);
  view.setUint32(0, TAIL);
  out.set([0x66, 0x72, 0x65, 0x65], 4); // "free"
  view.setBigUint64(8, BigInt(bytesBefore + TAIL));
  return out;
}

/** Whether a file is as long as its own last box says. */
export async function wholeRange(file: Blob): Promise<boolean> {
  if (file.size <= TAIL) return false;
  const tail = new Uint8Array(await file.slice(file.size - TAIL).arrayBuffer());
  return rangeTail(file.size - TAIL).every((byte, i) => tail[i] === byte);
}

export interface RangeStoreOptions {
  /** Whether this tab may write (it is the project's writer). */
  writable?: () => boolean;
  limitBytes?: number;
  /** The browser's own space left, in bytes; null when it does not say. */
  free?: () => Promise<number | null>;
  now?: () => number;
}

const isMissing = (error: unknown) =>
  error instanceof DOMException &&
  (error.name === "NotFoundError" || error.name === "TypeMismatchError");

export class RangeStore {
  private entries: Map<string, IndexEntry> | null = null;
  private loading: Promise<Map<string, IndexEntry>> | null = null;
  private readonly writable: () => boolean;
  private readonly now: () => number;
  private dirty = false;
  /** Ranges evicted since the project was opened. */
  evicted = 0;

  constructor(
    private readonly project: Dir,
    private readonly options: RangeStoreOptions = {},
  ) {
    this.writable = options.writable ?? (() => true);
    this.now = options.now ?? Date.now;
  }

  /** Reads what is there. Call before `has`. */
  async open(): Promise<void> {
    await this.load();
  }

  /** Whether a range is kept, as far as the folder's listing says (`file` checks it). */
  has(key: string): boolean {
    return this.entries?.has(key) ?? false;
  }

  /** A kept range, or null; one that is not whole is deleted. */
  async file(key: string): Promise<File | null> {
    const entries = await this.load();
    const entry = entries.get(key);
    if (!entry) return null;
    const dir = await this.dir(false);
    const file = dir && (await this.read(dir, `${key}.mp4`));
    if (!file || !(await wholeRange(file))) {
      await this.drop(key);
      return null;
    }
    entry.used = this.now();
    this.dirty = true;
    return file;
  }

  /** Where to write a range; close it and call `keep`, or `drop` when it was given up. */
  async create(key: string): Promise<FileSystemFileHandle | null> {
    if (!this.writable()) return null;
    await this.load();
    const dir = (await this.dir(true)) as Dir;
    return dir.getFileHandle(`${key}.mp4`, { create: true });
  }

  /**
   * Counts a range just written and evicts others for it, least recently used first, never one of
   * `needed`. False when it is not there, not whole, or there is no room for it.
   */
  async keep(key: string, needed: ReadonlySet<string> = new Set()): Promise<boolean> {
    const entries = await this.load();
    const dir = await this.dir(false);
    const file = dir && (await this.read(dir, `${key}.mp4`));
    if (!file || !(await wholeRange(file))) {
      await this.drop(key);
      return false;
    }
    entries.set(key, { bytes: file.size, used: this.now() });
    this.dirty = true;
    const limit = await this.limit();
    // `evictionPlan` reads what is pinned from a path's second part.
    const paths = new Map([...entries].map(([k, e]) => [`r/${k}`, e]));
    const plan = evictionPlan(paths, limit, limit * 0.9, needed, `r/${key}`);
    for (const path of plan) {
      const name = path.slice(2);
      // Dropping one that is on the timeline to keep another gains nothing: stop here instead.
      if (needed.has(name)) continue;
      await this.drop(name);
      this.evicted++;
    }
    if ((await this.usage()).bytes > limit) {
      await this.drop(key);
      return false;
    }
    return true;
  }

  async drop(key: string): Promise<void> {
    if (this.entries?.delete(key)) this.dirty = true;
    if (!this.writable()) return;
    const dir = await this.dir(false);
    if (dir) await remove(dir, `${key}.mp4`);
  }

  async clear(): Promise<void> {
    for (const key of [...(await this.load()).keys()]) await this.drop(key);
  }

  async usage(): Promise<{ ranges: number; bytes: number }> {
    const entries = await this.load();
    let bytes = 0;
    for (const entry of entries.values()) bytes += entry.bytes;
    return { ranges: entries.size, bytes };
  }

  /** The most kept: the limit, or a tenth of the space left beside what is here. */
  async limit(): Promise<number> {
    const limit = this.options.limitBytes ?? DEFAULT_RANGE_LIMIT;
    const free = (await this.options.free?.()) ?? null;
    return free === null ? limit : Math.min(limit, (await this.usage()).bytes + free / 10);
  }

  /** Writes when each range was last used. */
  async flush(): Promise<void> {
    if (!this.dirty || !this.entries || !this.writable()) return;
    this.dirty = false;
    const dir = await this.dir(false);
    if (!dir) return;
    const used = Object.fromEntries([...this.entries].map(([key, e]) => [key, e.used]));
    await writeText(dir, INDEX, JSON.stringify({ version: 1, used }));
  }

  private load(): Promise<Map<string, IndexEntry>> {
    this.loading ??= (async () => {
      const entries = new Map<string, IndexEntry>();
      this.entries = entries;
      const dir = await this.dir(false);
      if (!dir) return entries;
      const used = parseUsed(await readText(dir, INDEX));
      for await (const handle of dir.values()) {
        const key = FILE.exec(handle.name)?.[1];
        if (handle.kind !== "file") continue;
        if (!key) {
          // A swap file left by a write the tab did not finish.
          if (handle.name !== INDEX && this.writable()) await remove(dir, handle.name);
          continue;
        }
        const file = await this.read(dir, handle.name);
        // A write that never began leaves an empty file.
        if (file && file.size > TAIL)
          entries.set(key, { bytes: file.size, used: used[key] ?? file.lastModified });
        else if (this.writable()) await remove(dir, handle.name);
      }
      return entries;
    })();
    return this.loading;
  }

  private async read(dir: Dir, name: string): Promise<File | null> {
    try {
      return await (await dir.getFileHandle(name)).getFile();
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  private async dir(create: boolean): Promise<Dir | null> {
    try {
      return await subdir(await subdir(this.project, "cache", create), "prerender", create);
    } catch (error) {
      if (!create && isMissing(error)) return null;
      throw error;
    }
  }
}

function parseUsed(text: string | null): Record<string, number> {
  try {
    const value = JSON.parse(text ?? "null") as { version?: unknown; used?: unknown } | null;
    if (value?.version !== 1 || typeof value.used !== "object" || !value.used) return {};
    return Object.fromEntries(
      Object.entries(value.used).filter(
        (e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]),
      ),
    );
  } catch {
    return {};
  }
}

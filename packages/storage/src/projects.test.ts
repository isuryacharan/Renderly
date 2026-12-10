import { newProject, ProjectStore } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { Autosave } from "./autosave";
import { backUp, keepBackup, listBackups, readBackup } from "./backups";
import { readText, subdir, type Dir } from "./fs";
import {
  COVER_FILE,
  createProject,
  META_FILE,
  metaOf,
  parseMeta,
  readCover,
  readMeta,
  upgradeMeta,
  writeCover,
} from "./projects";

/** Just enough of a FileSystemDirectoryHandle, in memory, for project folders. */
class MemoryDir {
  readonly kind = "directory";
  readonly entries = new Map<string, MemoryDir | MemoryFile>();
  constructor(readonly name: string) {}
  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const entry = this.entries.get(name);
    if (entry instanceof MemoryDir) return entry;
    if (entry) throw new DOMException("a file", "TypeMismatchError");
    if (!options?.create) throw new DOMException(name, "NotFoundError");
    const dir = new MemoryDir(name);
    this.entries.set(name, dir);
    return dir;
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    const entry = this.entries.get(name);
    if (entry instanceof MemoryFile) return entry;
    if (entry) throw new DOMException("a folder", "TypeMismatchError");
    if (!options?.create) throw new DOMException(name, "NotFoundError");
    const file = new MemoryFile(name);
    this.entries.set(name, file);
    return file;
  }
  async removeEntry(name: string) {
    if (!this.entries.delete(name)) throw new DOMException(name, "NotFoundError");
  }
  async *values() {
    yield* this.entries.values();
  }
}
class MemoryFile {
  readonly kind = "file";
  data = new Uint8Array();
  constructor(readonly name: string) {}
  async getFile() {
    return Object.assign(new Blob([this.data]), { lastModified: 1 });
  }
  async createWritable() {
    let next = new Uint8Array();
    return {
      write: async (data: Blob | string) =>
        void (next =
          typeof data === "string"
            ? new TextEncoder().encode(data)
            : new Uint8Array(await data.arrayBuffer())),
      close: async () => void (this.data = next),
      abort: async () => undefined,
    };
  }
}

const root = () => new MemoryDir("root") as unknown as Dir;
const picture = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], {
  type: "image/jpeg",
});

async function project(): Promise<Dir> {
  const r = root();
  const folder = await createProject(r, newProject("Holiday"), 1000);
  return subdir(r, folder, false);
}

describe("project meta", () => {
  it("a new meta is version 2 with no cover", () => {
    const meta = metaOf(newProject("A"), 5);
    expect(meta.version).toBe(2);
    expect(meta.cover).toBeNull();
    expect(metaOf(newProject("A"), 5, COVER_FILE).cover).toBe(COVER_FILE);
  });

  it("upgrades version 1 by adding an empty cover and changing nothing else", () => {
    const v1 = {
      format: "renderly-meta",
      version: 1,
      id: "0123456789ABCDEF",
      name: "Old",
      duration: 705_600_000,
      modified: 42,
      revision: 7,
    };
    const before = structuredClone(v1);
    expect(upgradeMeta(v1)).toEqual({ ...v1, version: 2, cover: null });
    expect(v1).toEqual(before);
    expect(parseMeta(JSON.stringify(v1))?.cover).toBeNull();
  });

  it("keeps a cover inside the project folder and drops any other", () => {
    const v2 = { format: "renderly-meta", version: 2, id: "x", name: "N", cover: COVER_FILE };
    expect(upgradeMeta(v2)?.cover).toBe(COVER_FILE);
    for (const cover of ["../other/cover.jpg", "/cover.jpg", "cache/../../x.jpg", "a\\b.jpg", 3])
      expect(upgradeMeta({ ...v2, cover })?.cover).toBeNull();
    expect(upgradeMeta({ ...v2, cover: undefined })?.cover).toBeNull();
  });

  it("refuses what is not a meta file, and reads a newer version's known fields", () => {
    expect(upgradeMeta(null)).toBeNull();
    expect(upgradeMeta({ format: "other", id: "x" })).toBeNull();
    expect(upgradeMeta({ format: "renderly-meta" })).toBeNull();
    expect(parseMeta("{not json")).toBeNull();
    expect(upgradeMeta({ format: "renderly-meta", version: 3, id: "x", name: "N" })?.cover).toBe(
      null,
    );
  });
});

describe("covers", () => {
  it("writes the picture, then names it in the meta", async () => {
    const dir = await project();
    expect((await readMeta(dir))?.cover).toBeNull();
    await writeCover(dir, picture);
    const meta = await readMeta(dir);
    expect(meta?.cover).toBe(COVER_FILE);
    expect(meta?.name).toBe("Holiday");
    const file = await readCover(dir, meta!);
    expect(new Uint8Array(await file!.arrayBuffer())).toEqual(
      new Uint8Array(await picture.arrayBuffer()),
    );
  });

  it("no picture removes the cover and its name", async () => {
    const dir = await project();
    await writeCover(dir, picture);
    await writeCover(dir, null);
    const meta = await readMeta(dir);
    expect(meta?.cover).toBeNull();
    expect(await readCover(dir, { ...meta!, cover: COVER_FILE })).toBeNull();
  });

  it("a missing cover file reads as none", async () => {
    const dir = await project();
    const meta = await readMeta(dir);
    expect(await readCover(dir, { ...meta!, cover: COVER_FILE })).toBeNull();
  });

  it("leaves a folder without a meta file alone", async () => {
    const dir = root();
    await writeCover(dir, picture);
    expect(await readText(dir, META_FILE)).toBeNull();
    expect((dir as unknown as MemoryDir).entries.size).toBe(0);
  });

  it("saving keeps the cover named", async () => {
    const dir = await project();
    await writeCover(dir, picture);
    const loaded = (await readText(dir, "project.json"))!;
    const { parseProject } = await import("@renderly/core");
    const parsed = parseProject(loaded);
    if (!parsed.ok) throw new Error("bad fixture");
    const store = new ProjectStore(parsed.project);
    const autosave = new Autosave(dir, store, { text: loaded, stamp: 1 }, { backups: null });
    const result = store.dispatch({ type: "project.rename", payload: { name: "Renamed" } });
    expect(result.ok).toBe(true);
    await autosave.flush();
    const meta = await readMeta(dir);
    expect(meta?.name).toBe("Renamed");
    expect(meta?.cover).toBe(COVER_FILE);
  });
});

describe("keeping a backup before a restore", () => {
  it("writes one whatever the interval, deletes none, and lists it newest first", async () => {
    const dir = await project();
    const policy = { interval: 5 * 60_000, recent: 2, days: 0 };
    const t0 = Date.UTC(2026, 11, 10, 9);
    expect(await backUp(dir, "v1", 1, t0, policy)).not.toBeNull();
    // Inside the interval: a save makes none, but a kept backup is written.
    expect(await backUp(dir, "v2", 2, t0 + 1000, policy)).toBeNull();
    await backUp(dir, "v3", 3, t0 + 10 * 60_000, policy);
    const kept = await keepBackup(dir, "before restore", 3, t0 + 10 * 60_000 + 1000);
    // Retention would keep 2: keeping a backup deletes nothing, so the restored one is still there.
    const all = await listBackups(dir);
    expect(all.map((b) => b.revision)).toEqual([3, 3, 1]);
    expect(all[0]?.name).toBe(kept);
    expect(await readBackup(dir, kept)).toBe("before restore");
    expect(await readBackup(dir, all[2]!.name)).toBe("v1");
    await expect(readBackup(dir, "nothing-r1.json")).rejects.toThrow();
  });
});

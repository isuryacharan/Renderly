import {
  hashOf,
  packBytes,
  resolvePack,
  savePack,
  verifiedPins,
  type PackPin,
} from "@renderly/packs";
import { describe, expect, it } from "vitest";
import type { Dir } from "./fs";
import { packCacheShelf, projectPackShelf } from "./packs";

/** Just enough of a FileSystemDirectoryHandle, in memory, for the pack shelves. */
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
    return new Blob([this.data]);
  }
  async createWritable() {
    let next = new Uint8Array();
    return {
      write: async (data: Uint8Array) => void (next = new Uint8Array(data)),
      close: async () => void (this.data = next),
      abort: async () => undefined,
    };
  }
}

const v1 = packBytes({ "pack.json": "{}", "fx/effect.json": "{}", "fx/a.frag": "one" });
const v2 = packBytes({ "pack.json": "{}", "fx/effect.json": "{}", "fx/a.frag": "two" });
const pin = async (version: string, files = v1): Promise<PackPin> => ({
  id: "test.pack",
  version,
  hash: await hashOf(files),
});
const dir = () => new MemoryDir("root");
const asDir = (d: MemoryDir) => d as unknown as Dir;

describe("pack shelves on folders", () => {
  it("keeps versions side by side in the cache and lists them", async () => {
    const root = dir();
    const cache = packCacheShelf(asDir(root));
    const a = await pin("1.0.0");
    const b = await pin("1.1.0", v2);
    await savePack(cache, a, v1);
    await savePack(cache, b, v2);
    expect(await verifiedPins(cache)).toEqual([a, b]);
    const found = await resolvePack(b, [cache]);
    expect(found.ok && new TextDecoder().decode(found.files["fx/a.frag"])).toBe("two");
  });

  it("refuses to keep files that do not match the pin, and a tampered copy on read", async () => {
    const root = dir();
    const cache = packCacheShelf(asDir(root));
    const a = await pin("1.0.0");
    await expect(savePack(cache, a, v2)).rejects.toThrow(/do not match/);
    expect(await verifiedPins(cache)).toEqual([]);
    await savePack(cache, a, v1);
    // Someone edits the shader in the cache: the copy no longer matches and is refused.
    const shelf = (
      await (
        await (await root.getDirectoryHandle("test.pack")).getDirectoryHandle("1.0.0")
      )
        .values()
        .next()
    ).value as MemoryDir;
    const fx = (await shelf.getDirectoryHandle("fx")) as MemoryDir;
    (await fx.getFileHandle("a.frag")).data = new TextEncoder().encode("evil");
    expect((await resolvePack(a, [cache])).ok).toBe(false);
    expect(await verifiedPins(cache)).toEqual([]);
  });

  it("puts a project's copy in packs/<id>@<version>, replacing a stale one whole", async () => {
    const project = dir();
    const shelf = projectPackShelf(asDir(project));
    // No packs yet: nothing is read and no empty folder appears.
    expect(await shelf.read(await pin("1.0.0"))).toBeNull();
    expect(project.entries.has("packs")).toBe(false);
    const a = await pin("1.0.0");
    // A stale copy with an extra file (a half-written earlier copy, say).
    await shelf.write?.(a, { ...v2, "extra.txt": new Uint8Array([1]) });
    await savePack(shelf, a, v1);
    const packs = (await project.getDirectoryHandle("packs")) as MemoryDir;
    expect([...packs.entries.keys()]).toEqual(["test.pack@1.0.0"]);
    const found = await resolvePack(a, [shelf]);
    expect(found.ok && Object.keys(found.files).sort()).toEqual([
      "fx/a.frag",
      "fx/effect.json",
      "pack.json",
    ]);
  });

  it("never reads or writes outside its folder for an odd pin", async () => {
    const project = dir();
    const shelf = projectPackShelf(asDir(project));
    const odd = { ...(await pin("1.0.0")), id: ".." };
    expect(await shelf.read(odd)).toBeNull();
    await expect(shelf.write?.(odd, v1)).rejects.toThrow(/cannot be kept/);
  });
});

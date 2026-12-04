import type { ProjectFont } from "@renderly/core";
import { fontHash, FontLibrary } from "@renderly/fonts";
import { describe, expect, it } from "vitest";
import { fontCacheShelf, projectFontShelf, readFontFile, saveFontFile } from "./fonts";
import type { Dir } from "./fs";

/** Just enough of a FileSystemDirectoryHandle, in memory, for the font shelves. */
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
      write: async (data: Uint8Array | string) =>
        void (next =
          typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data)),
      close: async () => void (this.data = next),
      abort: async () => undefined,
    };
  }
}

const dir = () => new MemoryDir("root") as unknown as Dir;
const bytes = new Uint8Array([0, 1, 0, 0, 9, 8, 7, 6]);

async function face(): Promise<ProjectFont> {
  return {
    id: "fa",
    family: "Lato",
    source: "google",
    weight: 400,
    italic: false,
    files: [{ subset: "latin", file: "fonts/fa.latin.ttf", hash: await fontHash(bytes) }],
  };
}

describe("font shelves on folders", () => {
  it("save and read a project font file under fonts/", async () => {
    const project = dir();
    expect(await saveFontFile(project, "fa.latin.ttf", bytes)).toBe("fonts/fa.latin.ttf");
    expect(await readFontFile(project, "fonts/fa.latin.ttf")).toEqual(bytes);
    expect(await readFontFile(project, "fonts/other.ttf")).toBeNull();
    expect(await readFontFile(dir(), "fonts/fa.latin.ttf")).toBeNull();
  });

  it("the cache keeps files by hash and requests by name, and refuses odd names", async () => {
    const cache = fontCacheShelf(dir());
    const hash = await fontHash(bytes);
    await cache.keep(hash, "ttf", bytes);
    expect(await cache.bytes(hash, "ttf")).toEqual(bytes);
    expect(await cache.bytes("sha256-../../x", "ttf")).toBeNull();
    const request = { files: [{ subset: "latin", unicodeRange: null, hash, ext: "ttf" as const }] };
    await cache.keepRequest("lato-400", request);
    expect(await cache.request("lato-400")).toEqual(request);
    expect(await cache.request("../lato")).toBeNull();
  });

  it("a file only the cache has is written back into the project, unless read-only", async () => {
    const f = await face();
    const cacheRoot = dir();
    const cache = fontCacheShelf(cacheRoot);
    await cache.keep(f.files[0]!.hash, "ttf", bytes);
    for (const writable of [true, false]) {
      const project = dir();
      const library = new FontLibrary({
        faces: () => [f],
        shelves: () => [projectFontShelf(project, () => writable), cache],
        catalogue: () => null,
      });
      const loaded = await library.file(f, f.files[0]!);
      expect(loaded?.from).toBe("cache");
      expect(loaded?.bytes).toEqual(bytes);
      expect(await readFontFile(project, "fonts/fa.latin.ttf")).toEqual(writable ? bytes : null);
    }
  });
});

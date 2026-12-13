import { describe, expect, it } from "vitest";
import type { Dir } from "./fs";
import { RangeStore, rangeTail, wholeRange } from "./ranges";

/** Just enough of a directory handle, in memory, for the store. */
class MemoryDir {
  readonly kind = "directory";
  readonly entries = new Map<string, MemoryDir | MemoryFile>();
  constructor(readonly name: string) {}
  private async get<T>(name: string, create: boolean | undefined, make: () => T & MemoryFile) {
    const entry = this.entries.get(name);
    if (entry) return entry as T;
    if (!create) throw new DOMException(name, "NotFoundError");
    const made = make();
    this.entries.set(name, made);
    return made as T;
  }
  getDirectoryHandle(name: string, options?: { create?: boolean }) {
    return this.get<MemoryDir>(name, options?.create, () => new MemoryDir(name) as never);
  }
  getFileHandle(name: string, options?: { create?: boolean }) {
    return this.get<MemoryFile>(name, options?.create, () => new MemoryFile(name) as never);
  }
  async removeEntry(name: string) {
    if (!this.entries.delete(name)) throw new DOMException(name, "NotFoundError");
  }
  async *values() {
    yield* [...this.entries.values()];
  }
}
class MemoryFile {
  readonly kind = "file";
  data: Uint8Array<ArrayBuffer> = new Uint8Array();
  constructor(readonly name: string) {}
  async getFile() {
    return new File([this.data], this.name, { lastModified: 1 });
  }
  async createWritable() {
    let next = this.data;
    return {
      write: async (text: string) => void (next = new TextEncoder().encode(text)),
      close: async () => void (this.data = next),
      abort: async () => undefined,
    };
  }
}

const key = (n: number) => n.toString(16).padStart(32, "0");
/** A whole range file of `bytes` bytes. */
const whole = (bytes: number) => {
  const data = new Uint8Array(bytes);
  data.set(rangeTail(bytes - 16), bytes - 16);
  return data;
};

function setup(options: ConstructorParameters<typeof RangeStore>[1] = {}) {
  const project = new MemoryDir("project");
  let clock = 1000;
  const open = (more = {}) =>
    new RangeStore(project as unknown as Dir, { now: () => ++clock, ...options, ...more });
  const folder = async () =>
    (await project.getDirectoryHandle("cache", { create: true })).getDirectoryHandle("prerender", {
      create: true,
    });
  const write = async (store: RangeStore, n: number, data: Uint8Array<ArrayBuffer>) => {
    const handle = (await store.create(key(n))) as unknown as MemoryFile;
    handle.data = data;
  };
  return { open, folder, write };
}

describe("range files", () => {
  it("know their own length, so one cut short anywhere is told", async () => {
    const data = whole(200);
    expect(await wholeRange(new Blob([data]))).toBe(true);
    for (let end = 0; end < 200; end++)
      expect(await wholeRange(new Blob([data.slice(0, end)]))).toBe(false);
  });

  it("are found again by key, also after reopening", async () => {
    const { open, write } = setup();
    const store = open();
    await store.open();
    expect(store.has(key(1))).toBe(false);
    expect(await store.file(key(1))).toBeNull();
    await write(store, 1, whole(100));
    expect(store.has(key(1))).toBe(false); // not until it is said to be whole
    expect(await store.keep(key(1))).toBe(true);
    const again = open();
    await again.open();
    expect(again.has(key(1))).toBe(true);
    expect((await again.file(key(1)))?.size).toBe(100);
  });

  it("that are cut short or empty are deleted, not given", async () => {
    const { open, write, folder } = setup();
    const store = open();
    await write(store, 1, whole(100).slice(0, 60));
    expect(await store.keep(key(1))).toBe(false);
    await write(store, 2, whole(100));
    await store.keep(key(2));
    const file = (await folder()).entries.get(`${key(2)}.mp4`) as MemoryFile;
    file.data = file.data.slice(0, 80);
    await write(store, 3, new Uint8Array()); // a write a killed tab never finished
    (await folder()).entries.set(`${key(4)}.mp4.crswap`, new MemoryFile(`${key(4)}.mp4.crswap`));
    const again = open();
    await again.open();
    expect(again.has(key(3))).toBe(false);
    expect(await again.file(key(2))).toBeNull();
    expect(again.has(key(2))).toBe(false);
    expect([...(await folder()).entries.keys()]).toEqual([]);
  });

  it("stay within the limit, least recently used out first, never one in use", async () => {
    const { open, write } = setup({ limitBytes: 1000 });
    const store = open();
    for (const n of [1, 2, 3]) {
      await write(store, n, whole(300));
      expect(await store.keep(key(n))).toBe(true);
    }
    await store.file(key(1)); // used again: 2 is now the oldest
    await write(store, 4, whole(300));
    expect(await store.keep(key(4), new Set([key(4)]))).toBe(true);
    expect((await store.usage()).bytes).toBeLessThanOrEqual(1000);
    expect([1, 2, 3, 4].map((n) => store.has(key(n)))).toEqual([true, false, true, true]);
    // Everything else is on the timeline: the new one does not fit.
    const needed = new Set([1, 3, 4, 5].map(key));
    await write(store, 5, whole(300));
    expect(await store.keep(key(5), needed)).toBe(false);
    expect([1, 3, 4, 5].map((n) => store.has(key(n)))).toEqual([true, true, true, false]);
    // When each was used is kept.
    await store.flush();
    const again = open();
    await write(again, 6, whole(300));
    await again.keep(key(6));
    expect([1, 3, 4, 6].map((n) => again.has(key(n)))).toEqual([true, false, true, true]);
  });

  it("take no more than a tenth of the space the browser has left", async () => {
    const { open, write } = setup({ limitBytes: 1000, free: async () => 2000 });
    const store = open();
    expect(await store.limit()).toBe(200);
    await write(store, 1, whole(300));
    // The space it takes is already out of what is free, so it counts beside it.
    expect(await store.keep(key(1))).toBe(true);
    expect(await store.limit()).toBe(500);
  });

  it("are written by the project's writer only", async () => {
    const { open, write, folder } = setup();
    const writer = open();
    await write(writer, 1, whole(100).slice(0, 50));
    const reader = open({ writable: () => false });
    await reader.open();
    expect(await reader.create(key(2))).toBeNull();
    expect(await reader.file(key(1))).toBeNull();
    expect((await folder()).entries.has(`${key(1)}.mp4`)).toBe(true);
  });
});

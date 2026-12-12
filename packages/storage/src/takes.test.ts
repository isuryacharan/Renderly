import { describe, expect, it } from "vitest";
import type { Dir } from "./fs";
import {
  discardTake,
  finishTake,
  PART_SECONDS,
  TakeWriter,
  toPcm24,
  unfinishedTakes,
  wavHeader,
  type TakeInfo,
} from "./takes";

/** Just enough of a FileSystemDirectoryHandle, in memory, that a file holds only closed writes. */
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
    yield* [...this.entries.values()];
  }
}
class MemoryFile {
  readonly kind = "file";
  data = new Blob([]);
  constructor(readonly name: string) {}
  async getFile() {
    return new File([this.data], this.name, { lastModified: 1 });
  }
  async createWritable() {
    const parts: BlobPart[] = [];
    return {
      write: async (data: BlobPart) => void parts.push(data),
      close: async () => void (this.data = new Blob(parts)),
      abort: async () => undefined,
    };
  }
}

const RATE = 1000;
const info = (over: Partial<TakeInfo> = {}): TakeInfo => ({
  version: 1,
  id: "take1",
  name: "Voice-over 1",
  rate: RATE,
  sequence: "s",
  at: 0,
  offset: null,
  ...over,
});
const ramp = (n: number, from = 0) =>
  Float32Array.from({ length: n }, (_, i) => Math.sin((from + i) * 0.1) * 0.5);

async function samplesOf(file: Blob): Promise<{ frames: number; rate: number; samples: number[] }> {
  const view = new DataView(await file.arrayBuffer());
  const bytes = view.getUint32(40, true);
  const samples: number[] = [];
  for (let at = 44; at < 44 + bytes; at += 3) {
    const low = view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getInt8(at + 2) << 16);
    samples.push(low / 8_388_608);
  }
  return { frames: bytes / 3, rate: view.getUint32(24, true), samples };
}

describe("takes", () => {
  it("write 24-bit samples, clamped, and a header the file's size agrees with", () => {
    expect([...toPcm24(Float32Array.of(0, 1, -1, 2, -2))]).toEqual([
      0, 0, 0, 0xff, 0xff, 0x7f, 0, 0, 0x80, 0xff, 0xff, 0x7f, 0, 0, 0x80,
    ]);
    const header = new DataView(wavHeader(5, 48_000).buffer);
    expect(header.getUint32(40, true)).toBe(15);
    expect(header.getUint32(4, true)).toBe(36 + 16); // an odd length is padded
    expect(header.getUint32(28, true)).toBe(144_000);
  });

  it("join their parts into one file with every sample, and are then forgotten", async () => {
    const project = new MemoryDir("p") as unknown as Dir;
    const writer = await TakeWriter.create(project, info());
    const all = ramp(RATE * PART_SECONDS * 2 + 701);
    for (let i = 0; i < all.length; i += 333) await writer.append(all.subarray(i, i + 333));
    await writer.setOffset(250);
    await writer.flush();
    const take = await finishTake(project, "take1");
    expect(take).toMatchObject({
      path: "media/Voice-over 1.wav",
      frames: all.length,
      info: { offset: 250 },
    });
    const read = await samplesOf(take?.file as File);
    expect(read).toMatchObject({ frames: all.length, rate: RATE });
    expect(read.samples.every((v, i) => Math.abs(v - (all[i] as number)) < 2e-7)).toBe(true);
    expect((take?.file.size as number) % 2).toBe(0);
    // Asked again (a crash before it was on the timeline): the same file, not a second one.
    expect((await finishTake(project, "take1"))?.path).toBe("media/Voice-over 1.wav");
    expect(await unfinishedTakes(project)).toEqual(["take1"]);
    await discardTake(project, "take1");
    expect(await unfinishedTakes(project)).toEqual([]);
  });

  it("keep all but the last unfinished part when the tab dies", async () => {
    const project = new MemoryDir("p") as unknown as Dir;
    const writer = await TakeWriter.create(project, info({ at: 42 }));
    await writer.append(ramp(RATE * PART_SECONDS * 3 + 999));
    // No flush: what was not in a closed part is gone.
    const take = await finishTake(project, "take1");
    expect(take?.frames).toBe(RATE * PART_SECONDS * 3);
    expect(take?.info.at).toBe(42);
  });

  it("with nothing recorded, or no record of where they belong, give nothing", async () => {
    const project = new MemoryDir("p") as unknown as Dir;
    expect(await unfinishedTakes(project)).toEqual([]);
    await TakeWriter.create(project, info());
    expect(await finishTake(project, "take1")).toBeNull();
    const media = await project.getDirectoryHandle("media");
    await (await media.getDirectoryHandle(".takes")).getDirectoryHandle("odd", { create: true });
    expect(await finishTake(project, "odd")).toBeNull();
  });

  it("never write over a file that is there", async () => {
    const project = new MemoryDir("p") as unknown as Dir;
    for (const id of ["a", "b"]) {
      const writer = await TakeWriter.create(project, info({ id }));
      await writer.append(ramp(10));
      await writer.flush();
    }
    expect((await finishTake(project, "a"))?.path).toBe("media/Voice-over 1.wav");
    expect((await finishTake(project, "b"))?.path).toBe("media/Voice-over 1 (2).wav");
  });
});

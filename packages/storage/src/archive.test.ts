import { createId, newProject, type JobProgress, type Project } from "@renderly/core";
import { describe, expect, it } from "vitest";
import {
  ARCHIVE_MANIFEST,
  archivePath,
  importArchive,
  planArchive,
  writeArchive,
  type ArchivePlan,
} from "./archive";
import { crc32, PIECE, ZipWriter, type ZipSink } from "./big-zip";
import { subdir, writeText, type Dir } from "./fs";
import { listFiles } from "./library";
import { fileHead } from "./media";
import { createProject, listProjects, loadProject } from "./projects";

/** Just enough of a FileSystemDirectoryHandle, in memory; a file holds only closed writes. */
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
    const file = new MemoryFile(name, this);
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
type Chunk = string | Blob | Uint8Array | { position: number; data: Uint8Array };
class MemoryFile {
  readonly kind = "file";
  data = new Uint8Array();
  constructor(
    readonly name: string,
    private readonly parent?: MemoryDir,
  ) {}
  async getFile() {
    return new File([this.data], this.name, { lastModified: 1 });
  }
  async remove() {
    this.parent?.entries.delete(this.name);
  }
  async createWritable() {
    let bytes = new Uint8Array(1024);
    let size = 0;
    const put = (data: Uint8Array, at: number) => {
      if (at + data.length > bytes.length) {
        const more = new Uint8Array(Math.max(bytes.length * 2, at + data.length));
        more.set(bytes.subarray(0, size));
        bytes = more;
      }
      bytes.set(data, at);
      size = Math.max(size, at + data.length);
    };
    return {
      write: async (chunk: Chunk) => {
        if (typeof chunk === "string") put(new TextEncoder().encode(chunk), size);
        else if (chunk instanceof Blob) put(new Uint8Array(await chunk.arrayBuffer()), size);
        else if (chunk instanceof Uint8Array) put(chunk, size);
        else put(chunk.data, chunk.position);
      },
      close: async () => void (this.data = bytes.slice(0, size)),
      abort: async () => undefined,
    };
  }
}

const root = () => new MemoryDir("root") as unknown as Dir;
const bytes = (length: number, seed = 1) =>
  Uint8Array.from({ length }, (_, i) => (i * 31 + seed * 7 + (i >> 8)) & 0xff);
const text = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

/** A project whose media (one a little over a piece long), font, LUT and pack are in its folder. */
async function made(): Promise<{ dir: Dir; project: Project; clip: Uint8Array }> {
  const at = root();
  const clip = bytes(PIECE + 1234);
  const small = bytes(500, 2);
  const media = async (id: string, name: string, path: string, data: Uint8Array) => ({
    id,
    name,
    link: "copy" as const,
    path,
    fingerprint: {
      size: data.length,
      modified: 5,
      head: await fileHead(new Blob([data as Uint8Array<ArrayBuffer>])),
    },
    duration: 705_600_000,
    video: {
      width: 16,
      height: 16,
      fps: [30, 1] as [number, number],
      codec: "vp9",
      rotation: 0 as const,
    },
  });
  const project: Project = {
    ...newProject("Trip: day 1"),
    luts: [{ id: createId(), name: "Warm", size: 2, file: "luts/warm.cube" }],
    packs: [{ id: "test.pack", version: "1.0.0", hash: "sha256-abc=" }],
    fonts: [],
  };
  project.media = [
    await media(createId(), "clip.mp4", "media/clip.mp4", clip),
    await media(createId(), "CLIP.mp4", "media/con.mp4", small),
    await media(createId(), "gone.mp4", "media/gone.mp4", small),
  ];
  const folder = await createProject(at, project);
  const dir = await subdir(at, folder, false);
  const put = async (path: string, data: Uint8Array) => {
    const parts = path.split("/");
    const name = parts.pop() ?? "";
    let to = dir;
    for (const part of parts) to = await subdir(to, part);
    await writeText(to, name, new Blob([data as Uint8Array<ArrayBuffer>]));
  };
  await put("media/clip.mp4", clip);
  await put("media/con.mp4", small);
  await put("media/not-used.mp4", small);
  await put("luts/warm.cube", bytes(40, 3));
  await put("packs/test.pack@1.0.0/pack.json", bytes(60, 4));
  await put("packs/test.pack@1.0.0/fx/a.frag", bytes(70, 5));
  await put("cache/cover.jpg", bytes(80, 6));
  await put("backups/old.json", small);
  return { dir, project, clip };
}

async function pack(plan: ArchivePlan, limit?: number): Promise<File> {
  const target = new MemoryFile("out.zip");
  const task = writeArchive(plan, target as unknown as FileSystemFileHandle, () => {}, limit);
  expect(await task.done).toMatchObject({ ok: true });
  return target.getFile();
}
const unpack = (to: Dir, file: Blob, options = {}) =>
  importArchive(to, file, () => {}, options).done;

describe("crc32", () => {
  it("is zip's, whole or in pieces", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    const data = bytes(10_001);
    for (const at of [0, 1, 7, 8, 5000, 10_001])
      expect(crc32(data.subarray(at), crc32(data.subarray(0, at)))).toBe(crc32(data));
  });
});

describe("a project as one file", () => {
  it.each([
    ["as a classic zip", undefined],
    ["as ZIP64", 0],
    ["with only the later files past the limit", 100],
  ])("moves to another place with everything it uses, %s", async (_how, limit) => {
    const { dir, project, clip } = await made();
    const plan = await planArchive(dir, project);
    expect(plan.missing).toEqual([{ kind: "media", name: "gone.mp4" }]);
    const file = await pack(plan, limit);
    const to = root();
    const done = await unpack(to, file);
    expect(done).toMatchObject({ ok: true, value: { name: "Trip: day 1", missing: plan.missing } });
    const [entry] = await listProjects(to);
    expect(entry?.meta).toMatchObject({ id: project.id, cover: "cache/cover.jpg" });
    const loaded = await loadProject(to, entry?.folder ?? "");
    const files = (await listFiles(loaded.dir)).sort();
    // Not the backups, nor a file the project does not use; a name no system refuses.
    expect(files).toEqual([
      "cache/cover.jpg",
      "luts/warm.cube",
      "media/_con.mp4",
      "media/clip.mp4",
      "packs/test.pack@1.0.0/fx/a.frag",
      "packs/test.pack@1.0.0/pack.json",
      "project.json",
      "project.meta.json",
    ]);
    const now = loaded.result.ok ? loaded.result.project : null;
    expect(now?.media.map((m) => [m.link, m.path])).toEqual([
      ["copy", "media/clip.mp4"],
      ["copy", "media/_con.mp4"],
      ["handle", "gone.mp4"],
    ]);
    expect({ ...now, media: [] }).toEqual({ ...project, media: [] });
    const media = await subdir(loaded.dir, "media", false);
    const copied = await (await (await media.getFileHandle("clip.mp4")).getFile()).arrayBuffer();
    expect(new Uint8Array(copied)).toEqual(clip);
  });

  it("keeps a project that is there already, and adds this one under a new id", async () => {
    const { dir, project } = await made();
    const file = await pack(await planArchive(dir, project));
    const to = root();
    await unpack(to, file);
    const again = await unpack(to, file, { copyName: (name: string) => `${name} copy` });
    expect(again).toMatchObject({ ok: true, value: { name: "Trip: day 1 copy" } });
    const ids = (await listProjects(to)).map((p) => p.meta.id);
    expect(new Set(ids).size).toBe(2);
  });

  it("reports its progress, and a cancel leaves nothing behind", async () => {
    const { dir, project } = await made();
    const plan = await planArchive(dir, project);
    const place = new MemoryDir("place");
    const target = await place.getFileHandle("out.zip", { create: true });
    const cancelling = writeArchive(plan, target as unknown as FileSystemFileHandle, () =>
      cancelling.cancel(),
    );
    expect(await cancelling.done).toEqual({ ok: false, reason: "cancelled" });
    expect(place.entries.size).toBe(0);

    const file = await pack(plan);
    const seen: JobProgress[] = [];
    const to = root();
    expect((await importArchive(to, file, (p) => seen.push(p)).done).ok).toBe(true);
    const last = seen.at(-1);
    expect(last?.done).toBeGreaterThan(PIECE);
    expect(last?.total).toBeGreaterThanOrEqual(last?.done ?? Infinity);
    expect(seen.map((p) => p.done)).toEqual([...seen.map((p) => p.done)].sort((a, b) => a - b));

    const empty = new MemoryDir("root");
    const importing = importArchive(empty as unknown as Dir, file, () => importing.cancel());
    expect(await importing.done).toEqual({ ok: false, reason: "cancelled" });
    expect(empty.entries.size).toBe(0);
  });

  it("says when there is not enough space, before writing anything", async () => {
    const { dir, project } = await made();
    const file = await pack(await planArchive(dir, project));
    const to = new MemoryDir("root");
    const result = await unpack(to as unknown as Dir, file, { free: async () => 1000 });
    expect(result).toMatchObject({
      ok: false,
      message: expect.stringContaining("free here") as string,
    });
    expect(to.entries.size).toBe(0);
  });
});

describe("a file that is not right", () => {
  const importing = async (file: Blob) => {
    const to = new MemoryDir("root");
    const result = await unpack(to as unknown as Dir, file);
    expect(to.entries.size).toBe(0);
    return result.ok ? "ok" : result.reason === "failed" ? result.message : result.reason;
  };
  const whole = async () => {
    const { dir, project } = await made();
    return new Uint8Array(await (await pack(await planArchive(dir, project))).arrayBuffer());
  };
  /** A zip of exactly these files, with a list that says so. */
  const zipOf = async (files: [string, Uint8Array][], manifest?: unknown) => {
    const target = new MemoryFile("x.zip");
    const writable = await target.createWritable();
    const zip = new ZipWriter(writable as unknown as ZipSink);
    for (const [name, data] of files)
      await zip.add(name, new Blob([data as Uint8Array<ArrayBuffer>]));
    const listed = manifest ?? {
      format: "renderly-archive",
      version: 1,
      files: files.map(([path, data]) => ({ path, size: data.length, digest: "x" })),
      missing: [],
    };
    await zip.add(ARCHIVE_MANIFEST, new Blob([text(listed)]));
    await zip.finish();
    await writable.close();
    return target.getFile();
  };

  it("cut short anywhere is refused", async () => {
    const data = await whole();
    for (const at of [10, 5000, PIECE, data.length - 400, data.length - 1])
      expect(await importing(new Blob([data.subarray(0, at)]))).toMatch(/cut short|not a project/);
  });

  it("with one changed byte is refused, wherever it is", async () => {
    const data = await whole();
    const end = data.length;
    for (const at of [40, 2000, PIECE, end - 3000, end - 600, end - 100, end - 10]) {
      const changed = data.slice();
      changed[at] = (changed[at] ?? 0) ^ 0x41;
      expect(await importing(new Blob([changed])), `byte ${at} of ${end}`).not.toBe("ok");
    }
  });

  it.each([
    "../evil.txt",
    "media/../../evil.txt",
    "/media/a.mp4",
    "C:/media/a.mp4",
    "media\\a.mp4",
    "media/a:b.mp4",
    "media/aux.mp4",
    "media/a.",
    "media/.hidden",
    "media//a.mp4",
    "media/a\u0000.mp4",
    "project.meta.json",
    "backups/x.json",
    "evil.exe",
  ])("with the name %j is refused", async (name) => {
    expect(archivePath(name)).toBe(false);
    expect(await importing(await zipOf([[name, bytes(3)]]))).toContain("unsafe name");
  });

  it("with names that are one file on some systems is refused", async () => {
    const twice = await zipOf([
      ["media/a.mp4", bytes(3)],
      ["media/A.mp4", bytes(3)],
    ]);
    expect(await importing(twice)).toContain("twice");
  });

  it("whose list and contents disagree is refused", async () => {
    const files: [string, Uint8Array][] = [["media/a.mp4", bytes(3)]];
    const list = (entries: unknown, version = 1) => ({
      format: "renderly-archive",
      version,
      files: entries,
      missing: [],
    });
    expect(await importing(await zipOf(files, list([])))).toContain("not what its list says");
    const other = [{ path: "media/a.mp4", size: 4, digest: "x" }];
    expect(await importing(await zipOf(files, list(other)))).toContain("another size");
    expect(await importing(await zipOf(files, list([], 2)))).toContain("newer version");
    expect(await importing(await zipOf(files, list([1])))).toContain("damaged");
    expect(await importing(await zipOf(files, { hello: 1 }))).toContain("not a project file");
    expect(await importing(await zipOf(files))).toContain("no project");
  });

  it("with a wrong digest, or a project that is not one, is refused", async () => {
    const project = text({ format: "renderly", version: 1 });
    expect(await importing(await zipOf([["project.json", project]]))).toContain("checksum");
    const digest = async (data: Uint8Array) => {
      const one = await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>);
      const two = new Uint8Array(await crypto.subtle.digest("SHA-256", one));
      return btoa(String.fromCharCode(...two));
    };
    const list = async (data: Uint8Array) => ({
      format: "renderly-archive",
      version: 1,
      files: [{ path: "project.json", size: data.length, digest: await digest(data) }],
      missing: [],
    });
    expect(
      await importing(await zipOf([["project.json", project]], await list(project))),
    ).toContain("not valid");
    const newer = text({ format: "renderly", version: 9999 });
    expect(await importing(await zipOf([["project.json", newer]], await list(newer)))).toContain(
      "newer version",
    );
  });

  it("that is something else is refused", async () => {
    expect(await importing(new Blob(["hello"]))).toContain("not a project file");
    expect(await importing(new Blob([bytes(100_000)]))).toContain("not a project file");
    expect(await importing(await zipOf([], 0))).toContain("not a project file");
  });
});

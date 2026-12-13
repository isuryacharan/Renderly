import { describe, expect, it } from "vitest";
import {
  AnalysisCache,
  canonicalJson,
  decodeEntry,
  encodeEntry,
  entryPath,
  evictionPlan,
  keyMaterial,
  legacyPeaks,
  legacySpeech,
  mediaFolder,
  parseIndex,
  peaksMaterial,
  speechMaterial,
  type AnalysisKey,
} from "./analysis";
import type { Dir } from "./fs";
import { readPeaks, savePeaks } from "./media";

/** Just enough of a FileSystemDirectoryHandle, in memory, for the cache. */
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
  /** A file at a slash-separated path, made with its folders. */
  async put(path: string, data: Uint8Array | string) {
    const names = path.split("/");
    const file = await names
      .slice(0, -1)
      .reduce(
        async (dir, name) => (await dir).getDirectoryHandle(name, { create: true }),
        Promise.resolve(this as MemoryDir),
      )
      .then((dir) => dir.getFileHandle(names.at(-1) as string, { create: true }));
    file.data = typeof data === "string" ? new TextEncoder().encode(data) : data;
    return file;
  }
  /** Every file below, as paths. */
  files(prefix = ""): string[] {
    const out: string[] = [];
    for (const [name, entry] of this.entries)
      if (entry instanceof MemoryDir) out.push(...entry.files(`${prefix}${name}/`));
      else out.push(`${prefix}${name}`);
    return out.sort();
  }
}
class MemoryFile {
  readonly kind = "file";
  data: Uint8Array = new Uint8Array();
  modified = 1000;
  constructor(readonly name: string) {}
  async getFile() {
    return new File([this.data as Uint8Array<ArrayBuffer>], this.name, {
      lastModified: this.modified,
    });
  }
  async createWritable() {
    let next = new Uint8Array();
    return {
      write: async (data: Blob | string | Uint8Array) => {
        next =
          typeof data === "string"
            ? new TextEncoder().encode(data)
            : data instanceof Blob
              ? new Uint8Array(await data.arrayBuffer())
              : new Uint8Array(data);
      },
      close: async () => void (this.data = next),
      abort: async () => undefined,
    };
  }
}

const asDir = (d: MemoryDir) => d as unknown as Dir;
const fingerprint = { size: 1234, modified: 5678, head: "sha256-ab+c/d=" };
const other = { size: 99, modified: 1, head: "sha256-zz" };
const key = (over: Partial<AnalysisKey> = {}): AnalysisKey => ({
  media: { fingerprint },
  kind: "beats",
  model: { id: "beat-net", revision: "3" },
  params: { threshold: 0.5, window: [1, 2] },
  ...over,
});

describe("analysis keys", () => {
  it("writes canonical JSON whatever the key order", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: "s" } })).toBe(
      '{"a":{"c":"s","d":[1,{"x":1,"y":2}]},"b":1}',
    );
    expect(canonicalJson({ a: undefined, b: -0 })).toBe('{"b":0}');
    expect(() => canonicalJson({ a: Number.NaN })).toThrow();
    expect(() => canonicalJson({ a: Infinity })).toThrow();
  });

  it("names the same analysis the same and every difference differently", async () => {
    const media = mediaFolder(fingerprint);
    const path = async (k: AnalysisKey) => (await entryPath(media, keyMaterial(k))).path;
    const base = await path(key());
    expect(base).toMatch(/^beats\/1234-5678-sha256abcd-0\/[0-9a-f]{32}\.entry$/);
    expect(await path(key({ params: { window: [1, 2], threshold: 0.5 } }))).toBe(base);
    const variants = [
      key({ params: { threshold: 0.6, window: [1, 2] } }),
      key({ params: { threshold: 0.5, window: [2, 1] } }),
      key({ model: { id: "beat-net", revision: "4" } }),
      key({ model: null }),
      key({ at: { frame: 12 } }),
      key({ at: { start: 0, end: 705_600_000 } }),
    ];
    const paths = await Promise.all(variants.map(path));
    expect(new Set([base, ...paths]).size).toBe(variants.length + 1);
    expect(mediaFolder(fingerprint, 2)).toBe("1234-5678-sha256abcd-2");
    expect(() => keyMaterial(key({ kind: "Beats/../x" }))).toThrow();
  });
});

describe("entries", () => {
  it("round-trips and refuses anything that is not a whole entry", () => {
    const payload = new Uint8Array([1, 2, 3, 250]);
    const bytes = encodeEntry({ media: "m", key: "{}", payload: "bytes" }, payload);
    const decoded = decodeEntry(bytes);
    expect(decoded?.header).toEqual({ media: "m", key: "{}", payload: "bytes", bytes: 4 });
    expect([...(decoded?.payload ?? [])]).toEqual([1, 2, 3, 250]);
    for (let cut = 0; cut < bytes.length; cut++)
      expect(decodeEntry(bytes.subarray(0, cut))).toBe(null);
    const longer = new Uint8Array(bytes.length + 1);
    longer.set(bytes);
    expect(decodeEntry(longer)).toBe(null);
    const spoilt = bytes.slice();
    spoilt[0] = 0;
    expect(decodeEntry(spoilt)).toBe(null);
  });
});

describe("the index", () => {
  it("is trusted only in its own format and version, keeping good entries", () => {
    const path = `beats/1-2-x-0/${"a".repeat(32)}.entry`;
    expect(parseIndex(null)).toBe(null);
    expect(parseIndex("{")).toBe(null);
    expect(parseIndex('{"format":"renderly-analysis-index","version":2,"entries":{}}')).toBe(null);
    const parsed = parseIndex(
      JSON.stringify({
        format: "renderly-analysis-index",
        version: 1,
        entries: {
          [path]: { bytes: 10, used: 5 },
          "../escape.entry": { bytes: 1, used: 1 },
          [`beats/1-2-x-0/${"b".repeat(32)}.entry`]: { bytes: -1, used: 1 },
        },
      }),
    );
    expect(parsed?.entries).toEqual({ [path]: { bytes: 10, used: 5 } });
  });

  it("evicts unpinned entries first, least recently used first, never the new one", () => {
    const entries = {
      "k/a/1.entry": { bytes: 40, used: 1 },
      "k/b/2.entry": { bytes: 40, used: 2 },
      "k/a/3.entry": { bytes: 40, used: 3 },
      "k/b/4.entry": { bytes: 40, used: 4 },
    };
    const map = new Map(Object.entries(entries));
    expect(evictionPlan(map, 160, 144, new Set(), null)).toEqual([]);
    expect(evictionPlan(map, 100, 90, new Set(), null)).toEqual(["k/a/1.entry", "k/b/2.entry"]);
    expect(evictionPlan(map, 100, 90, new Set(["a"]), null)).toEqual([
      "k/b/2.entry",
      "k/b/4.entry",
    ]);
    expect(evictionPlan(map, 100, 90, new Set(), "k/a/1.entry")).toEqual([
      "k/b/2.entry",
      "k/a/3.entry",
    ]);
  });
});

/** The bytes of key()'s entry holding `{ beats: [1, 2, 3] }`. */
async function encodeWhole(): Promise<Uint8Array> {
  const media = mediaFolder(fingerprint);
  const { canonical } = await entryPath(media, keyMaterial(key()));
  return encodeEntry(
    { media, key: canonical, payload: "json" },
    new TextEncoder().encode(JSON.stringify({ beats: [1, 2, 3] })),
  );
}

describe("the cache", () => {
  it("keeps results and reads them back in a new cache", async () => {
    const root = new MemoryDir("project");
    const cache = new AnalysisCache(asDir(root));
    expect(await cache.getJson(key())).toBe(null);
    expect(await cache.putJson(key(), { beats: [1, 2, 3] })).toBe(true);
    expect(await cache.putBytes(key({ kind: "peaks" }), new Uint8Array([9, 8, 7]))).toBe(true);
    await cache.flush();
    const again = new AnalysisCache(asDir(root));
    expect(await again.getJson(key())).toEqual({ beats: [1, 2, 3] });
    expect([...((await again.getBytes(key({ kind: "peaks" }))) ?? [])]).toEqual([9, 8, 7]);
    expect(await again.getJson(key({ kind: "peaks" }))).toBe(null); // bytes, not JSON
    expect(await again.getJson(key({ media: { fingerprint: other } }))).toBe(null);
    expect(again.stats.hits).toBe(2);
    expect(await again.usage()).toMatchObject({ entries: 2 });
    expect(root.files().filter((f) => f.endsWith("index.json"))).toEqual([
      "cache/analysis/index.json",
    ]);
  });

  it("ignores and removes a half-written entry", async () => {
    const root = new MemoryDir("project");
    const cache = new AnalysisCache(asDir(root));
    await cache.putJson(key(), { beats: [1, 2, 3] });
    await cache.flush();
    const { path } = await entryPath(mediaFolder(fingerprint), keyMaterial(key()));
    const file = `cache/analysis/${path}`;
    expect(root.files()).toContain(file);
    // Cut the entry short, as a copy stopped part way would.
    const handle = await root.put(file, new Uint8Array());
    handle.data = (await encodeWhole()).subarray(0, 20);
    const reader = new AnalysisCache(asDir(root));
    expect(await reader.getJson(key())).toBe(null);
    expect(reader.stats.misses).toBe(1);
    await reader.flush();
    expect(root.files()).not.toContain(file);
    expect(await reader.usage()).toEqual({ entries: 0, bytes: 0 });
  });

  it("adopts files the index does not list and forgets the ones gone", async () => {
    const root = new MemoryDir("project");
    const writer = new AnalysisCache(asDir(root));
    await writer.putJson(key(), [1]);
    await writer.putJson(key({ kind: "speech" }), [2]); // written, index never flushed
    await root.put("cache/analysis/beats/1-1-x-0/stray.crswap", "half");
    const next = new AnalysisCache(asDir(root));
    expect((await next.usage()).entries).toBe(2);
    expect(root.files().some((f) => f.endsWith(".crswap"))).toBe(false);
    await next.flush();
    const speech = root.files().find((f) => f.startsWith("cache/analysis/speech/")) as string;
    const [dir, name] = [speech.slice(0, speech.lastIndexOf("/")), speech.split("/").at(-1)];
    let at: MemoryDir = root;
    for (const part of dir.split("/")) at = await at.getDirectoryHandle(part);
    await at.removeEntry(name as string);
    expect((await new AnalysisCache(asDir(root)).usage()).entries).toBe(1);
  });

  it("evicts down to 90% of the limit, keeping the open project's media longest", async () => {
    let clock = 0;
    const root = new MemoryDir("project");
    const pinned = mediaFolder(fingerprint);
    const payload = new Uint8Array(300);
    // Every entry here is the same size: room for five and a half.
    const probe = new AnalysisCache(asDir(new MemoryDir("probe")));
    await probe.putBytes(key({ at: { frame: 0 } }), payload);
    const size = (await probe.usage()).bytes;
    const limit = Math.floor(size * 5.5);
    const cache = new AnalysisCache(asDir(root), {
      limitBytes: limit,
      now: () => ++clock,
      pinned: () => [pinned],
    });
    const mine = (i: number) => key({ at: { frame: i } });
    const theirs = (i: number) => key({ media: { fingerprint: other }, at: { frame: i } });
    await cache.putBytes(mine(0), payload);
    await cache.putBytes(theirs(0), payload);
    await cache.putBytes(mine(1), payload);
    await cache.putBytes(theirs(1), payload);
    await cache.getBytes(theirs(0)); // read: now the most recent of theirs
    await cache.putBytes(mine(2), payload);
    expect(cache.stats.evicted).toBe(0);
    await cache.putBytes(mine(3), payload); // six: over the limit
    const { bytes } = await cache.usage();
    expect(bytes).toBeLessThanOrEqual(limit * 0.9);
    expect(await cache.getBytes(theirs(1))).toBe(null); // unpinned, least recently used
    expect(await cache.getBytes(theirs(0))).toBe(null);
    expect(await cache.getBytes(mine(0))).not.toBe(null);
    expect(await cache.getBytes(mine(3))).not.toBe(null);
    expect(cache.stats.evicted).toBe(2);
    // Over the limit with pinned media alone: the oldest pinned entry goes, never the new one.
    for (let i = 4; i < 8; i++) await cache.putBytes(mine(i), payload);
    expect(await cache.getBytes(mine(7))).not.toBe(null);
    expect(await cache.getBytes(mine(0))).toBe(null);
    expect((await cache.usage()).bytes).toBeLessThanOrEqual(limit);
  });

  it("writes nothing from a tab that is not the writer, but reads", async () => {
    const root = new MemoryDir("project");
    await new AnalysisCache(asDir(root)).putJson(key(), { kept: true });
    const files = root.files();
    const follower = new AnalysisCache(asDir(root), { writable: () => false });
    expect(await follower.putJson(key({ kind: "speech" }), [1])).toBe(false);
    expect(await follower.getJson(key())).toEqual({ kept: true });
    await follower.flush();
    expect(root.files()).toEqual(files);
  });

  it("runs an analysis once for callers asking at the same time", async () => {
    const cache = new AnalysisCache(asDir(new MemoryDir("project")));
    let runs = 0;
    const compute = async () => {
      runs++;
      await new Promise((r) => setTimeout(r, 5));
      return { found: 42 };
    };
    const [a, b] = await Promise.all([
      cache.remember(key(), compute),
      cache.remember(key(), compute),
    ]);
    expect(a).toEqual({ found: 42 });
    expect(b).toEqual({ found: 42 });
    expect(await cache.remember(key(), compute)).toEqual({ found: 42 });
    expect(runs).toBe(1);
    const bytes = await cache.remember(key({ kind: "peaks" }), async () => new Uint8Array([5]));
    expect([...bytes]).toEqual([5]);
    expect([
      ...(await cache.remember(key({ kind: "peaks" }), async () => new Uint8Array([6]))),
    ]).toEqual([5]);
  });

  it("lists what is kept of a kind for a stream, with its keys", async () => {
    const root = new MemoryDir("p");
    const cache = new AnalysisCache(root as unknown as Dir);
    const of = (size: number, stream = 0) => ({
      fingerprint: { size, modified: 2, head: "ab" },
      stream,
    });
    const key = (language: string, at: AnalysisKey["at"], media = of(1)): AnalysisKey => ({
      media,
      ...speechMaterial({ id: "m", hash: "h" }, language, null),
      ...(at ? { at } : {}),
    });
    await cache.putJson(key("en", null), { words: 3 });
    await cache.putJson(key("auto", { start: 5, end: 9 }), { words: 1 });
    await cache.putJson(key("en", null, of(1, 1)), { words: 7 });
    await cache.putJson(key("en", null, of(4)), { words: 8 });
    const found = await cache.listJson<{ words: number }>("speech", of(1));
    expect(found.map((f) => f.value.words).sort()).toEqual([1, 3]);
    expect(found.find((f) => f.value.words === 1)?.key).toMatchObject({
      params: { language: "auto" },
      at: { start: 5, end: 9 },
    });
    expect(await cache.listJson("speech", of(99))).toEqual([]);
  });

  it("keeps waveform peaks by fingerprint, stream and rate", async () => {
    const cache = new AnalysisCache(asDir(new MemoryDir("project")));
    await savePeaks(cache, fingerprint, 0, 200, new Uint8Array([1, 2, 3]));
    expect([...((await readPeaks(cache, fingerprint, 0, 200)) ?? [])]).toEqual([1, 2, 3]);
    expect(await readPeaks(cache, fingerprint, 1, 200)).toBe(null);
    expect(await readPeaks(cache, fingerprint, 0, 100)).toBe(null);
  });
});

describe("moving the old caches in", () => {
  const oldPeaks = (pps: number, peaks: number[]) => {
    const out = new Uint8Array(8 + peaks.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, 0x314b5052, true);
    view.setUint32(4, pps, true);
    out.set(peaks, 8);
    return out;
  };
  const oldTranscript = (range: { start: number; end: number } | null) =>
    JSON.stringify({
      format: "renderly-transcript",
      version: 1,
      key: {
        fingerprint,
        stream: 0,
        model: { id: "whisper-base", hash: "sha256-xyz" },
        language: "en",
        range,
      },
      transcript: { language: "en", words: [{ text: "hi", start: 0, end: 1, confidence: 1 }] },
    });

  it("reads old peaks and transcript files", () => {
    const peaks = legacyPeaks("12-34-abc-0.peaks", oldPeaks(200, [7, 8]));
    expect(peaks?.media).toBe("12-34-abc-0");
    expect(peaks?.material).toEqual(peaksMaterial(200));
    expect([...(peaks?.payload ?? [])]).toEqual([7, 8]);
    expect(legacyPeaks("12-34-abc-0.peaks", new Uint8Array(8))).toBe(null);
    expect(legacyPeaks("../x.peaks", oldPeaks(200, []))).toBe(null);
    const speech = legacySpeech("m-0", oldTranscript({ start: 1, end: 2 }));
    expect(speech?.material).toEqual(
      speechMaterial({ id: "whisper-base", hash: "sha256-xyz" }, "en", { start: 1, end: 2 }),
    );
    expect(legacySpeech("m-0", "{")).toBe(null);
    expect(legacySpeech("m-0", '{"format":"renderly-transcript","version":2}')).toBe(null);
  });

  it("moves them into the cache once, in the writer tab, and deletes the old files", async () => {
    const root = new MemoryDir("project");
    const media = mediaFolder(fingerprint);
    await root.put(`cache/peaks/${media}.peaks`, oldPeaks(200, [3, 1, 4]));
    await root.put("cache/peaks/broken.peaks", "nonsense");
    const model = "whisper-base@xyz";
    await root.put(`cache/analysis/speech/${media}/${model}/en-all.json`, oldTranscript(null));
    await root.put(
      `cache/analysis/speech/${media}/${model}/en-1-2.json`,
      oldTranscript({ start: 1, end: 2 }),
    );
    await root.put(`cache/analysis/speech/${media}/${model}/fr-all.json`, "{");
    await root.put("cache/thumbs/a.jpg", "jpeg");

    // A follower reads nothing old and moves nothing.
    const follower = new AnalysisCache(asDir(root), { writable: () => false });
    expect(await readPeaks(follower, fingerprint, 0, 200)).toBe(null);
    await follower.usage();
    expect(root.files()).toContain(`cache/peaks/${media}.peaks`);

    const cache = new AnalysisCache(asDir(root));
    await cache.flush(); // loads: moves the old files in
    expect(cache.stats.migrated).toBe(3);
    const files = root.files();
    expect(files.some((f) => f.startsWith("cache/peaks"))).toBe(false);
    expect(files.some((f) => f.endsWith(".json") && f.includes("/speech/"))).toBe(false);
    expect(files).toContain("cache/thumbs/a.jpg");
    expect([...((await readPeaks(cache, fingerprint, 0, 200)) ?? [])]).toEqual([3, 1, 4]);
    const transcript = await cache.getJson<{ words: unknown[] }>({
      media: { fingerprint },
      ...speechMaterial({ id: "whisper-base", hash: "sha256-xyz" }, "en", { start: 1, end: 2 }),
    });
    expect(transcript?.words).toHaveLength(1);
    expect((await new AnalysisCache(asDir(root)).usage()).entries).toBe(3);
    expect(new AnalysisCache(asDir(root)).stats.migrated).toBe(0);
  });
});

describe("file entries (S9.5)", () => {
  const key = (start: number): AnalysisKey => ({
    media: { fingerprint },
    kind: "reverse",
    params: { settings: "x" },
    at: { start, end: start + 10 },
  });
  const write = async (cache: AnalysisCache, k: AnalysisKey, payload: Uint8Array) => {
    const place = await cache.newFile(k);
    if (!place) return false;
    const file = place.target as unknown as { data: Uint8Array };
    file.data = new Uint8Array([...place.prefix, ...payload]);
    return cache.keepFile(k);
  };

  it("gives back the payload alone, counts its bytes and keeps it after reopening", async () => {
    const root = new MemoryDir("p");
    const cache = new AnalysisCache(root as unknown as Dir);
    expect(await cache.getFile(key(0))).toBe(null);
    expect(await write(cache, key(0), new Uint8Array([1, 2, 3]))).toBe(true);
    const file = await cache.getFile(key(0));
    expect([...new Uint8Array(await (file as File).arrayBuffer())]).toEqual([1, 2, 3]);
    expect((await cache.usage()).entries).toBe(1);
    await cache.close();
    const again = new AnalysisCache(root as unknown as Dir);
    expect((await again.getFile(key(0)))?.size).toBe(3);
    expect(await again.getFile(key(10))).toBe(null);
  });

  it("is evicted like any entry, and a given-up one leaves nothing", async () => {
    const root = new MemoryDir("p");
    let now = 0;
    const cache = new AnalysisCache(root as unknown as Dir, {
      limitBytes: 2000,
      now: () => ++now,
    });
    await write(cache, key(0), new Uint8Array(1000));
    await write(cache, key(10), new Uint8Array(1000));
    expect(await cache.getFile(key(0))).toBe(null);
    expect((await cache.getFile(key(10)))?.size).toBe(1000);
    await cache.newFile(key(20));
    expect(await cache.keepFile(key(20))).toBe(false);
    await cache.dropFile(key(20));
    expect(root.files().filter((f) => f.endsWith(".entry"))).toHaveLength(1);
  });

  it("a tab that may not write is given nowhere to write", async () => {
    const cache = new AnalysisCache(new MemoryDir("p") as unknown as Dir, {
      writable: () => false,
    });
    expect(await cache.newFile(key(0))).toBe(null);
  });
});

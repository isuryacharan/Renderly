// The analysis cache (S9.2, decision 0049): one store in the project's cache/ folder for what an
// analysis found in a media file (waveform peaks, transcripts, later beats and detections), so
// asking again is a file read. Not project data: safe to delete, worked out again when missing.
//
//   cache/analysis/index.json                                 sizes and last use, for eviction
//   cache/analysis/<kind>/<media>/<hash>.entry                one result
//
// <media> names the file by its fingerprint and stream; <hash> is the SHA-256 of the rest of the
// key in canonical JSON. Only the project's writer tab writes; every tab reads.

import type { MediaItem } from "@renderly/core";
import { remove, subdir, type Dir } from "./fs";

export type MediaFingerprint = MediaItem["fingerprint"];

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue | undefined };

export interface AnalysisKey {
  media: { fingerprint: MediaFingerprint; stream?: number };
  /** Lowercase letters, digits and dashes: `peaks`, `speech`, `beats`… */
  kind: string;
  /** What made the result: a model and its revision (content hash, or an algorithm version). */
  model?: { id: string; revision: string } | null;
  params?: { readonly [key: string]: JsonValue | undefined };
  /** One frame, or a range of media time in flicks; the whole file when left out. */
  at?: { frame: number } | { start: number; end: number } | null;
}

/** The key without its media, the part that is hashed. */
export interface KeyMaterial {
  kind: string;
  model: { id: string; revision: string } | null;
  params: { readonly [key: string]: JsonValue | undefined };
  at: { frame: number } | { start: number; end: number } | null;
}

// --- keys ---

/** JSON with object keys sorted at every level; `undefined` fields left out; finite numbers. */
export function canonicalJson(value: JsonValue | undefined): string {
  if (value === null) return "null";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`An analysis key cannot hold ${value}`);
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v ?? null)).join(",")}]`;
  if (typeof value === "object") {
    const parts: string[] = [];
    for (const name of Object.keys(value).sort()) {
      const field = (value as Record<string, JsonValue | undefined>)[name];
      if (field === undefined) continue;
      parts.push(`${JSON.stringify(name)}:${canonicalJson(field)}`);
    }
    return `{${parts.join(",")}}`;
  }
  throw new Error(`An analysis key cannot hold a ${typeof value}`);
}

const KIND = /^[a-z0-9][a-z0-9-]{0,47}$/;

export function keyMaterial(key: AnalysisKey): KeyMaterial {
  if (!KIND.test(key.kind)) throw new Error(`"${key.kind}" is not an analysis kind`);
  return { kind: key.kind, model: key.model ?? null, params: key.params ?? {}, at: key.at ?? null };
}

/** The folder a media file's results live in: its fingerprint and stream. */
export function mediaFolder(fingerprint: MediaFingerprint, stream = 0): string {
  const { size, modified, head } = fingerprint;
  return `${size}-${modified}-${head.replace(/[^A-Za-z0-9]/g, "")}-${stream}`;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
  let hex = "";
  for (const byte of digest) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/** Where an entry lives, relative to cache/analysis: `<kind>/<media>/<hash>.entry`. */
export async function entryPath(
  media: string,
  material: KeyMaterial,
): Promise<{ path: string; canonical: string }> {
  const canonical = canonicalJson(material as unknown as JsonValue);
  const hash = (await sha256Hex(canonical)).slice(0, 32);
  return { path: `${material.kind}/${media}/${hash}.entry`, canonical };
}

// --- entries ---

const MAGIC = [0x52, 0x41, 0x4e, 0x31]; // "RAN1"

export type Payload = "json" | "bytes";
/**
 * An entry too large to hold in memory (a reverse copy, S9.5): its header says `file` and no
 * length, since it is written before the payload, which runs to the end of the file. A file only
 * appears whole (`createWritable` swaps it in on close), so it needs no length to be trusted.
 */
const FILE_PAYLOAD = "file";
/** The most of a file entry that is read to find its header. */
const HEADER_READ = 4096;

interface EntryHeader {
  media: string;
  key: string;
  payload: Payload;
  bytes: number;
}

/** An entry's bytes: magic, header length, header, payload. */
export function encodeEntry(header: Omit<EntryHeader, "bytes">, payload: Uint8Array): Uint8Array {
  const head = new TextEncoder().encode(JSON.stringify({ ...header, bytes: payload.length }));
  const out = new Uint8Array(8 + head.length + payload.length);
  out.set(MAGIC, 0);
  new DataView(out.buffer).setUint32(4, head.length, true);
  out.set(head, 8);
  out.set(payload, 8 + head.length);
  return out;
}

/** The bytes a file entry begins with; its payload follows. */
export function fileEntryPrefix(media: string, key: string): Uint8Array {
  const head = new TextEncoder().encode(JSON.stringify({ media, key, payload: FILE_PAYLOAD }));
  const out = new Uint8Array(8 + head.length);
  out.set(MAGIC, 0);
  new DataView(out.buffer).setUint32(4, head.length, true);
  out.set(head, 8);
  return out;
}

/** An entry's header and payload, or null when it is not a whole entry. */
export function decodeEntry(
  bytes: Uint8Array,
): { header: EntryHeader; payload: Uint8Array } | null {
  if (bytes.length < 8 || MAGIC.some((m, i) => bytes[i] !== m)) return null;
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
  if (8 + length > bytes.length) return null;
  let header: EntryHeader;
  try {
    header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length))) as EntryHeader;
  } catch {
    return null;
  }
  if (
    typeof header !== "object" ||
    header === null ||
    typeof header.media !== "string" ||
    typeof header.key !== "string" ||
    (header.payload !== "json" && header.payload !== "bytes") ||
    header.bytes !== bytes.length - 8 - length
  )
    return null;
  return { header, payload: bytes.subarray(8 + length) };
}

// --- the index ---

export const INDEX_FORMAT = "renderly-analysis-index";
export const INDEX_VERSION = 1;

export interface IndexEntry {
  bytes: number;
  /** Last read or written, ms. */
  used: number;
}

export interface AnalysisIndex {
  format: typeof INDEX_FORMAT;
  version: typeof INDEX_VERSION;
  entries: Record<string, IndexEntry>;
}

const ENTRY_PATH = /^[a-z0-9][a-z0-9-]*\/[A-Za-z0-9-]+\/[0-9a-f]{32}\.entry$/;

/**
 * The index from its text, or null when there is none to trust (missing, not JSON, another
 * format or version): the caller then rebuilds it by walking the folders. Bad entries are dropped.
 */
export function parseIndex(text: string | null): AnalysisIndex | null {
  if (text === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const { format, version, entries } = raw as Record<string, unknown>;
  if (format !== INDEX_FORMAT || version !== INDEX_VERSION) return null;
  const out: Record<string, IndexEntry> = {};
  if (typeof entries === "object" && entries !== null)
    for (const [path, entry] of Object.entries(entries as Record<string, unknown>)) {
      const { bytes, used } = (entry ?? {}) as Record<string, unknown>;
      if (
        ENTRY_PATH.test(path) &&
        Number.isSafeInteger(bytes) &&
        (bytes as number) >= 0 &&
        Number.isFinite(used)
      )
        out[path] = { bytes: bytes as number, used: used as number };
    }
  return { format: INDEX_FORMAT, version: INDEX_VERSION, entries: out };
}

/**
 * Which entries to remove so the total fits: none when within `limit`; otherwise down to
 * `target`, entries of unpinned media first, least recently used first, never `keep`.
 */
export function evictionPlan(
  entries: ReadonlyMap<string, IndexEntry>,
  limit: number,
  target: number,
  pinned: ReadonlySet<string>,
  keep: string | null,
): string[] {
  let total = 0;
  for (const e of entries.values()) total += e.bytes;
  if (total <= limit) return [];
  const isPinned = (path: string) => pinned.has(path.split("/")[1] ?? "");
  const order = [...entries.keys()]
    .filter((p) => p !== keep)
    .sort((a, b) => {
      const pa = isPinned(a) ? 1 : 0;
      const pb = isPinned(b) ? 1 : 0;
      if (pa !== pb) return pa - pb;
      return (
        (entries.get(a) as IndexEntry).used - (entries.get(b) as IndexEntry).used ||
        (a < b ? -1 : 1)
      );
    });
  const out: string[] = [];
  for (const path of order) {
    if (total <= target) break;
    out.push(path);
    total -= (entries.get(path) as IndexEntry).bytes;
  }
  return out;
}

// --- old caches (before S9.2) ---

const PEAKS_MAGIC = 0x314b5052; // "RPK1", little-endian

/** The analysis that waveform peaks are kept under. */
export function peaksMaterial(peaksPerSecond: number): KeyMaterial {
  return {
    kind: "peaks",
    model: { id: "peaks", revision: "1" },
    params: { peaksPerSecond },
    at: null,
  };
}

/** An old `cache/peaks/<media>.peaks` file as an entry, or null when it is not one. */
export function legacyPeaks(
  name: string,
  bytes: Uint8Array,
): { media: string; material: KeyMaterial; payload: Uint8Array } | null {
  const match = /^([A-Za-z0-9-]+)\.peaks$/.exec(name);
  if (!match || bytes.length < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== PEAKS_MAGIC) return null;
  return {
    media: match[1] as string,
    material: peaksMaterial(view.getUint32(4, true)),
    payload: bytes.slice(8),
  };
}

/** The analysis transcripts are kept under (S4.7). */
export function speechMaterial(
  model: { id: string; hash: string },
  language: string,
  range: { start: number; end: number } | null,
): KeyMaterial {
  return {
    kind: "speech",
    model: { id: model.id, revision: model.hash },
    params: { language },
    at: range,
  };
}

/** An old `cache/analysis/speech/…/*.json` transcript as an entry, or null when it is not one. */
export function legacySpeech(
  media: string,
  text: string,
): { media: string; material: KeyMaterial; payload: Uint8Array } | null {
  try {
    const parsed = JSON.parse(text) as {
      format?: string;
      version?: number;
      key?: {
        model?: { id?: unknown; hash?: unknown };
        language?: unknown;
        range?: { start?: unknown; end?: unknown } | null;
      };
      transcript?: unknown;
    };
    const key = parsed.key;
    if (
      parsed.format !== "renderly-transcript" ||
      parsed.version !== 1 ||
      !parsed.transcript ||
      typeof key?.model?.id !== "string" ||
      typeof key.model.hash !== "string" ||
      typeof key.language !== "string"
    )
      return null;
    const range =
      key.range && Number.isSafeInteger(key.range.start) && Number.isSafeInteger(key.range.end)
        ? { start: key.range.start as number, end: key.range.end as number }
        : null;
    if (key.range && !range) return null;
    return {
      media,
      material: speechMaterial({ id: key.model.id, hash: key.model.hash }, key.language, range),
      payload: new TextEncoder().encode(JSON.stringify(parsed.transcript)),
    };
  } catch {
    return null;
  }
}

// --- the store ---

export interface AnalysisCacheOptions {
  /** Whether this tab may write (it is the project's writer). Always, when left out. */
  writable?: () => boolean;
  /** The most the cache keeps, in bytes; 1 GiB by default. */
  limitBytes?: number;
  /** Media folders (`mediaFolder`) the open project uses: evicted last. */
  pinned?: () => Iterable<string>;
  /** How long uses wait before the index is written, ms; 2 s by default. */
  flushDelayMs?: number;
  now?: () => number;
}

export const DEFAULT_ANALYSIS_LIMIT = 1024 * 1024 * 1024;

const isMissing = (error: unknown) =>
  error instanceof DOMException &&
  (error.name === "NotFoundError" || error.name === "TypeMismatchError");

async function folderAt(root: Dir, names: readonly string[], create: boolean): Promise<Dir | null> {
  let dir = root;
  try {
    for (const name of names) dir = await subdir(dir, name, create);
    return dir;
  } catch (error) {
    if (create || !isMissing(error)) throw error;
    return null;
  }
}

async function readAll(dir: Dir, name: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await (await (await dir.getFileHandle(name)).getFile()).arrayBuffer());
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

async function writeAll(dir: Dir, name: string, data: Uint8Array | string): Promise<void> {
  const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
  try {
    await writable.write(
      typeof data === "string" ? data : new Blob([data as Uint8Array<ArrayBuffer>]),
    );
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
}

export interface AnalysisStats {
  hits: number;
  misses: number;
  writes: number;
  evicted: number;
  migrated: number;
}

export class AnalysisCache {
  readonly stats: AnalysisStats = { hits: 0, misses: 0, writes: 0, evicted: 0, migrated: 0 };
  private readonly writable: () => boolean;
  private readonly limit: number;
  private readonly pinned: () => Iterable<string>;
  private readonly flushDelay: number;
  private readonly now: () => number;
  /** The index in memory: entry path to size and last use (writer tab). */
  private index: Map<string, IndexEntry> | null = null;
  private loading: Promise<Map<string, IndexEntry>> | null = null;
  private readonly uses = new Map<string, number>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private readonly running = new Map<string, Promise<unknown>>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly project: Dir,
    options: AnalysisCacheOptions = {},
  ) {
    this.writable = options.writable ?? (() => true);
    this.limit = options.limitBytes ?? DEFAULT_ANALYSIS_LIMIT;
    this.pinned = options.pinned ?? (() => []);
    this.flushDelay = options.flushDelayMs ?? 2000;
    this.now = options.now ?? Date.now;
  }

  async getBytes(key: AnalysisKey): Promise<Uint8Array | null> {
    return (await this.read(key, "bytes"))?.bytes ?? null;
  }

  async getJson<T>(key: AnalysisKey): Promise<T | null> {
    const found = await this.read(key, "json");
    return found ? (JSON.parse(new TextDecoder().decode(found.bytes)) as T) : null;
  }

  /** Keeps a finished result. False when this tab may not write or the write failed. */
  putBytes(key: AnalysisKey, value: Uint8Array): Promise<boolean> {
    return this.write(key, "bytes", value);
  }

  putJson(key: AnalysisKey, value: unknown): Promise<boolean> {
    return this.write(key, "json", new TextEncoder().encode(JSON.stringify(value)));
  }

  /**
   * The kept result for `key`, or `compute`'s, which is then kept. Calls for the same key while
   * one runs share it, so two consumers asking at once cause one run.
   */
  remember<T>(key: AnalysisKey, compute: () => Promise<T>): Promise<T> {
    const id = `${mediaFolder(key.media.fingerprint, key.media.stream)}/${canonicalJson(
      keyMaterial(key) as unknown as JsonValue,
    )}`;
    const running = this.running.get(id);
    if (running) return running as Promise<T>;
    const task = (async () => {
      const kept = await this.read(key);
      if (kept?.type === "bytes") return kept.bytes as T;
      if (kept?.type === "json") return JSON.parse(new TextDecoder().decode(kept.bytes)) as T;
      const value = await compute();
      if (value instanceof Uint8Array) await this.putBytes(key, value);
      else await this.putJson(key, value);
      return value;
    })().finally(() => this.running.delete(id));
    this.running.set(id, task);
    return task;
  }

  /**
   * Every JSON result of a kind kept for one stream of a media file, whatever made it, with its
   * key: for a reader that takes what there is. Nothing counts as used until it is asked for by
   * its key.
   */
  async listJson<T>(
    kind: string,
    of: AnalysisKey["media"],
  ): Promise<{ key: KeyMaterial; value: T }[]> {
    if (this.writable()) await this.load();
    const media = mediaFolder(of.fingerprint, of.stream);
    const dir = await folderAt(this.project, ["cache", "analysis", kind, media], false);
    const out: { key: KeyMaterial; value: T }[] = [];
    if (!dir) return out;
    for await (const entry of dir.values()) {
      if (entry.kind !== "file" || !entry.name.endsWith(".entry")) continue;
      const bytes = new Uint8Array(await (await entry.getFile()).arrayBuffer());
      const found = decodeEntry(bytes);
      if (found?.header.media !== media || found.header.payload !== "json") continue;
      try {
        out.push({
          key: JSON.parse(found.header.key) as KeyMaterial,
          value: JSON.parse(new TextDecoder().decode(found.payload)) as T,
        });
      } catch {
        // Not a whole entry: the next read by its key removes it.
      }
    }
    return out;
  }

  // --- entries written straight to disk ---

  /**
   * Where to write an entry too large for memory: write `prefix`, then the payload, to `target`,
   * close it and call `keepFile` (or `dropFile` when it was given up). Null when this tab may not
   * write.
   */
  async newFile(
    key: AnalysisKey,
  ): Promise<{ target: FileSystemFileHandle; prefix: Uint8Array } | null> {
    if (!this.writable()) return null;
    await this.load();
    const { media, canonical, folders, file } = await this.placeOf(key);
    const dir = (await folderAt(this.project, folders, true)) as Dir;
    return {
      target: await dir.getFileHandle(file, { create: true }),
      prefix: fileEntryPrefix(media, canonical),
    };
  }

  /** Counts an entry written through `newFile`, and evicts for it. False when it is not there. */
  keepFile(key: AnalysisKey): Promise<boolean> {
    return this.serial(async () => {
      const index = await this.load();
      const { path } = await this.placeOf(key);
      const blob = await this.entryFile(key);
      if (!blob || blob.size === 0) return false;
      index.set(path, { bytes: blob.size, used: this.now() });
      this.uses.delete(path);
      this.dirty = true;
      this.stats.writes++;
      await this.evict(path);
      this.scheduleFlush();
      return true;
    });
  }

  async dropFile(key: AnalysisKey): Promise<void> {
    if (this.writable()) await this.drop((await this.placeOf(key)).path);
  }

  /** A file entry's payload, read from disk as it is needed; null when there is none. */
  async getFile(key: AnalysisKey): Promise<File | null> {
    const { path, media, canonical } = await this.placeOf(key);
    const blob = await this.entryFile(key);
    const head = blob && new Uint8Array(await blob.slice(0, HEADER_READ).arrayBuffer());
    const prefix = fileEntryPrefix(media, canonical);
    if (
      !blob ||
      !head ||
      blob.size <= prefix.length ||
      prefix.length > head.length ||
      prefix.some((byte, i) => head[i] !== byte)
    ) {
      this.stats.misses++;
      return null;
    }
    this.stats.hits++;
    if (this.writable()) {
      this.uses.set(path, this.now());
      this.scheduleFlush();
    }
    return new File([blob.slice(prefix.length)], `${path.split("/")[2] ?? ""}`, {
      lastModified: blob.lastModified,
    });
  }

  private async placeOf(key: AnalysisKey) {
    const media = mediaFolder(key.media.fingerprint, key.media.stream);
    const { path, canonical } = await entryPath(media, keyMaterial(key));
    const file = path.split("/")[2] as string;
    return { media, path, canonical, file, folders: ["cache", "analysis", key.kind, media] };
  }

  private async entryFile(key: AnalysisKey): Promise<File | null> {
    const { folders, file } = await this.placeOf(key);
    try {
      const dir = await folderAt(this.project, folders, false);
      return dir ? await (await dir.getFileHandle(file)).getFile() : null;
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  /** Entries and bytes kept (writer tab: from the index; loads it). */
  async usage(): Promise<{ entries: number; bytes: number }> {
    const index = await this.load();
    let bytes = 0;
    for (const e of index.values()) bytes += e.bytes;
    return { entries: index.size, bytes };
  }

  /** Writes the index now if it changed (the writer tab). */
  flush(): Promise<void> {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    return this.serial(async () => {
      if (!this.writable()) return;
      const index = await this.load();
      if (!this.dirty && this.uses.size === 0) return;
      for (const [path, used] of this.uses) {
        const entry = index.get(path);
        if (entry && used > entry.used) entry.used = used;
      }
      this.uses.clear();
      this.dirty = false;
      const root = await folderAt(this.project, ["cache", "analysis"], true);
      const file: AnalysisIndex = {
        format: INDEX_FORMAT,
        version: INDEX_VERSION,
        entries: Object.fromEntries(index),
      };
      await writeAll(root as Dir, "index.json", JSON.stringify(file));
    });
  }

  close(): Promise<void> {
    return this.flush();
  }

  // --- reading and writing ---

  private async read(
    key: AnalysisKey,
    want?: Payload,
  ): Promise<{ type: Payload; bytes: Uint8Array } | null> {
    // A hit is one file read. A miss in the writer tab first loads the index, which moves any old
    // cache in (decision 0049), and looks again.
    if (this.index || !this.writable()) return this.readEntry(key, want, true);
    const found = await this.readEntry(key, want, false);
    if (found) return found;
    await this.load();
    return this.readEntry(key, want, true);
  }

  private async readEntry(
    key: AnalysisKey,
    want: Payload | undefined,
    count: boolean,
  ): Promise<{ type: Payload; bytes: Uint8Array } | null> {
    const media = mediaFolder(key.media.fingerprint, key.media.stream);
    const { path, canonical } = await entryPath(media, keyMaterial(key));
    const [kind, , file] = path.split("/") as [string, string, string];
    const dir = await folderAt(this.project, ["cache", "analysis", kind, media], false);
    const bytes = dir ? await readAll(dir, file).catch(() => null) : null;
    const entry = bytes ? decodeEntry(bytes) : null;
    if (!entry || entry.header.media !== media || entry.header.key !== canonical) {
      if (count) this.stats.misses++;
      // A short or foreign file where this entry belongs: the writer takes it away.
      if (bytes && dir && this.writable()) void this.drop(path);
      return null;
    }
    if (want && entry.header.payload !== want) {
      if (count) this.stats.misses++;
      return null;
    }
    this.stats.hits++;
    if (this.writable()) {
      this.uses.set(path, this.now());
      this.scheduleFlush();
    }
    return { type: entry.header.payload, bytes: entry.payload };
  }

  private write(key: AnalysisKey, payload: Payload, bytes: Uint8Array): Promise<boolean> {
    if (!this.writable()) return Promise.resolve(false);
    const media = mediaFolder(key.media.fingerprint, key.media.stream);
    return this.serial(async () => {
      try {
        await this.evict(await this.store(media, keyMaterial(key), payload, bytes));
        this.scheduleFlush();
        return true;
      } catch {
        return false;
      }
    });
  }

  private async store(
    media: string,
    material: KeyMaterial,
    payload: Payload,
    bytes: Uint8Array,
    counted = true,
  ): Promise<string> {
    const index = await this.load();
    const { path, canonical } = await entryPath(media, material);
    const file = path.split("/")[2] as string;
    const dir = await folderAt(this.project, ["cache", "analysis", material.kind, media], true);
    const data = encodeEntry({ media, key: canonical, payload }, bytes);
    await writeAll(dir as Dir, file, data);
    index.set(path, { bytes: data.length, used: this.now() });
    this.uses.delete(path);
    this.dirty = true;
    if (counted) this.stats.writes++;
    return path;
  }

  private async evict(keep: string): Promise<void> {
    const index = await this.load();
    const plan = evictionPlan(
      index,
      this.limit,
      Math.floor(this.limit * 0.9),
      new Set(this.pinned()),
      keep,
    );
    for (const path of plan) {
      await this.removeFile(path);
      index.delete(path);
      this.stats.evicted++;
      this.dirty = true;
    }
  }

  private async drop(path: string): Promise<void> {
    await this.serial(async () => {
      await this.removeFile(path);
      const index = await this.load();
      if (index.delete(path)) {
        this.dirty = true;
        this.scheduleFlush();
      }
    });
  }

  private async removeFile(path: string): Promise<void> {
    const [kind, media, file] = path.split("/") as [string, string, string];
    const dir = await folderAt(this.project, ["cache", "analysis", kind, media], false);
    if (dir) await remove(dir, file);
  }

  private scheduleFlush(): void {
    if (this.flushTimer || !this.writable()) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush().catch(() => undefined);
    }, this.flushDelay);
  }

  /** Runs index work one piece at a time. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work);
    this.chain = next.catch(() => undefined);
    return next;
  }

  // --- loading: the index, adopted files, old caches ---

  private load(): Promise<Map<string, IndexEntry>> {
    if (this.index) return Promise.resolve(this.index);
    this.loading ??= this.loadIndex().then((index) => {
      this.index = index;
      return index;
    });
    return this.loading;
  }

  private async loadIndex(): Promise<Map<string, IndexEntry>> {
    const root = await folderAt(this.project, ["cache", "analysis"], false);
    const text = root ? await readAll(root, "index.json") : null;
    const kept = parseIndex(text ? new TextDecoder().decode(text) : null);
    const index = new Map<string, IndexEntry>();
    this.index = index; // migration stores through it
    if (this.writable()) await this.migrate();
    // The files are the truth: adopt the ones the index does not list, forget the ones gone.
    const found = root ?? (await folderAt(this.project, ["cache", "analysis"], false));
    if (found) await this.walk(found, kept, index);
    if (this.writable() && (!kept || differs(kept, index))) this.dirty = true;
    return index;
  }

  private async walk(
    root: Dir,
    kept: AnalysisIndex | null,
    index: Map<string, IndexEntry>,
  ): Promise<void> {
    const writable = this.writable();
    for await (const kind of root.values()) {
      if (kind.kind !== "directory") continue;
      for await (const media of (kind as Dir).values()) {
        if (media.kind !== "directory") continue;
        for await (const file of (media as Dir).values()) {
          const path = `${kind.name}/${media.name}/${file.name}`;
          if (file.kind === "file" && ENTRY_PATH.test(path)) {
            const blob = await (file as FileSystemFileHandle).getFile();
            const before = kept?.entries[path];
            index.set(path, {
              bytes: blob.size,
              used: before && before.bytes === blob.size ? before.used : blob.lastModified,
            });
          } else if (writable && file.kind === "file") {
            await remove(media as Dir, file.name); // a swap file left by a write, or a stranger
          }
        }
      }
    }
  }

  private async migrate(): Promise<void> {
    const cache = await folderAt(this.project, ["cache"], false);
    if (!cache) return;
    // Waveform peaks: cache/peaks/<media>.peaks
    const peaks = await folderAt(cache, ["peaks"], false);
    if (peaks) {
      for await (const file of peaks.values()) {
        if (file.kind !== "file") continue;
        const bytes = await readAll(peaks, file.name);
        const old = bytes ? legacyPeaks(file.name, bytes) : null;
        if (old) await this.adopt(old);
      }
      await remove(cache, "peaks");
    }
    // Transcripts: cache/analysis/speech/<media>/<model>@<hash>/<language>-<range>.json
    const speech = await folderAt(cache, ["analysis", "speech"], false);
    if (speech) {
      for await (const media of speech.values()) {
        if (media.kind !== "directory") continue;
        for await (const model of (media as Dir).values()) {
          if (model.kind !== "directory") continue;
          for await (const file of (model as Dir).values()) {
            if (file.kind !== "file") continue;
            const bytes = await readAll(model as Dir, file.name);
            const old = bytes ? legacySpeech(media.name, new TextDecoder().decode(bytes)) : null;
            if (old) await this.adopt(old);
          }
          await remove(media as Dir, model.name);
        }
      }
    }
  }

  private async adopt(old: { media: string; material: KeyMaterial; payload: Uint8Array }) {
    const payload: Payload = old.material.kind === "peaks" ? "bytes" : "json";
    await this.store(old.media, old.material, payload, old.payload, false).catch(() => undefined);
    this.stats.migrated++;
  }
}

function differs(a: AnalysisIndex, b: ReadonlyMap<string, IndexEntry>): boolean {
  const ka = Object.keys(a.entries);
  if (ka.length !== b.size) return true;
  return ka.some((k) => b.get(k)?.bytes !== a.entries[k]?.bytes);
}

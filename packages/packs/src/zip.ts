// A small zip reader for pack archives: stored and deflated entries, read by range, inflated with
// the platform's DecompressionStream("deflate-raw"). No dependency.
//
// Refused: ZIP64, multi-disk and encrypted archives, other compression methods, entries whose
// names are absolute, contain "..", backslashes or a drive letter, and repeated names. Each entry
// is checked against its CRC-32 and declared size when read. When the archive has no pack.json at
// its root but exactly one top folder holding one, that folder is the pack root.
//
// Limits (docs/release/security-review.md, finding M1): an archive may hold at most
// `ZIP_LIMITS.entries` entries, and the sizes its directory declares may add up to at most
// `ZIP_LIMITS.unpackedBytes`, checked before anything is inflated. Each entry is inflated only up
// to its declared size, so together the reader never holds more than that, however small the
// archive (a "zip bomb" is refused by its directory, not found out by running out of memory).

import type { BlobLike, PackSource } from "./source";

/** Bytes the reader can fetch by range: a Blob or File, or bytes in memory. */
export type ArchiveBytes = Uint8Array | BlobLike;

export class ArchiveError extends Error {}

/**
 * The most an archive may hold. Packs are at most 2,000 files and 100 MB (validate.ts `LIMITS`);
 * these are a little wider so the validator, not the reader, names a pack that is too big.
 */
export const ZIP_LIMITS = {
  entries: 4096,
  unpackedBytes: 128 * 1024 * 1024,
};

interface Entry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

async function readBytes(source: ArchiveBytes, start: number, end: number): Promise<Uint8Array> {
  if (source instanceof Uint8Array) return source.subarray(start, end);
  return new Uint8Array(await source.slice(start, end).arrayBuffer());
}

function sizeOf(source: ArchiveBytes): number {
  return source instanceof Uint8Array ? source.byteLength : source.size;
}

/** Reads an archive's directory. Throws ArchiveError with a reason when it cannot. */
export async function zipSource(archive: ArchiveBytes): Promise<PackSource> {
  const total = sizeOf(archive);
  if (total < 22) throw new ArchiveError("is not a zip archive (too short)");
  const tailStart = Math.max(0, total - 22 - 0xffff);
  const tail = await readBytes(archive, tailStart, total);
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ArchiveError("is not a zip archive (no end of central directory)");
  if (eocd >= 20 && view.getUint32(eocd - 20, true) === ZIP64_LOCATOR)
    throw new ArchiveError("is a ZIP64 archive, which is not supported");
  const disk = view.getUint16(eocd + 4, true);
  const cdDisk = view.getUint16(eocd + 6, true);
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (disk !== 0 || cdDisk !== 0 || view.getUint16(eocd + 8, true) !== count)
    throw new ArchiveError("spans several disks, which is not supported");
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff)
    throw new ArchiveError("is a ZIP64 archive, which is not supported");
  if (cdOffset + cdSize > total)
    throw new ArchiveError("is damaged (central directory past the end)");

  if (count > ZIP_LIMITS.entries)
    throw new ArchiveError(
      `has ${count} entries; a pack archive may have at most ${ZIP_LIMITS.entries}`,
    );

  const cd = await readBytes(archive, cdOffset, cdOffset + cdSize);
  const cdv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map<string, Entry>();
  let unpacked = 0;
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.byteLength || cdv.getUint32(p, true) !== CENTRAL)
      throw new ArchiveError("is damaged (bad central directory entry)");
    const flags = cdv.getUint16(p + 8, true);
    const method = cdv.getUint16(p + 10, true);
    const crc = cdv.getUint32(p + 16, true);
    const compressedSize = cdv.getUint32(p + 20, true);
    const size = cdv.getUint32(p + 24, true);
    const nameLength = cdv.getUint16(p + 28, true);
    const extraLength = cdv.getUint16(p + 30, true);
    const commentLength = cdv.getUint16(p + 32, true);
    const localOffset = cdv.getUint32(p + 42, true);
    const name = decoder.decode(cd.subarray(p + 46, p + 46 + nameLength));
    p += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    if (flags & 1)
      throw new ArchiveError(`has an encrypted entry "${name}", which is not supported`);
    if (method !== 0 && method !== 8)
      throw new ArchiveError(
        `entry "${name}" uses compression method ${method}; only stored and deflate are supported`,
      );
    if (
      name.startsWith("/") ||
      name.includes("\\") ||
      /^[A-Za-z]:/.test(name) ||
      name.split("/").some((part) => part === ".." || part === "")
    )
      throw new ArchiveError(`has an unsafe entry name "${name}"`);
    if (entries.has(name)) throw new ArchiveError(`has the entry "${name}" twice`);
    unpacked += size;
    if (unpacked > ZIP_LIMITS.unpackedBytes)
      throw new ArchiveError(
        `unpacks to more than ${ZIP_LIMITS.unpackedBytes / 1048576} MB, more than a pack may hold`,
      );
    entries.set(name, { name, method, crc, compressedSize, size, localOffset });
  }

  let prefix = "";
  if (!entries.has("pack.json")) {
    const tops = new Set([...entries.keys()].map((n) => n.split("/")[0] ?? ""));
    const [only] = tops;
    if (tops.size === 1 && only !== undefined && entries.has(`${only}/pack.json`))
      prefix = `${only}/`;
  }
  const files = new Map<string, Entry>();
  for (const [name, entry] of entries) {
    if (!name.startsWith(prefix)) continue;
    const path = name.slice(prefix.length);
    if (path.split("/").some((part) => part.startsWith("."))) continue;
    files.set(path, entry);
  }

  const read = async (path: string): Promise<Uint8Array> => {
    const entry = files.get(path);
    if (!entry) throw new Error(`no file ${path}`);
    const header = await readBytes(archive, entry.localOffset, entry.localOffset + 30);
    const hv = new DataView(header.buffer, header.byteOffset, header.byteLength);
    if (header.byteLength < 30 || hv.getUint32(0, true) !== LOCAL)
      throw new ArchiveError(`is damaged (bad local header for "${entry.name}")`);
    const start = entry.localOffset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
    const raw = await readBytes(archive, start, start + entry.compressedSize);
    if (raw.byteLength !== entry.compressedSize)
      throw new ArchiveError(`is damaged ("${entry.name}" is cut short)`);
    const data = entry.method === 0 ? raw : await inflate(raw, entry.size);
    if (data.byteLength !== entry.size || crc32(data) !== entry.crc)
      throw new ArchiveError(`is damaged ("${entry.name}" fails its checksum)`);
    return data;
  };

  return {
    files: async () => new Map([...files].map(([path, e]) => [path, e.size])),
    read,
    readRange: async (path, start, end) => {
      const entry = files.get(path);
      if (entry && entry.method === 0 && start === 0 && end < entry.size) {
        // A stored entry's header can be read without reading the rest of it.
        const header = await readBytes(archive, entry.localOffset, entry.localOffset + 30);
        const hv = new DataView(header.buffer, header.byteOffset, header.byteLength);
        const at = entry.localOffset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
        return readBytes(archive, at, at + end);
      }
      return (await read(path)).subarray(start, end);
    },
  };
}

/** Inflates raw deflate data, refusing to produce more than `limit` bytes. */
async function inflate(data: Uint8Array, limit: number): Promise<Uint8Array> {
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  writer.write(data as Uint8Array<ArrayBuffer>).catch(() => {});
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new ArchiveError("is damaged (an entry inflates past its declared size)");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ArchiveError) throw error;
    throw new ArchiveError("is damaged (an entry does not inflate)");
  }
  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

let table: Uint32Array | undefined;

/** CRC-32 (ISO 3309, as zip uses it). */
export function crc32(data: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.byteLength; i++)
    crc = (table[(crc ^ (data[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

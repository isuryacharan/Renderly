// A zip writer and reader for files of any size (S15.2, decision 0063): entries are stored, not
// compressed (media does not get smaller), and go through in pieces of 4 MiB, so nothing is held
// whole. Sizes, offsets and counts past the classic limits use ZIP64 (PKWARE APPNOTE 4.3.14,
// 4.3.15 and 4.5.3), which the zip tools of every current system read. The pack zips
// (@renderly/packs) are another matter: small, compressed, read into memory.
//
// Nothing here trusts the file it reads: the directory, every local header and every offset is
// checked against the file's real size before a byte of content is read.

/** How much is read, checked and written at a time. */
export const PIECE = 4 * 1024 * 1024;

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const END64 = 0x06064b50;
const LOCATOR64 = 0x07064b50;
const U16 = 0xffff;
const U32 = 0xffffffff;
/** The most a directory may hold: far past any project, far under what would hurt. */
const MAX_ENTRIES = 100_000;
const MAX_DIRECTORY = 64 * 1024 * 1024;
/** 1980-01-01, the earliest date a zip can say: an archive does not tell when it was made. */
const DOS_DATE = (1 << 5) | 1;
/** UTF-8 names. */
const FLAGS = 0x0800;

/** Why a file is not an archive that can be read. */
export class ZipError extends Error {}

// --- CRC-32, eight bytes at a time ---

let table: Uint32Array | undefined;
/** Eight tables of 256, one after another. */
function crcTable(): Uint32Array {
  if (table) return table;
  const all = new Uint32Array(8 * 256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    all[n] = c;
  }
  for (let n = 256; n < all.length; n++) {
    const c = all[n - 256] as number;
    all[n] = (c >>> 8) ^ (all[c & 0xff] as number);
  }
  return (table = all);
}

/** The CRC-32 of `data` after what gave `crc` (0 to begin). */
export function crc32(data: Uint8Array, crc = 0): number {
  const t = crcTable();
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let c = ~crc;
  let i = 0;
  for (; i + 8 <= data.length; i += 8) {
    const a = c ^ view.getInt32(i, true);
    const b = view.getInt32(i + 4, true);
    c =
      (t[1792 + (a & 0xff)] as number) ^
      (t[1536 + ((a >>> 8) & 0xff)] as number) ^
      (t[1280 + ((a >>> 16) & 0xff)] as number) ^
      (t[1024 + (a >>> 24)] as number) ^
      (t[768 + (b & 0xff)] as number) ^
      (t[512 + ((b >>> 8) & 0xff)] as number) ^
      (t[256 + ((b >>> 16) & 0xff)] as number) ^
      (t[b >>> 24] as number);
  }
  for (; i < data.length; i++) c = (t[(c ^ (data[i] as number)) & 0xff] as number) ^ (c >>> 8);
  return ~c >>> 0;
}

// --- writing ---

/** Where an archive goes: bytes at a position (a FileSystemWritableFileStream takes these). */
export interface ZipSink {
  write(chunk: { type: "write"; position: number; data: Uint8Array<ArrayBuffer> }): Promise<void>;
}

interface Written {
  name: Uint8Array;
  crc: number;
  size: number;
  offset: number;
}

type Field = [2 | 4 | 8, number];

/** A header's fields one after another: [bytes, value], little-endian. */
function fields(...list: Field[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(list.reduce((sum, [size]) => sum + size, 0));
  const view = new DataView(bytes.buffer);
  let at = 0;
  for (const [size, value] of list) {
    if (size === 2) view.setUint16(at, value, true);
    else if (size === 4) view.setUint32(at, value, true);
    else view.setBigUint64(at, BigInt(value), true);
    at += size;
  }
  return bytes;
}

function join(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const encoder = new TextEncoder();

export class ZipWriter {
  private position = 0;
  private readonly entries: Written[] = [];

  /** `limit`: sizes and offsets from here up are written as ZIP64 (tests make it small). */
  constructor(
    private readonly sink: ZipSink,
    private readonly limit = U32,
  ) {}

  get bytes(): number {
    return this.position;
  }

  private async put(data: Uint8Array<ArrayBuffer>): Promise<void> {
    await this.sink.write({ type: "write", position: this.position, data });
    this.position += data.length;
  }

  private localHeader(entry: Written): Uint8Array<ArrayBuffer> {
    const big = entry.size >= this.limit;
    const size = big ? U32 : entry.size;
    return join(
      fields([4, LOCAL], [2, big ? 45 : 20], [2, FLAGS], [2, 0], [2, 0], [2, DOS_DATE]),
      fields([4, entry.crc], [4, size], [4, size], [2, entry.name.length], [2, big ? 20 : 0]),
      entry.name,
      ...(big ? [fields([2, 1], [2, 16], [8, entry.size], [8, entry.size])] : []),
    );
  }

  /**
   * Adds a file, read in pieces; `each` sees every piece on its way. The header is written again
   * with the checksum at the end. Throws when the file ends early (it changed while it was read).
   */
  async add(
    name: string,
    file: Blob,
    each?: (piece: Uint8Array<ArrayBuffer>) => Promise<void> | void,
  ): Promise<void> {
    const entry = { name: encoder.encode(name), crc: 0, size: file.size, offset: this.position };
    await this.put(this.localHeader(entry));
    for (let at = 0; at < file.size; at += PIECE) {
      const end = Math.min(file.size, at + PIECE);
      const piece = new Uint8Array(await file.slice(at, end).arrayBuffer());
      if (piece.length !== end - at) throw new Error(`"${name}" changed while it was being read`);
      entry.crc = crc32(piece, entry.crc);
      await each?.(piece);
      await this.put(piece);
    }
    const header = this.localHeader(entry);
    await this.sink.write({ type: "write", position: entry.offset, data: header });
    this.entries.push(entry);
  }

  private directoryEntry(entry: Written): Uint8Array<ArrayBuffer> {
    const bigSize = entry.size >= this.limit;
    const bigOffset = entry.offset >= this.limit;
    const extra: Field[] = [];
    if (bigSize) extra.push([8, entry.size], [8, entry.size]);
    if (bigOffset) extra.push([8, entry.offset]);
    const size = bigSize ? U32 : entry.size;
    const length = extra.length * 8;
    return join(
      fields([4, CENTRAL], [2, 45], [2, length ? 45 : 20], [2, FLAGS], [2, 0], [2, 0]),
      fields([2, DOS_DATE], [4, entry.crc], [4, size], [4, size], [2, entry.name.length]),
      fields([2, length ? length + 4 : 0], [2, 0], [2, 0], [2, 0], [4, 0]),
      fields([4, bigOffset ? U32 : entry.offset]),
      entry.name,
      ...(length ? [fields([2, 1], [2, length], ...extra)] : []),
    );
  }

  /** Writes the directory. The sink is closed by the caller. */
  async finish(): Promise<void> {
    const start = this.position;
    const directory = join(...this.entries.map((entry) => this.directoryEntry(entry)));
    await this.put(directory);
    const count = this.entries.length;
    const big = count >= U16 || start >= this.limit || directory.length >= this.limit;
    if (big) {
      const end64 = this.position;
      await this.put(
        join(
          fields([4, END64], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0], [8, count], [8, count]),
          fields([8, directory.length], [8, start]),
          fields([4, LOCATOR64], [4, 0], [8, end64], [4, 1]),
        ),
      );
    }
    const n = big ? U16 : count;
    await this.put(
      join(
        fields([4, END], [2, 0], [2, 0], [2, n], [2, n]),
        fields([4, big ? U32 : directory.length], [4, big ? U32 : start], [2, 0]),
      ),
    );
  }
}

// --- reading ---

export interface ZipEntry {
  readonly name: string;
  readonly size: number;
  readonly crc: number;
  /** Its content, not read yet. */
  readonly data: Blob;
}

const CUT = "The file is cut short or damaged";

async function view(file: Blob, from: number, length: number): Promise<DataView> {
  if (from < 0 || length < 0 || from + length > file.size) throw new ZipError(CUT);
  const buffer = await file.slice(from, from + length).arrayBuffer();
  if (buffer.byteLength !== length) throw new ZipError(CUT);
  return new DataView(buffer);
}

function u64(v: DataView, at: number): number {
  const value = v.getBigUint64(at, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipError(CUT);
  return Number(value);
}

/** Where the directory is, and how many files it lists, from the end of the file. */
async function findDirectory(
  file: Blob,
): Promise<{ start: number; length: number; count: number }> {
  const tailAt = Math.max(0, file.size - 22 - U16);
  const tail = await view(file, tailAt, file.size - tailAt);
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== END) end--;
  if (end < 0) {
    const zip = file.size >= 4 && (await view(file, 0, 4)).getUint32(0, true) === LOCAL;
    throw new ZipError(zip ? CUT : "It is not a project file");
  }
  const count = tail.getUint16(end + 10, true);
  const length = tail.getUint32(end + 12, true);
  const start = tail.getUint32(end + 16, true);
  if (count !== U16 && length !== U32 && start !== U32) return { start, length, count };
  const locator = await view(file, tailAt + end - 20, 20);
  if (locator.getUint32(0, true) !== LOCATOR64) throw new ZipError(CUT);
  const end64 = await view(file, u64(locator, 8), 56);
  if (end64.getUint32(0, true) !== END64) throw new ZipError(CUT);
  return { count: u64(end64, 32), length: u64(end64, 40), start: u64(end64, 48) };
}

/** Every file of an archive, checked but not read. Throws `ZipError` with a plain reason. */
export async function readZip(file: Blob): Promise<ZipEntry[]> {
  const { start, length, count } = await findDirectory(file);
  if (count > MAX_ENTRIES || length > MAX_DIRECTORY) throw new ZipError("It holds too many files");
  const directory = await view(file, start, length);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const found: { name: string; size: number; crc: number; offset: number }[] = [];
  for (let at = 0, i = 0; i < count; i++) {
    if (at + 46 > length || directory.getUint32(at, true) !== CENTRAL) throw new ZipError(CUT);
    const nameEnd = at + 46 + directory.getUint16(at + 28, true);
    const extraEnd = nameEnd + directory.getUint16(at + 30, true);
    const next = extraEnd + directory.getUint16(at + 32, true);
    if (next > length) throw new ZipError(CUT);
    if (directory.getUint16(at + 8, true) & 1) throw new ZipError("It is encrypted");
    if (directory.getUint16(at + 10, true) !== 0)
      throw new ZipError("Another program packed it again and compressed it");
    let name: string;
    try {
      name = decoder.decode(new Uint8Array(directory.buffer, at + 46, nameEnd - at - 46));
    } catch {
      throw new ZipError("It holds a file whose name cannot be read");
    }
    let packed = directory.getUint32(at + 20, true);
    let size = directory.getUint32(at + 24, true);
    let offset = directory.getUint32(at + 42, true);
    for (let e = nameEnd; e + 4 <= extraEnd;) {
      const end = e + 4 + directory.getUint16(e + 2, true);
      if (end > extraEnd) throw new ZipError(CUT);
      if (directory.getUint16(e, true) === 1) {
        // ZIP64: the values that did not fit, in this order.
        let v = e + 4;
        const big = (value: number) => {
          if (value !== U32) return value;
          if (v + 8 > end) throw new ZipError(CUT);
          v += 8;
          return u64(directory, v - 8);
        };
        size = big(size);
        packed = big(packed);
        offset = big(offset);
      }
      e = end;
    }
    if (packed !== size) throw new ZipError(CUT);
    found.push({ name, size, crc: directory.getUint32(at + 16, true), offset });
    at = next;
  }
  // Contents lie one after another before the directory and none overlaps another, so together
  // they are never more than the file itself (a "zip bomb" needs overlaps or compression).
  const entries: ZipEntry[] = [];
  let free = 0;
  for (const { name, size, crc, offset } of found.sort((a, b) => a.offset - b.offset)) {
    const local = await view(file, offset, 30);
    if (local.getUint32(0, true) !== LOCAL) throw new ZipError(CUT);
    // Both places must say the same name, or two programs could see two different files.
    const named = await view(file, offset + 30, local.getUint16(26, true));
    if (new TextDecoder().decode(named) !== name) throw new ZipError(CUT);
    const data = offset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
    if (offset < free || data + size > start) throw new ZipError(CUT);
    free = data + size;
    entries.push({ name, size, crc, data: file.slice(data, data + size) });
  }
  return entries;
}

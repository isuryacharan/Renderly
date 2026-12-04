// Font file formats (S4.2). The text engine reads sfnt (TrueType or OpenType); web fonts arrive
// as WOFF2 (the catalogue's servers) or WOFF, so both are unpacked here once, when a font is
// added, and the project keeps the sfnt bytes:
// - WOFF 1.0 (W3C): zlib-compressed tables, unpacked with the platform's DecompressionStream.
// - WOFF 2.0 (W3C): Brotli and transformed glyph tables, unpacked by Google's reference decoder
//   compiled to WebAssembly (`woff2-encoder`, MIT; loaded only when a WOFF2 file is unpacked).
// Font collections (.ttc) are refused.

export type FontFormat = "ttf" | "otf" | "woff" | "woff2" | "collection";

const tag = (bytes: Uint8Array, at: number) =>
  String.fromCharCode(bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0, bytes[at + 3] ?? 0);

/** The file's format from its first bytes, or null when it is not a font. */
export function fontFormat(bytes: Uint8Array): FontFormat | null {
  if (bytes.length < 12) return null;
  const head = tag(bytes, 0);
  if (head === "\0\x01\0\0" || head === "true") return "ttf";
  if (head === "OTTO") return "otf";
  if (head === "wOFF") return "woff";
  if (head === "wOF2") return "woff2";
  if (head === "ttcf") return "collection";
  return null;
}

/** The file name extension of sfnt bytes: "otf" for CFF outlines, else "ttf". */
export const sfntExtension = (sfnt: Uint8Array): "ttf" | "otf" =>
  fontFormat(sfnt) === "otf" ? "otf" : "ttf";

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** WOFF 1.0 to sfnt: tables decompressed, laid out again with the WOFF's directory. */
async function unwoff(bytes: Uint8Array): Promise<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flavor = view.getUint32(4);
  const numTables = view.getUint16(12);
  const totalSfntSize = view.getUint32(16);
  const tables: { tag: number; checksum: number; data: Uint8Array }[] = [];
  for (let i = 0; i < numTables; i++) {
    const at = 44 + i * 20;
    const offset = view.getUint32(at + 4);
    const compLength = view.getUint32(at + 8);
    const origLength = view.getUint32(at + 12);
    if (offset + compLength > bytes.length) throw new Error("The WOFF file is cut short");
    const raw = bytes.subarray(offset, offset + compLength);
    const data = compLength < origLength ? await inflate(raw) : raw;
    if (data.length !== origLength) throw new Error("A WOFF table did not unpack to its size");
    tables.push({ tag: view.getUint32(at), checksum: view.getUint32(at + 16), data });
  }
  const out = new Uint8Array(Math.max(totalSfntSize, 12 + 16 * numTables));
  const o = new DataView(out.buffer);
  o.setUint32(0, flavor);
  o.setUint16(4, numTables);
  let pow = 1;
  let log = 0;
  while (pow * 2 <= numTables) {
    pow *= 2;
    log++;
  }
  o.setUint16(6, pow * 16);
  o.setUint16(8, log);
  o.setUint16(10, numTables * 16 - pow * 16);
  let offset = 12 + 16 * numTables;
  tables.forEach((table, i) => {
    const at = 12 + i * 16;
    o.setUint32(at, table.tag);
    o.setUint32(at + 4, table.checksum);
    o.setUint32(at + 8, offset);
    o.setUint32(at + 12, table.data.length);
    out.set(table.data, offset);
    offset += (table.data.length + 3) & ~3;
  });
  return out.subarray(0, Math.max(offset, 12));
}

/** sfnt bytes from a font file of any supported format; throws with a reason otherwise. */
export async function toSfnt(bytes: Uint8Array): Promise<Uint8Array> {
  switch (fontFormat(bytes)) {
    case "ttf":
    case "otf":
      return bytes;
    case "woff":
      return unwoff(bytes);
    case "woff2": {
      const { default: decompress } = await import("woff2-encoder/decompress");
      return new Uint8Array(await decompress(bytes));
    }
    case "collection":
      throw new Error("Font collections (.ttc) are not supported: add the font's own file");
    default:
      throw new Error("This is not a font file (TrueType, OpenType, WOFF or WOFF2)");
  }
}

/** What a font file says about itself. */
export interface FontInfo {
  family: string;
  subfamily: string;
  weight: number;
  italic: boolean;
  axes: { tag: string; min: number; max: number; default: number }[];
}

/** Reads the name, OS/2, head and fvar tables of sfnt bytes. */
export function readFontInfo(sfnt: Uint8Array): FontInfo {
  const view = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
  const numTables = view.getUint16(4);
  const tables = new Map<string, { offset: number; length: number }>();
  for (let i = 0; i < numTables; i++) {
    const at = 12 + i * 16;
    if (at + 16 > sfnt.length) break;
    tables.set(tag(sfnt, at), { offset: view.getUint32(at + 8), length: view.getUint32(at + 12) });
  }
  const names = new Map<number, string>();
  const name = tables.get("name");
  if (name) {
    const count = view.getUint16(name.offset + 2);
    const strings = name.offset + view.getUint16(name.offset + 4);
    const found = new Map<number, { score: number; text: string }>();
    for (let i = 0; i < count; i++) {
      const at = name.offset + 6 + i * 12;
      const platform = view.getUint16(at);
      const encoding = view.getUint16(at + 2);
      const language = view.getUint16(at + 4);
      const id = view.getUint16(at + 6);
      const length = view.getUint16(at + 8);
      const start = strings + view.getUint16(at + 10);
      if (start + length > sfnt.length) continue;
      let text = "";
      let score = 0;
      if (platform === 3 || platform === 0) {
        for (let c = 0; c + 1 < length; c += 2)
          text += String.fromCharCode(view.getUint16(start + c));
        score = platform === 3 && language === 0x409 ? 3 : 2;
      } else if (platform === 1 && encoding === 0) {
        for (let c = 0; c < length; c++) text += String.fromCharCode(sfnt[start + c] ?? 0);
        score = 1;
      }
      if (score > (found.get(id)?.score ?? 0)) found.set(id, { score, text });
    }
    for (const [id, { text }] of found) names.set(id, text);
  }
  const os2 = tables.get("OS/2");
  const head = tables.get("head");
  const weight = os2 && os2.length >= 6 ? view.getUint16(os2.offset + 4) : 400;
  const italic =
    os2 && os2.length >= 64
      ? (view.getUint16(os2.offset + 62) & 1) === 1
      : head
        ? (view.getUint16(head.offset + 44) & 2) === 2
        : false;
  const axes: FontInfo["axes"] = [];
  const fvar = tables.get("fvar");
  if (fvar) {
    const axesOffset = fvar.offset + view.getUint16(fvar.offset + 4);
    const count = view.getUint16(fvar.offset + 8);
    const size = view.getUint16(fvar.offset + 10);
    const fixed = (at: number) => view.getInt32(at) / 65536;
    for (let i = 0; i < count; i++) {
      const at = axesOffset + i * size;
      axes.push({
        tag: tag(sfnt, at),
        min: fixed(at + 4),
        default: fixed(at + 8),
        max: fixed(at + 12),
      });
    }
  }
  return {
    family: (names.get(16) || names.get(1) || "").trim(),
    subfamily: (names.get(17) || names.get(2) || "").trim(),
    weight: Math.min(1000, Math.max(1, weight || 400)),
    italic,
    axes,
  };
}

/** "sha256-<hex>" of the bytes, the form a project records with each font file. */
export async function fontHash(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>),
  );
  return `sha256-${[...digest].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

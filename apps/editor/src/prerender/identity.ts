// Names for the contents pictures are drawn from (LUTs, fonts, pictures, packs), for the keys of
// prerendered ranges (decision 0055): what is in them, not what they are called.

import { stableHash } from "@renderly/core";
import {
  captionStyleFromItem,
  type CaptionStyleItemData,
  type PictureContent,
} from "@renderly/engine";
import type { ExportSnapshot } from "../export/snapshot";

/** Hashes of byte arrays, worked out off the main thread and kept as long as the array lives. */
export class ByteNames {
  private readonly names = new WeakMap<object, string | null>();

  /** `onReady`: a name asked for and not known then is known now. */
  constructor(private readonly onReady: () => void) {}

  /** The name of `bytes`, or null while it is being worked out. */
  of(bytes: Uint8Array | Float32Array): string | null {
    const known = this.names.get(bytes);
    if (known !== undefined) return known;
    this.names.set(bytes, null);
    void crypto.subtle.digest("SHA-256", bytes as BufferSource).then((digest) => {
      const name = [...new Uint8Array(digest).slice(0, 16)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      this.names.set(bytes, name);
      this.onReady();
    });
    return null;
  }
}

/** Several names as one: null while any is unknown. */
const all = (names: readonly (string | null)[]): string | null =>
  names.includes(null) ? null : names.join(",");

/**
 * What names the contents of `snap`, the very objects its pictures would be drawn from, and one
 * name for all of them (`stamp`). `mediaOf` names the file behind each source.
 */
export function contentOf(
  snap: ExportSnapshot,
  bytes: ByteNames,
  mediaOf: (file: File) => string | null,
  /** The model that finds people, or null while it is not here (S11.1). */
  persons: string | null = null,
): { content: PictureContent; stamp: string } {
  const media = snap.files.map(mediaOf);
  const luts = new Map(
    Object.entries(snap.luts).map(([id, lut]) => {
      const name = bytes.of(lut.data);
      return [id, name && `${lut.size}:${name}`] as const;
    }),
  );
  const stickers = new Map(
    Object.entries(snap.stickers).map(([key, s]) => {
      const name = bytes.of(s.bytes);
      return [key, name && `${s.kind}:${s.mime}:${s.loop}:${name}`] as const;
    }),
  );
  // An image clip's picture is its file, which its fingerprint names like any source's.
  for (const [key, image] of Object.entries(snap.images))
    stickers.set(key, mediaOf(image.file as File));
  const pictures = new Map(
    Object.entries(snap.backgroundImages).map(([file, image]) => [file, bytes.of(image.bytes)]),
  );
  const fonts = snap.fonts.map((font) => {
    const files = all(font.files.map((f) => bytes.of(f.bytes)));
    return files === null ? null : `${stableHash(font.key)}:${files}`;
  });
  const fontNames = fonts.includes(null) ? null : stableHash(fonts);
  // Only the copy a project pins runs; another one is drawn as if the item were not there.
  const pinned = (found: { hash: string } | undefined, hash: string) =>
    found && (hash === "" || found.hash === hash) ? found.hash || "app" : null;
  const styles = new Map<object, ReturnType<typeof captionStyleFromItem>>();
  return {
    content: {
      media: (index) => media[index] ?? null,
      lut: (id) => luts.get(id) ?? null,
      effect: (key, hash) => pinned(snap.effects[key], hash),
      sticker: (key) => stickers.get(key) ?? null,
      textItem: (key, hash) => pinned(snap.textItems[key], hash),
      captionStyle: (key, hash) => {
        const item = snap.textItems[key];
        if (item?.type !== "captionStyle" || !pinned(item, hash)) return undefined;
        const def = item.def as CaptionStyleItemData;
        let style = styles.get(def);
        if (!style) styles.set(def, (style = captionStyleFromItem(def)));
        return style;
      },
      fonts: () => fontNames,
      persons: () => persons,
      readsPersons: (key) => snap.effects[key]?.item.inputs.includes("personMask") ?? false,
      picture: (file) => pictures.get(file) ?? null,
    },
    stamp: stableHash([
      [...luts],
      [...stickers],
      [...pictures],
      fontNames,
      persons,
      Object.entries(snap.effects).map(([key, item]) => [key, item.hash]),
      Object.entries(snap.textItems).map(([key, item]) => [key, item.hash]),
    ]),
  };
}

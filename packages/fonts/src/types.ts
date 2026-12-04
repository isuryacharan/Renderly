// What the text engine asks of fonts (S4.1 defines the same shape in packages/text/src/fonts.ts;
// the two are unified at integration). Bytes are sfnt: TrueType or OpenType, never WOFF.

/** A font as text asks for it: a family in a weight and slant, and variable axes' values. */
export interface FontKey {
  family: string;
  weight: number;
  italic: boolean;
  axes?: Readonly<Record<string, number>>;
}

/** Gives the text engine sfnt bytes (TTF/OTF) for a key, or null when it has none. */
export interface FontProvider {
  load(key: FontKey): Promise<Uint8Array | null>;
}

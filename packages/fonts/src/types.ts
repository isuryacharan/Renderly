// What the text engine asks of fonts. `FontKey` and `FontProvider` are defined once, by the text
// engine (packages/text/src/fonts.ts), and re-exported here for the loader's users. Bytes are
// sfnt: TrueType or OpenType, never WOFF.

export type { FontKey, FontProvider } from "@renderly/text";

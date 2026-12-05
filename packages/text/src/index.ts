// @renderly/text: shaping, layout, glyph rasterisation and atlases. No DOM: runs in workers and
// tests. The GPU glyph renderer is `@renderly/text/gpu`.

export * from "./fonts";
export { FontLibrary, LoadedFont, loadHarfBuzz, type GlyphBox, type PathCommand } from "./font";
export { Shaper, UNSAFE_TO_BREAK, type ShapedGlyphs, type ShapeRequest } from "./shape";
export * from "./layout";
export { bidiParagraph, visualOrder, type Direction } from "./unicode/bidi";
export {
  graphemes,
  lineBreaks,
  words,
  type BreakOpportunity,
  type Segmentation,
} from "./unicode/segments";
export { isEmojiCluster, resolveScripts, scriptOf } from "./unicode/script";
export * from "./raster";
export * from "./sdf";
export * from "./atlas";
export * from "./instances";
export { TextEngine } from "./engine";
export * from "./caret";

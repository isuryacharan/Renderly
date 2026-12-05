# 0012. Text engine: HarfBuzz shaping, our own layout, bitmap and distance-field glyph atlases

- Status: Proposed
- Date: 2026-12-05
- Slice: S4.1 (text engine prototype)

## Context

Titles and captions must look the same in preview and export (AGENTS.md rule 5), render in
the render and export workers, animate one character, word or line at a time, and cover every
script the app's users write: right-to-left text, Indic conjuncts and Thai. Browser canvas text
can't do all of this. It returns no glyph positions or clusters, its shaping and fallback differ
between browsers and versions, and it can't run where there is no font loaded through
`FontFace`. The prototype had to answer four questions: whether our own shaping and layout match
the browser, which atlas to use, what it costs, and whether browser-rendered text should stay as
a fallback.

All measurements below come from `pnpm test:text` (`scripts/text-e2e.mjs`, page
`apps/spike/text.html`) on Windows 11 with an RTX 5060 in headless Edge (ANGLE D3D11). The
comparison numbers are the same in headless Chrome and with SwiftShader.

## Options

Shaping:

1. **HarfBuzz compiled to WASM (harfbuzzjs, MIT; HarfBuzz is "Old MIT").** It is the reference
   implementation of OpenType shaping for every script. It adds 444 kB of WASM, loaded on
   first use.
2. **A shaper written in JavaScript.** Complex scripts (USE, Indic and Arabic joining with
   `mark`/`mkmk`) are years of work, so this was rejected.
3. **Browser canvas text with `measureText`.** It gives no glyph ids and no clusters, so it can't
   drive per-glyph animation or carets. This was rejected.

Glyph atlas:

1. **A bitmap atlas per size.** Each glyph is rasterised with exact area coverage at the size it
   is drawn, at one of 4 subpixel x positions. It is sharp at small sizes. Its cost grows with
   size times the number of sizes, and scaling it during an animation blurs or shimmers the text.
2. **A single-channel distance field (SDF).** One field per glyph at 48 px/em with a spread of
   6 px, used at every size. It scales and rotates freely. Small text is soft and large corners
   are rounded.
3. **A multi-channel distance field (MSDF).** It keeps sharp corners at large sizes, but it needs
   edge colouring and error correction (Chlumský's thesis), which is more work than this
   prototype could take on. It is left for later.
4. **Outlines drawn on the GPU (Loop-Blinn or Slug style).** These are exact at every size, but
   they need a heavier shader and per-glyph curve data. It is left for later.

## Decision

- **Shaping:** HarfBuzz through harfbuzzjs. Shaping runs at font units, so a shaped run is
  reused at every size. A window of ±16 UTF-16 units keeps the context around a run, and the
  cache is an LRU of 2,048 runs. A line break at a glyph HarfBuzz marks `UNSAFE_TO_BREAK` is
  shaped again.
- **Unicode:**
  - Bidi levels come from bidi-js (UAX #9, MIT); we apply L1 and L2 ourselves.
  - Line breaks come from linebreak (UAX #14, MIT). It treats complex-context characters (class
    SA) as alphabetic, so in Thai, Lao, Khmer, Myanmar, Tai Tham and Tai Viet we add the word
    boundaries from `Intl.Segmenter` as dictionary breaks.
  - Graphemes and words come from `Intl.Segmenter`.
  - Scripts come from `\p{Script=…}`. Common and inherited characters take the script of their
    neighbours, and paired brackets match.
- **Layout:** our own code (`packages/text/src/layout.ts`).
  - The input is style runs plus a box: auto-size, or a fixed width with wrapping.
  - Line breaking is greedy. A word wider than the box breaks between grapheme clusters.
  - Alignment can be start, end, left, right or centre. Letter spacing is not added inside
    cursive scripts.
  - The output is lines → runs → glyphs. Each glyph carries its source UTF-16 range, grapheme,
    word, line, bidi level and font.
- **CJK kerning:** kerning is off by default for Han, Hiragana, Katakana, Bopomofo and Hangul
  (`kern: 0`). The browser does the same; with kerning on, the CJK string came out 1.4 px
  narrower than the browser's.
- **Atlases:** both are built behind one interface (`GlyphAtlas`, mode `bitmap` or `sdf`), and
  the renderer draws either in the same pass.
  - The SDF is the default for animated text, because one field per glyph serves every size and
    transform.
  - The bitmap atlas is for static text below about 24 px, where the SDF is visibly soft.
  - Above about 150 px the choice should move to the bitmap atlas at the drawn size, or to MSDF
    when it exists, because the SDF rounds corners.
  - The compositor will make this choice per text clip from its size and whether it animates.
    That wiring is not done in this slice.
- **Atlas memory:**
  - Atlases are square pages (1024² by default). Mask pages are R8 and colour pages are RGBA8
    premultiplied, packed in shelves.
  - Pages are reserved through a `MemoryAccount` (`reserve`/`release`). The engine's GPU budget
    has this shape, so atlas pages count against the same 1.5 GB ceiling.
  - When the ceiling or the page limit is reached, the least recently used page that holds no
    glyph drawn this frame is evicted.
  - When every page holds glyphs of the current frame, the atlas is reset once and the frame's
    glyphs are placed again.
- **Colour emoji:**
  - Noto Color Emoji in the font catalogue is COLRv1. harfbuzzjs exposes no paint callbacks for
    COLR, so colour glyphs are rasterised by the browser instead. The font's own bytes are
    registered as a `FontFace`, the cluster is drawn with `fillText` on an `OffscreenCanvas`
    (available in workers), and the result is uploaded premultiplied into a colour page. Sizes
    are rounded up to buckets from 16 to 256 px.
  - The trade-off: colour glyphs depend on the browser's COLRv1 support (Chrome and Edge have
    it), and they are bitmaps, so very large emoji are upscaled from 256 px.
  - Painting COLRv1 ourselves through HarfBuzz's paint API is the follow-up. It needs a
    harfbuzzjs build that exports `hb_font_paint_glyph`.
- **Renderer:** `@renderly/text/gpu`, built with three.js.
  - All glyphs go in one instanced draw. Atlas pages are `DataArrayTexture` layers, and glyphs
    use premultiplied blending into any target (the tests use half-float).
  - Each glyph has instance data: a 2 × 2 transform about its own centre, a translation, an
    opacity and a colour. A text animation writes only this array.
  - SDF edges are anti-aliased over one screen pixel using the field's screen-space gradient.
- **Browser-rendered text:** not kept as a render path. Keeping it would be a second, different
  render path for the same clip (rule 5), and its output depends on the browser version. The
  browser is used for two things only: COLRv1 emoji, as above, and the reference in tests.

## Consequences

Comparison with the browser's own canvas text (Noto fonts, 48 px, same chain):

- The strings were Latin (kerning, ligatures), Arabic (joining, lam-alef, digits), Hebrew with
  points, Devanagari conjuncts, Tamil, Thai stacked marks, CJK, emoji (ZWJ sequences,
  modifiers, flags) and mixed bidi.
- **Widths** match to 0.01 px in all nine cases, in both modes. **Ink boxes** are within 1 px.
- **Pixels:** the browser composites text coverage in linear light, so its edges follow the
  sRGB curve. For the comparison only, our coverage is converted the same way.
- **Tolerance:** after two 3 × 3 blurs, a pixel more than 32 steps off counts as an outlier, and
  a case passes with at most 2% of inked pixels as outliers.
  - Bitmap: mean 7.8-9.7 steps, outliers 0-0.85% (emoji 0.85%), largest blurred difference
    30-40.
  - SDF: mean 7.8-12.4, outliers 0.12-0.86%.
  - The tolerance is justified by the fact that the remaining differences are anti-aliasing,
    not placement. One glyph moved by 2 px already fails it: 2.3% off for Latin, 4.8% for
    Devanagari.
- **Negative controls:** right-to-left text drawn in reverse fails by 46-84%, and unshaped text
  (no joining, conjuncts or marks) fails by 5.5-93%.
- **Not handled:** the browser trims adjacent CJK punctuation (`text-spacing-trim`); we do not.
  The test string avoids adjacent punctuation.

Atlas quality, in 8-bit steps against exact area coverage at exact positions:

| Size | Bitmap | SDF |
|---|---|---|
| 12 px | mean 10.6, max 32 (positions rounded to 1/4 px) | mean 20.1, max 110 (soft) |
| 48 px | mean 4.7 | mean 2.5 |
| 400 px | mean 0.36, max 13 | mean 2.9, max 255 at corners (rounded) |

- At its own quantised positions, the bitmap atlas draws exactly what was rasterised: mean 0,
  max 1.
- **Memory per glyph:**
  - Bitmap: 131 texels at 12 px, 1,044 at 48 px and 65,625 at 400 px.
  - SDF: about 2,000 texels at every size.
- **Rasterising time:** 4 glyphs at 400 px take 11-14 ms as bitmaps and 0.8 ms as distance
  fields.
- **Eviction:** a 256² atlas limited to 3 pages drew 24 layouts of different kanji with the same
  pixels as an unlimited atlas. It evicted 3 pages, reset twice and dropped no glyphs. Accounted
  memory peaked exactly at the 196,608-byte ceiling and was 0 after `dispose`.

Speed:

- **Layout of 2,025 Latin glyphs (18 lines):** cold 1.12-1.19 ms median, warm 0.59-0.71 ms.
- **Layout of 2,310 glyphs in six scripts:** cold 1.5-1.6 ms median (p95 up to 3.1), warm
  1.27-1.5 ms.
- **Animation:** with 1,620 drawn glyphs all animating (position, rotation, scale, opacity,
  colour) into a 1920 × 1080 half-float target, Edge ran at 129.9 fps, the display rate. Of 600
  frames, none was over 20 ms. CPU per frame was 0.25 ms to animate and 0.05-0.12 ms to draw.
  GPU time was 0.02-0.3 ms (p95), measured with `EXT_disjoint_timer_query`.

CI:

- `pnpm test:text --software` passes every comparison, control, atlas and eviction check with
  SwiftShader, and the numbers match the GPU run.
- With SwiftShader, the animation runs at about 20 fps (about 23 ms per frame on the GPU side),
  so speed is logged but not gated under `--software`.
- Two things depend on the machine. The browser reference comes from the browser's own font
  rasteriser, which could change with a browser update. The fonts are pinned to a google/fonts
  commit and checked by SHA-256.
- `scripts/fetch-fonts.mjs` downloads 38 MB, which is cached in `.cache/fonts`.

What stays open:

- Wiring text clips into the timeline, the schema and the compositor (S4.2 and later).
- MSDF or GPU outlines for large text.
- Painting COLRv1 ourselves.
- Vertical text.
- Justification.
- Hyphenation.
- CJK punctuation trimming.
- Font loading from the Google Fonts catalogue, and storing fonts in the project.
- Using `nominalGlyph` to skip fonts in the chain faster.

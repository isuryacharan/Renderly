# 0014. The text model: style runs, keyed styles and staggered animators

- Status: Proposed
- Date: 2026-12-05
- Slice: S4.3 (text clips and styling), S4.5 (text animators), core data only

## Context

Text clips need rich styling (a word in another colour or weight), keyframes on style values,
and animations that move letters, words or lines one after another. The model must stay plain
data in `packages/core` (no DOM, no fonts, no layout), go through the one command API, and keep
"every effect is a pure function of time". Layout (shaping, line breaking, bidirectional order)
belongs to the text engine (S4.1), which does not exist yet, so the core must describe text
without knowing where glyphs land.

## Options

1. **One style per clip.** Simple, but a word in another colour needs a second clip.
2. **Style runs over a base style** (chosen). The clip has a full base style; runs hold partial
   overrides over UTF-16 ranges.
3. **A tree of styled spans** (like HTML). More general, but edits must keep a tree valid, and
   nothing in the product needs nesting.

For animators:

1. **Per-glyph keyframes stored in the project.** Exact, but they change with every edit of the
   text and make a project large.
2. **A selector with offset, shape and smoothness** over a moving range. Powerful but hard to
   explain and to validate.
3. **A stagger** (chosen): a unit (character, word, line, all), an order (forward, backward,
   centre, edges, random with a seed), the share of the slot it runs in (`start`, `end`) and a
   `spread` from together (0) to one after another (1); each unit runs keyed properties over its
   own progress, with named or Bézier easing. Overshoot comes from the keys' easing.

## Decision

- **Component `text`** (schema version 13) on a clip with no source on a text track: `content`
  (up to 10,000 UTF-16 units), a full `style`, `runs` of `{start, end, style}` (sorted, not
  overlapping, not empty, no override equal to the base, never splitting a surrogate pair),
  `boxMode` (`auto`, or `fixed` with `width` for wrapping).
- **Units.** Offsets are UTF-16 code units. Lengths are style units of 1/1080 of the frame's
  shorter side, so a style looks the same at any output size. Letter spacing is in em, line
  spacing a multiple of the size. Colours are lowercase `#rrggbb` or `#rrggbbaa`.
- **Style.** Font `{family, weight, italic, axes?}` (default Geist 400), size, letter and line
  spacing, alignment, case, fill (solid, linear or radial gradient), up to eight strokes
  (outside, centre, inside), shadow, glow and a background box. Runs override objects field by
  field; lists (strokes, gradient stops) are replaced whole. Alignment and line spacing are
  per text, not per run.
- **Keys and runs.** Keys live on the text component under `style.<path>`
  (`style.size`, `style.strokes.0.width`), reached by `keyframe.*` and `component.setMany` through
  dotted field paths. A keyed value applies to the whole text and **wins over run overrides** of
  the same path: animation is something the person asked for at that time, a run is static.
  `text.setStyle` without a range sets a keyed path's value at the given time (refused without
  one) and strips that path from runs.
- **Edits.** `text.setContent` takes the new text or an edit; runs are moved through the
  common prefix and suffix. Inserted text takes the style of the first replaced unit; with
  nothing replaced, of the unit before; at the very start, of the unit after. Grapheme clusters
  take the style of their first unit (the renderer's job).
- **Animations.** Component `textAnimation` with slots `in`, `out`, `loop`, each `{duration}` plus
  either inline `animators` or a pinned pack item (`pack`, `item`, `version`; the pack pinned with
  its hash unless `builtin.`). `in` runs over the clip's first `duration`, `out` over its last
  (both shrink in proportion when together longer than the clip), `loop` over the whole clip,
  cycling every `duration`. A split keeps `in` on the left half and `out` on the right.
- **Evaluation.** Text tracks lower to text layers. `frameAt` gives a `FrameText` (content,
  resolved style spans, line settings, the style unit in pixels and the running animations with
  their progress); the frame hash covers it. `textGlyphStates(units, active, resolve?)` turns the
  laid-out units (given by the caller) into a matrix, opacity, colour mixes and blur per glyph,
  as a pure function of progress. Units are ordered in logical (reading) order, so right-to-left
  text animates from its first letter read.
- **Pack item type `textAnimation`** with the same animator schema, duplicated in
  `packages/packs` (as the animation preset was), a JSON Schema and a CLI template.

## Consequences

- Text clips are ordinary clips for moves, trims, splits, paste and delete. They have no source,
  so no trim limit, and no speed (`clip.speed` leaves them alone, as it does freeze frames).
- Layout-dependent transforms (title case per language, grapheme clusters, bidirectional runs,
  line breaking) are left to the text engine, which must give `textGlyphStates` its units.
- Run maintenance is checked against a per-character model under 1,500 random edit sequences;
  evaluation costs about 1.8 ms per frame for 2,000 glyphs and three animators on this machine,
  which may need caching per unit when long captions animate.
- The animator schema exists twice (core and packs); a change to one needs the other.

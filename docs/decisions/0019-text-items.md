# 0019. Text items from packs: delivered by item key, a starter pack, colour emoji from the browser

- Status: Proposed
- Date: 2026-12-05
- Slice: S4.5 (text animations), with colour glyphs left over from S4.3

## Context

Text clips name pack items in their animation slots (`textAnimation`, S4.5), and caption styles
(`captionStyle`, S4.8) will do the same. The renderer runs in workers that read no files and no
network (decision 0018), so the items must be handed to it, in preview, scrub, export and golden
frames alike, and a project that pins a pack must run only the copy it pinned (S3.5). The app
also needed its own set of text animations, a picker that shows them, and emoji, which decision
0018 left undrawn.

## Options

- **Delivery.** Resolve items inside the renderer from pack files sent to it (one more pack
  runtime), or hand it each item's definition by key, as effects are handed theirs (the editor
  already loads and pins packs).
- **Hover preview of a text animation.** Loop the animation on wall-clock time in the renderer
  (a time source outside the frame graph), or show one fixed moment of it through the existing
  hover override, with the picker's own looping WebM preview beside the option.
- **Colour glyphs.** Rasterise COLR and bitmap colour fonts ourselves (a second rasteriser for
  paint graphs), or let the browser draw the cluster with the same font bytes on an
  OffscreenCanvas (decision 0012) and keep the picture in a colour atlas.

## Decision

- **Text items by key.** A text-related item reaches the renderer as
  `TextItemData { type, hash, def }` under its item key (`pack/item@version`):
  `Compositor.setTextItem(key, data)`, the `text-item` message (`Preview.setTextItem`),
  `ExportSettings.textItems` and `GoldenOptions.textItems`. `textItemsOf(pack, hash)` makes the
  map from a loaded pack; `TEXT_ITEM_TYPES` lists the types. `TextLayouts.item(key, type, hash)`
  returns a definition only when its type matches and its hash is the pinned one ("" for the
  app's own packs, which are never pinned). An item not given, of another type or another copy
  draws the text without it. The editor's item library sends every text item it has; an export
  carries them in its snapshot when the sequence has text.
- **`builtin.text`** (`packs/builtin/text/`): fade, slide, pop, typewriter, wave, blur and
  bounce as in, out and loop items (20), served through the catalogue with previews like the
  other built-in packs.
- **Hover preview.** Highlighting a pack item in an animation slot's picker overrides that slot
  on the first selected clip through `PreviewOverride.text`, at a fixed moment (40% into an in,
  40% from the end of an out, a quarter into a loop's cycle), while the playhead is on the clip.
  No command is sent; export never sees the override. The option plays its WebM preview.
- **Colour glyphs.** `TextLayouts` registers a layout's colour fonts with the browser before the
  text draws (it waits once, so the first frame already has its emoji) and gives the scene's
  atlases the canvas rasteriser. The pictures sit in a bitmap colour atlas (RGBA, two 1024
  pages); `textScene` draws them in a colour pass over the rest of the text, bilinear inside
  their entry. The CPU reference reads the same atlas bytes.
- **Packs without effects are kept.** The effect library keeps every installed pack in the pack
  cache, not only those with effects, so a project that pins a text animation of a hand-installed
  pack finds it and copies it into its folder.

## Consequences

- Caption styles (S4.8) reuse the delivery: add `captionStyle` to `TEXT_ITEM_TYPES`
  (or call `setItem` with that type) and read it with `layouts.item(key, "captionStyle", hash)`.
- Colour glyphs come from the browser's rasteriser: the same in preview and export (same
  browser), possibly different between browsers. Golden frames compare the GPU with the CPU
  reference reading the same bytes, so they check the placement, sampling and blending of the
  pictures, not the browser's drawing of the emoji; both GPU and SwiftShader are within 1 step.
- Emoji follow the animators' matrix and opacity; strokes, shadow, glow and blur ignore them.
  Workers without `OffscreenCanvas` or `FontFace` (unit tests) skip colour glyphs as before.
- The hover preview shows a still moment, not the motion, on the picture; the motion plays in
  the picker's preview.
- Two copies of the same pack version in one browser: the item library keeps the last one
  installed, and the renderer then draws a project pinned to the other without the animation.
- Measurements: every `builtin.text` item passes the determinism check (frame 12 cold equals
  frame 12 after 0-11, and animates) on the GPU and on SwiftShader; `pnpm test:app --only "text
  animations"` checks the hover (0 revisions), the inspector apply, right-to-left typewriter,
  slide and wave and emoji (export equals preview, max 0) and a pinned pack offline.

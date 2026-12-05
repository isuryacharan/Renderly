# 0018. Text rendering: distance-field passes placed in the frame, drawn the same on the CPU

- Status: Proposed
- Date: 2026-12-05
- Slices: S4.3 (text clips drawn by the engine), with S4.5's per-glyph animation states

## Context

Text clips (decision 0014) must be drawn by the engine in the render worker, the export worker
and the golden frames through the one frame graph (rule 5), with every style layer of the text
model: a solid or gradient fill, up to eight strokes (outside, centre, inside), a shadow, a glow
and a background box, over rich runs in several fonts and scripts, and per-glyph animation
(position, scale, rotation, opacity, colour mixes, boxes, blur) as a pure function of time
(rule 4). After that the text is a clip like any other: transform, opacity, blend mode, pack
effects and mask. Workers have no DOM and no network for fonts, and an export must not depend on
what the preview happened to load. Text must stay sharp under the clip's scale and turn.

## Options

- **Where the clip transform applies.** Draw the text in its own picture and map that picture
  through the transform like a decoded frame (blurry when scaled up, a large picture for a small
  title), or draw the glyphs straight into the frame with the transform in each glyph's matrix
  (sharp at any scale; the picture is then output-sized and goes through the compositor's
  "processed" path that clips with effects already take).
- **Glyph pictures.** Bitmaps rasterised per size (exact at one size, a new raster for every size
  an animation passes through) or signed distance fields (one field per glyph per size class
  serves every size, turn and stroke width; corners of strokes are round).
- **How the CPU reference checks it.** Rasterise the outlines on the CPU independently (a second
  text renderer to keep in step) or draw the same scene the GPU draws from the same fields (it
  checks coverage, colours, gradients, blending, blur and placement, not the outline itself,
  which the text engine's own tests check).

## Decision

- **Placed in the frame.** `textView` maps layout pixels to output pixels: the laid-out block's
  centre at the layer's centre (the transform's position is the block's centre), then the clip's
  scale, mirroring, rotation and anchor as the compositor maps a picture. Each shape's matrix is
  that view times the glyph's animation matrix. The output-sized text picture then goes through
  the clip's pack effects, mask, opacity and blend mode. Crop does not apply to text. The
  on-canvas editor (agent F) places text the same way.
- **One layout input** (`textInput` in `packages/engine/src/text-scene.ts`, exported): one style
  run per span, in output pixels (`scale` = the frame's shorter side / 1080; pass 1 for style
  units), the case applied character by character without changing the length (`applyCase`), so
  layout offsets are content offsets; `justify` set from the start; a fixed box's width; and the
  line height as the text model says it, a multiple of the largest font size on the line (new
  `TextInput.lineHeight` in `@renderly/text`; the engine's older `lineSpacing` is a multiple of
  the font's natural height and never goes below 1, so converting 1.2 through it gives lines
  about 1.36 em tall in Noto Sans).
- **A scene of passes** (`textScene`), pure and shared by the GPU and the reference, drawn
  bottom first: boxes (the text's own, per block or per line; a run's own where it differs;
  animators' boxes behind their glyphs), shadows (grouped by offset and blur), glows (by radius),
  outside strokes in their order (the first under the others), the fill, then centre and inside
  strokes in their order (an inside stroke under the fill would be hidden). Each pass is the
  union of its shapes (per-channel maximum, so overlapping glyphs do not darken), blurred when it
  is a shadow or glow (separable Gaussian, sigma half the blur in style units, drawn at 1/2, 1/4
  or 1/8 size when sigma passes 12 pixels), and laid over the text picture with premultiplied
  "over".
- **Distance fields.** `GlyphAtlas` in sdf mode, in classes of field size 32, 64 or 128 pixels
  per em (the smallest at least the drawn size) and spread 4 to 32 (enough to reach the widest
  outside stroke plus blur). A shape's coverage is a one-pixel ramp around a distance threshold
  (`quadCoverage`): fill at 0, an outside stroke of width w out to -w, centre ±w/2, inside 0 to
  w; an animator's blur widens the ramp. Gradients are 256-entry premultiplied ramps over the
  text block (linear: the angle clockwise from left to right; radial: from the centre to a
  corner).
- **Exact on any GPU.** The fragment shader works out its layout position from its own pixel
  centre (`gl_FragCoord`) through the inverse matrix, and reads the field with `texelFetch` in
  texels counted from the glyph's entry, interpolated in the shader. Interpolated texture
  coordinates were up to 10 steps off on SwiftShader and made a frame depend on where earlier
  frames had put glyphs in the atlas (the determinism check failed there).
- **Fonts as data.** `TextFontData` (a key and its sfnt files, the main file first; no files:
  missing) reaches the render worker by a `text-fonts` message (replace-all) and the export
  worker in its settings; the golden page passes the same list. The fallback chain is the given
  faces: a face's other subset files first (`FallbackChain.siblings`), then every given face in
  order. A text whose fonts were never given waits (draws nothing, then recomposites when they
  load); export and golden frames wait (`textReady`). Text that no font can draw, and characters
  in no given font, are said once through the effect-error channel. `FontKey` and `FontProvider`
  are defined once, in `@renderly/text` (`fonts.ts`); `@renderly/fonts` re-exports them.
- **The editor** resolves the font keys of the project's texts through the project's fonts
  (folder, cache, source, stand-in) in `apps/editor/src/fonts/text-fonts.ts` and sends the bytes;
  an export snapshot carries them. Geist and Geist Mono ship with the app (OFL-1.1): when the
  project has no face of that family, the app's own files are used (`fonts/builtin.ts`), so a
  new text in the default style needs no project font and opens the same anywhere the app runs.

## Consequences

- Text is sharp at any scale and turn; one field per glyph serves every size an animation passes
  through. Preview equals export by construction (same scene, same compositor path) and was
  measured equal (max 0).
- Stroke joins are always round: `miter` and `bevel` are stored but draw as round (a distance
  field has no corners to cut). Very thin features at large spreads lose a little sharpness.
- Inside and centre strokes can show a seam where glyphs of one word overlap (Arabic joins):
  each glyph's stroke is its own outline's.
- Colour glyphs (emoji) are drawn since decision 0019: a colour pass of pictures from the browser's
  rasteriser, over the rest of the text.
- Animations from pack items (`textAnimation` items) reach the renderer by item key since
  decision 0019 (`setTextItem`).
- The atlas classes are chosen from the view's scale only, so a frame's pixels do not depend on
  history; layouts are kept (64) per input.
- Justified text is set flush to its start until the engine stretches lines.
- Matte view shows nothing for text clips.

## Evidence

- Golden frames (320×180) against the CPU reference, on the RTX 5060 and on SwiftShader: fill,
  linear and radial gradients, one and three strokes, shadow, glow, a box with radius, boxes per
  line, letter spacing, line spacing, left and right alignment, a wrapped fixed box, a mixed
  paragraph (rich runs, Noto Sans, Arabic and Hebrew, a run box), turned, scaled and multiplied
  text, mirrored and anchored text, an animated text at 0.3 s and 0.7 s: all within 1 step,
  0 outliers. Determinism (frame 12 cold equals frame 12 after 0-11) passes on both.
- `pnpm test:app --only "text: "` (Edge 3×, Chrome, SwiftShader): one text with a run in each of
  ten families (seven Noto files, Noto Color Emoji, Geist, Geist Mono, added as local files) and
  an in animation: preview equals export at 0.5 s (max 0); a fresh profile with the network
  blocked draws the same frame (same SHA-256) from the project folder; no request leaves the
  app. A new default text draws from the app's Geist in a profile with no network.
- `pnpm bench --only text` (Edge, RTX 5060): 4K60 under three text clips animated per character
  with outline, shadow and glow, 20 s: 0 of 1,193 frames dropped, 59.5 fps minimum, 0 out of
  sync; CPU per text layer 0.21 ms mean, 0.85 ms max (scene building and submission).

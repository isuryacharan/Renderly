# 0009. More item types: sticker clips, a Lottie subset drawn by our own code, presets as data

- Status: Proposed
- Date: 2026-12-04
- Slice: S3.10 (more item types)

## Context

Packs carried only shader items (effects, transitions) and filters. Spec §7.1 also lists
animation presets, curve presets (speed and easing), stickers and overlays (still and animated
pictures, Lottie, alpha video) and adjustment presets, plus "Save as pack item" (§7.6) so people
who do not write shaders can make packs. Three design questions came with them: how a sticker
sits in the project and reaches the frame graph, how to play Lottie deterministically in the
render and export workers, and where presets live once applied or saved.

## Decision

1. **Sticker clips (project schema version 12).** A clip may carry `sticker: { pack, item,
   version }` instead of `media` or `sequence`; it goes on video tracks only, and its pack is
   pinned in the project's `packs` like an effect's (the app's own `builtin.` packs never are).
   Its source time runs from `in` like footage but has no end (`STICKER_SPAN`, a day), so trims,
   splits, rejoin, speed and paste work as for media clips. `upgrade11to12` changes nothing
   stored. The evaluator gives the layer the item key and the source time; the engine puts
   sticker cuts on sticker layers with nothing to decode, and the compositor draws each sticker
   into its layer's target at its time before compositing it like any clip (transform, crop,
   effects, mask, blend). Preview, scrubbing, export and golden frames all go through
   `frameDraws` and the compositor, so there is one render path.
2. **Pictures through a 2D canvas.** Every sticker is drawn into an OffscreenCanvas of its own
   size and uploaded premultiplied, then fitted like a video frame. Still pictures decode with
   `createImageBitmap`; animated pictures (APNG, GIF, animated WebP) decode every frame once,
   up front, with WebCodecs' `ImageDecoder`, and the frame shown is a pure function of the
   sticker time in whole microseconds. Export waits until stickers are decoded.
3. **Lottie: a documented subset drawn by our own code.** `packages/packs/src/lottie.ts` checks a
   file against the subset (shape and null layers, parenting, transforms, groups, rectangles,
   ellipses, paths, solid fills and strokes, Bézier-eased and hold keyframes) and evaluates it
   into a scene of paths at a frame; the engine draws the scene with Canvas 2D paths. No
   dependency: the permissive Lottie players either need the DOM (the SVG and canvas renderers of
   the common player touch `document`) or ship a WASM renderer that is fetched from a CDN by
   default and is hundreds of kilobytes, against the privacy rule and the bundle budget. Our own
   evaluator is pure, unit-tested, runs in any worker and makes every frame a function of time.
   Files outside the subset are refused with the JSON path of the first unsupported part.
4. **Presets are plain data once applied.** An animation preset becomes ordinary transform keys
   (`animation.apply`, values relative to the clip, replacing only keys inside its span); a
   speed curve goes through `clip.speed`; an easing through `keyframe.ease` with a new `bezier`;
   an adjustment preset sets the `adjust` values. None is pinned: the project does not need the
   pack afterwards.
5. **Saved presets go into a personal pack in the browser.** "Save as pack item" writes the
   selected clip's animation (as a relative `combo` preset), speed curve or colour into
   `personal.my-presets`, kept in OPFS (`personal-pack/`), validated before it is kept, a new
   patch version on every save (rule 7). It is listed in the library and exported from the
   Presets tab as a zip that the validator accepts; its licence is CC0-1.0 until the person
   publishes it.

## Consequences

- Alpha video stickers are **not built**. The engine decodes video through its own
  `VideoDecoder` loop, which does not read the WebM alpha side channel (BlockAdditional); doing
  it reliably needs a second decoder per stream and work in the decode worker and the uploader.
  `kind` has no `video` value in format version 1, so no pack can ask for it yet.
- Lottie files that use precompositions, images, text, masks, mattes, gradients, trim paths or
  other modifiers are refused; authors must flatten them. The subset can grow later without a
  format change (a new feature only accepts more files).
- Canvas 2D anti-aliasing may differ between machines, so Lottie goldens check determinism
  (frame N cold equals frame N after playing) and the upload against the page's own canvas, not
  an independent CPU reference; the Lottie geometry is covered by unit tests.
- Animated pictures hold every frame as an ImageBitmap while the project uses them, bounded by
  the 8 MB file limit.

## Alternatives considered

- A sticker as a media item: media are files linked by handle with fingerprints and decoded by
  the decode workers; pack items are not files the person owns, and the decode path cannot read
  still or Lottie pictures.
- A sticker as a component on an adjustment-like clip: would have put a picture source in the
  component list, which the engine treats as modifiers of a source.
- Bundling a Lottie player: see 3.

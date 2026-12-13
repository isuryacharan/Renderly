# 0064. Images as media

- Status: Accepted (decided while the owner was away, 2026-12-13)
- Date: 2026-12-13

## Context

People could use pictures only as stickers from packs or as a sequence's background. Photos, logos
and GIFs have to be ordinary media: imported, placed, edited, exported and relinked like a video.
Rule 4 (a frame is a pure function of time), rule 5 (preview equals export) and the GPU budget
apply to them as to everything else.

## Decisions

### A media item with an `image` part

A media item may hold `image: { width, height, format, animation? }`, and then has neither `video`
nor `audio`. `format` is `png`, `jpeg`, `webp`, `avif` or `gif`; `animation` is `{ frames, loop }`,
`loop` in flicks. The item's `duration` is the length a new clip gets: 5 seconds, or one whole loop
when that is longer. Schema version 32; the upgrade from 31 changes nothing stored.

A separate kind of clip was not taken. An image clip is a clip with a `media`, so relinking,
duplicates, media in use, transitions, masks, parents, mattes and compounds needed no second rules.

### Time

- A **still** has no source time. It can be trimmed to any length at both ends, has no speed, no
  reverse and no sound, and cannot be frozen (it already is).
- An **animated** image plays by the file's own frame times and **always loops**, whatever repeat
  count the file asks for. A clip that stopped moving half way would look broken, and a trim can
  end it anywhere. It has constant and curved speed, and freeze frames, but not reverse. The frame
  at a time is a lookup in the file's frame times, with no state.
- Trimming a start to before source time 0 moves `in` and the clip's markers on by whole loops, so
  the picture at every time stays what it was and source times stay positive.

### One drawing path

Image clips are drawn where stickers are, in the layer's own target, then by the same compositor
stages as a video: crop, key, grade, effects, masks, matte, opacity, blend, transitions, motion
blur. Alpha is kept, premultiplied. Files travel to the render and export workers as `File`s, and
the workers decode them.

Colours: the browser converts a file's colour profile to sRGB, and applies the EXIF orientation.

### Memory

`MediaImages` holds the decoded pictures of one renderer:

- A picture is decoded once, at most 8,192 px a side, 32 megapixels and the GPU's own texture
  limit, scaled down with high quality, with mipmaps for drawing it smaller still.
- It counts against the GPU budget, and images together may take a third of it. The least recently
  drawn go first, never one of the frame being drawn. A picture that does not fit is decoded at half
  the size.
- An animated image keeps its decoded frames up to 128 MB; past that, frames are decoded again when
  needed.
- The preview decodes images up to 3 seconds ahead of the playhead and waits for the first ones
  before playing. Export waits for every image of a frame before drawing it and fails with the
  reason when one cannot be read, so a frame is never written without its picture.

### Formats

PNG, JPEG, WebP, AVIF and GIF are recognised by their first bytes, not their name. Frame times of
animated files come from `ImageDecoder`; a browser without it shows the first frame only. HEIC is
refused with a plain reason, because browsers cannot decode it and a decoder would be a new
dependency with patent terms.

**SVG** is drawn once, at import, to a PNG whose longer side is 4,096 px, and always copied into
the project. It is drawn by an `<img>`, which browsers show without running scripts or fetching
anything. Scripts and references to pictures outside the file are also taken out first, so no
broken-picture icon is drawn in their place. The app never opens the SVG again. Files over 20 MB or
that the browser cannot draw are refused with a reason. Editable SVG import is S10.6.

### Pasting

Ctrl+V pastes copied clips when there are some. Otherwise the key is left to the browser (a new
`passThrough` on actions), and a pasted picture or file is imported and copied into the project.

## What was measured

Edge on the RTX 5060, and SwiftShader:

- Golden frames against the CPU reference: transparent, square, taller than the frame and animated
  at three times, all within 1 step; a 12,000 × 3,000 picture scaled down within 3 steps (mean
  0.32; 2 on SwiftShader). An animated frame drawn cold equals the one drawn after playing to it.
- `pnpm test:app --only "images:"`: every format imported, shown and exported; preview against
  export max 0 at seven times; a GIF and an animated WebP with frames of 0.1, 0.2, 0.3 and 0.4 s
  right on all 34 frames checked; reopened, and relinked after a move, the same bytes.

## Not done

- **Numbered image sequences.** They need one media item over many files: linking, fingerprints and
  relinking all assume one file. That is a slice of its own.
- **Reverse for animated images**, and keeping the file's own repeat count.
- Filmstrip tiles of an animated image all show its first frame.
- Wide-gamut and HDR pictures are converted to sRGB, like the rest of the pipeline.
- There is no "Replace media" in the app for any kind of media, so nothing was added for images.
- With clips copied inside the app, Ctrl+V pastes those and not a picture copied elsewhere since.

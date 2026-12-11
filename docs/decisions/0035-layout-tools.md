# 0035. Layout tools: boxes, guides as fractions, snapping in screen pixels, clip markers on source time

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-10
- Slice: S5.5 Layout tools (post-1.0 plan, M5)

## Context

Motion work needs clips placed exactly: aligned to the frame or to each other, spaced evenly, put
on guides, and moved with snapping. Four questions had to be settled:

1. What box a clip has, so "align left edges" means the edge people see.
2. How guides are stored, so they survive a change of sequence size.
3. How far snapping reaches, so it feels the same at every viewer zoom and interface scale
   (decision 0025).
4. What a clip marker is attached to, so it stays on the same moment of the picture through
   trims, splits, rejoins and speed changes. The plan says "clip time"; the slice's own words ask
   that markers "move with the clip".

## Options

**Box.** (a) The layer, the whole frame transformed: simple, but a 4:3 video fitted with bars
and a short text both count as the whole frame, so aligning them does nothing visible. (b) The
picture people see: the fitted picture without its bars, less its crop, through the transform,
as an axis-aligned box. Texts need their laid-out block, which only the editor can measure (the
text engine runs there, not in core).

**Guides.** (a) Sequence pixels: exact, but wrong after the sequence is resized. (b) Fractions of
the frame (0 to 1), like transform positions: they follow a resize, as positions do.

**Snapping distance.** (a) A share of the frame: easy, but 1 % of the frame is 5 px at 25 %
zoom and 38 px at 200 %. (b) Screen pixels of the viewer's canvas (6 CSS px): the same reach
under the pointer at any zoom; interface scale is taken care of by `localPoint` (0025).

**Clip markers.** (a) Clip time (from the clip's start): a trim of the start moves every marker
relative to the picture; a split leaves the right half's markers in the wrong place; speed
changes stretch nothing. (b) Source time: a marker sits on a moment of the source, so every
trim, split, rejoin and speed change keeps it on the same picture; a clip shows the markers
inside the source span it plays.

## Decision

- A clip's box is the picture people see (option b): `contentShare` (the fitted picture's share
  of the frame; the whole layer for fill, stretch, stickers and adjustment layers) less the
  crop, through position, scale, anchor, rotation and flips, as an axis-aligned box in frame
  fractions (`clipBox`). For texts the editor passes the measured block as `shares` in the
  command payload; without it a text counts as the whole layer. Commands stay pure data.
- `layout.align` (left, centres across, right, top, centres down, bottom) and
  `layout.distribute` (across, down) move clips by their transform position at the playhead,
  through `component.setMany`'s rules, so an animated position gets a key there and keeps its
  motion. To the frame, or to the selection (align needs two clips, distribute three; the outer
  two stay and the gaps between boxes are made equal). Pictures, texts and stickers only; locked
  tracks are refused. Each is one undo step.
- Guides are stored per sequence as `{ id, axis, at }` with `at` a fraction (option b); schema
  version 20 adds `guides: []` to every sequence (`upgrade19to20`). `guide.add`, `guide.move`,
  `guide.remove`. A guide is dragged out of a ruler as one store gesture, rounded to whole
  sequence pixels, and removed by dropping it back on a ruler or off the picture.
- Rulers and guides show only together, a per-browser choice (`renderly:rulers:v1`, action
  `viewer.rulers`, Alt+Shift+R; Shift+R went to record mode at integration); guides can be grabbed only while they show. Ruler steps are 1, 2 or
  5 times a power of ten of sequence pixels, labels at least 64 CSS px apart.
- Snapping reaches 6 CSS px of the canvas (option b). A moved clip's edges and centre snap to
  guides, the frame's edges and centre, and other visible clips' edges and centres; Alt turns it
  off for the drag. Snap lines are drawn while dragging.
- Scale handles snap too, for one clip turned by a multiple of 180° (its box then scales about
  the anchor along the frame's axes): a dragged side moves as `anchor + (side - anchor) ×
  factor`, so the factor that puts it on the nearest target within 6 px is solved exactly
  (`snapScale`) and the scale is not rounded to a thousandth then; a corner keeps the ratio and
  snaps the nearer of its two sides; a factor that would mirror the clip is never a snap. Other
  turns scale without snapping.
- Clip markers are on source time (option b): `markers` on the clip, `{ id, t, name, color, note }`
  sorted by `t`, ids unique within the clip (a split copies them to both halves, each showing
  those inside its span; a rejoin keeps one of each). `clipMarker.add` (at the playhead, on the
  clip), `clipMarker.set`, `clipMarker.remove`; actions `timeline.addClipMarker` (Alt+Shift+M)
  and `timeline.removeClipMarker`. Shown on the clip in the timeline as a line with a flag in
  the marker's colour, and used as timeline snap targets.

## Consequences

- Align and snapping work on what people see, but a text needs the editor's measurement: a
  command sent without `shares` (from a script, say) treats a text as the whole frame.
- Boxes are axis-aligned: a turned clip aligns by its bounding box, as is usual.
- Clip markers do not follow "clip time" literally; a marker on a moment of the picture is what
  "moves with the clip" needs. A freeze frame shows only a marker at its one frame.
- Not done: scale-handle snapping for clips turned by other angles (their sides are not along
  the frame's axes), and snapping in the matrix transform of S5.1 (the overlay's snapping reads
  the boxes core computes, so it follows whatever transform core gives).
- Checked by `pnpm test:app --only "layout tools"`: each tool one undo step; a guide from the
  ruler; the text's centre snaps to a guide 2 px away and not 19 px away at viewer zoom 25, 50,
  100, 200 % and fit, and at interface scale 90 % and 150 %; a scale handle dragged to 2 px from a
  guide puts the clip's side exactly on it and 19 px away does not, and a corner keeps the ratio,
  at fit and 50 % and at interface scale 150 %.

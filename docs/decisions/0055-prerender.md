# 0055: Prerendered ranges

- Status: accepted on the owner's behalf while the owner was away, 2026-12-13
- Date: 2026-12-13
- Slice: S9.3

## Question

Some stretches of a timeline cannot play at full rate on some machines: many layers, heavy
effects, more 4K layers than decoders. They should be rendered once in the background and played
from the result, without the result ever being mistaken for the real picture: never at rest, never
in an export, never after an edit changed it.

## Decision

### What is kept

The timeline is cut into **ranges of two seconds on the frame grid** (`ceil(2 × fps)` frames, range
`i` starting at frame `i × length`). A range is rendered by the export worker's own `Job` (the same
decoders, `frameDraws` and compositor as an export) at the sequence's full size, and kept as one
picture-only MP4 in `cache/prerender/` of the project.

Fixed ranges were chosen over ranges that start at cuts. With cut-aligned ranges, a new clip on an
upper track splits the stretch below it and moves the boundaries of everything after it up to the
next cut, so pictures that did not change would lose their ranges. The cost of the fixed grid: a
ripple edit moves every later picture, so later ranges are new (their frames did change at those
times).

### The key

A range is named by the SHA-256 of **everything its pictures depend on**, frame by frame:

- For each frame, what the engine would draw: the list `frameDraws` gives (the compositor's whole
  input: transforms, grades, masks, mattes, groups, effects and their clip times, texts, motion blur
  samples, transitions), and for each decoded layer its source time, direction, freeze and frame
  interpolation. This is derived from the frame graph alone, after the graph has been lowered, so
  anything that changes a source time (S9.6's time remapping) changes the key without this slice
  knowing about it.
- The contents those name: media by fingerprint, LUTs and pictures and fonts by their bytes, pack
  items by their pinned hash or definition.
- The frame size, the frame rate, the background, the codec settings, `RENDER_REVISION` (raised by
  hand when the compositor's pictures change) and the build's version, so a new release never plays
  a picture an older one made.

`frameAt(graph, t).hash` was the plan's key and is not enough alone: it leaves out the frame rate,
the grain's seed, how compounds are grouped and every content it names by id. Layer numbers are
replaced by their order and the grain seed is left out where there is no grain, so adding an empty
track or moving an ungrained clip's neighbours changes nothing.

There is no invalidation step. An edit gives other keys to the ranges whose frames it changed; the
old files stay until evicted, so **undo finds them again**.

Working a key out takes a few milliseconds a range, so it is done twice, at two costs. Each range has
a *shape*: the runs, texts, stickers, adjustment layers and transitions that touch it. After an edit,
before the new edit list is sent to the engine, the shapes are compared: a range whose shape is the
same keeps its key; every other is left out of the list sent with the edit. Then, in idle slices,
the full keys of the others are worked out, and those that turn out unchanged or already kept are
given back. So a stale picture is never possible, only a short return to live drawing.

### The codec

Measured by `scripts/prerender-codecs.mjs` (Edge 158, RTX 5060, i7-14700F): real footage magnified
under fine saturated bars, then the same with strong per-pixel grain. Differences are in 8-bit steps,
after the same upload the preview uses. `Y` is luma PSNR.

| Codec (hardware unless said) | 1080p: Mb/s, encode / decode fps, Y, mean, p99 | 2160p | 1080p with grain | 2160p with grain |
|---|---|---|---|---|
| H.264 q18, key every 15 | 8, 346 / 1717, 49.1 dB, 0.89, 4 | 15, 130 / 631, 51.6, 0.63, 3 | 380, 189 / 286, 42.5, 1.74, 6 | 1493, 51 / 73, 42.6, 1.64, 6 |
| H.264 q22, key every 15 | 6, 330 / 1765, 47.0, 1.10, 5 | 10, 146 / 676, 49.9, 0.75, 3 | 285, 224 / 346, 39.1, 2.48, 9 | 1113, 62 / 89, 39.1, 2.36, 8 |
| H.264 q18, all key frames | 69, 325 / 900, 49.1, 0.89, 4 | 137, 124 / 423, 51.6, 0.63, 3 | 387, 185 / 313, 43.4, 1.57, 5 | 1490, 51 / 82, 43.5, 1.47, 5 |
| H.264 at a bitrate (0.3 bits a pixel) | 9, 392 / 1929, 46.8, 1.35, 11 | – | 41, 324 / 1195, 30.8, 6.52, 21 | – |
| AV1 q40 | 6, 279 / 1281, 49.6, 0.85, 4 | 12, 127 / 497, 52.0, 0.60, 3 | 359, 265 / 233, 43.2, 1.61, 6 | 1387, 84 / 64, 43.1, 1.52, 5 |
| VP9 q10, software | 14, 108 / 850, 52.2, 0.63, 3 | 28, 77 / 241, 53.8, 0.47, 2 | 488, 51 / 149, 47.6, 1.02, 4 | 1933, 15 / 38, 47.7, 0.93, 3 |
| VP9 4:4:4 lossless, software | 47, 118 / 357, 56.3, 0.66, 2 | 120, 40 / 167, 56.3, 0.66, 2 | 965, 13 / 28, 56.4, 0.65, 2 | 3652, 8 / 12, 56.4, 0.65, 2 |

HEVC encoding, H.264 4:4:4 and quantizer mode in the software H.264 encoder are not offered.

**H.264 in the hardware encoder at a fixed quantizer, a key frame every 15 frames**: quantizer 20, or
24 above 1080p's size, where a pixel is smaller on screen and grain would otherwise need more than a
decoder gives. Where that is not offered, VP9 at quantizer 10 in software (it decodes in hardware on
most machines). Where neither is, nothing is prerendered and the actions say so.

- Even the lossless 4:4:4 mode is not exact: turning RGB into 8-bit Y′CbCr and back costs up to 3
  steps. It is also the only one that cannot play 4K60 with grain, or 1080p60 with grain.
- A bitrate target fails exactly where prerendering is wanted: grain and fine effects.

### The tolerance

A cached picture is **not** byte for byte the live one. It is: the right frame, always; within 3
steps on average over a frame; and, on saturated edges one or two pixels wide, softer in *colour*
(up to about 120 steps on 0.1% of the pixels in the test above), because colour is kept at half
resolution, as it is in the footage itself. This is why it is shown only while the picture moves.
"Matches live rendering frame for frame" therefore means the same frame within this tolerance, not
the same bytes.

### When a cached range plays

Only while playing. A paused picture, a seek, scrubbing and its settled frame, the eyedropper, the
matte view and export always draw live; on a pause the resting frame is drawn again from the footage
(as decision 0052 does). While scopes, the magnifier, the matte view or a hover preview are on,
playback is live too, so nothing measured comes from a cached picture. Export has no way to be given
one: the list travels in a message only the preview's renderer has.

In the renderer a cached stretch is one more decoder stream. While the playhead is in a cached range
only that stream runs, so five 4K layers cost one decoder. The next range, or the live layers at the
end of the stretch, are prepared 1.5 s ahead like any cut. A file that cannot be opened, is cut short
or stops decoding is dropped and the layers are drawn live from the next refresh, and the editor
deletes it. Each file also ends with its own length, checked before it is offered.

### What needs rendering

Measured first, estimated second:

- **Measured**: while a range plays live the renderer counts the sequence's frames that were due and
  those that did not reach the screen (a refresh that came late, a layer still waiting for its
  decoder). Over 2% missed is over budget. The first half second after a start is not counted.
- **Estimated**, for ranges not played yet: each pack effect's own measured time per frame, times
  the layers that use it, against 70% of the frame's time; and more decoded layers at once than the
  device has decoders for streams.

A range the person asks for is rendered whatever it costs.

### The work

One job of the shared protocol (kind `prerender`) at a time, in an export worker of its own, with
progress, pause and cancel. It holds while the preview plays or the playhead is dragged. Automatic
rendering starts three seconds after the last edit, nearest the playhead first; a switch turns it off
(per browser, on by default, off in automated browsers). "Render the selection" renders the ranges
under the selected clips, the marked range, or the range at the playhead.

### Storage

A store of its own, `cache/prerender/<key>.mp4`, limited to 2 GiB and to a tenth of the space the
browser says is left, least recently used first. It is not part of the analysis cache: its 1 GiB
holds transcripts and peaks that take minutes to make again, and a few grained 4K ranges would push
them out.

## Considered and not done

- **Isolated compound pictures** (decision 0041 left sharing them to this slice). They need alpha,
  and no encoder here keeps it: `alpha: "keep"` is refused by every configuration tried above, and a
  second grey video for the alpha doubles the decoders. Whole frames already take the compound's cost
  away wherever nothing above it changes.
- **Keeping ranges position-free** so a ripple edit finds them again. It would need frames named one
  by one and files that start anywhere; not worth it until someone misses it.
- **Reading the cache while scrubbing.** Proxies already make that exact (decision 0048).

## As built

Edge 158, RTX 5060, i7-14700F, nothing else on the GPU.

**The right picture.** `pnpm test:app --only "prerender:"` plays two rendered ranges of 1080p footage
under a graded, turned copy of itself and a text, keeps what the viewer shows and compares each
picture with the same frame drawn live at rest. All 120 frames were shown, none dropped; each of the
39 compared was the playhead's frame, or the one before it as when drawing live (the page reads the
playhead a moment ahead of the screen). Mean difference at most 0.28 steps of 255; at most 0.48% of
values more than 8 steps off, along saturated edges. The pictures after the range, drawn live, differ
by 0. The same scenario checks that a pause draws the live frame byte for byte, that scopes end
cached playback and the eyedropper reads the footage, that an edit makes one range old and undo
brings it back with nothing rendered again, that an export is the same with every range rendered and
with none (all bytes but the creation times), that a file cut short is not offered and a damaged one
is dropped while it plays, that a killed tab leaves only whole ranges, and that the limit holds.

**Full rate.** `pnpm bench --only prerender`, 20 s each:

| Timeline at 60 fps | Live: frames missed | Rendered | Rendering |
|---|---|---|---|
| Eight 1080p layers | 100% (more layers than decoders) | 59.6 fps min, 0 dropped | 164 fps, 213 MB a minute |
| Four 4K layers, five effects each | 100% (6-10 fps) | 59.6 fps min, 0 dropped in two runs; 53 fps min, 7 of 1,163 dropped in a third | 71 fps, 1,400 MB a minute |

The 4K drops come now and then where one range's decoder hands over to the next, as at any 4K cut. The
4K figure is with film grain, the worst case for size: 2 GiB then holds about a minute and a half.

**The keys.** The property test edits random timelines and compares the ranges whose key changed with
the ranges whose frames changed, seen through a separate reading of core's `frameAt`: the same set
every time. Leaving the source time out, weakening the shape or keeping layer numbers in the key each
fail it. Looking a project over after an edit takes 9 ms with 1,000 clips (501 ranges).

**Done-when items not met as written.** "Matches live rendering frame for frame" is met for the
frame shown, not for its bytes: the picture is within the tolerance above. Isolated compound pictures
are not cached, for the reason given under "Considered and not done". Full rate was measured at 4K60 with
heavy grain in two runs of three; the third dropped 0.6% of its frames, over the bench's 0.5%.

**Decided while the owner was away:** the look (a 3 px line along the top of the ruler, solid, dashed
or dotted, and a "Rendered parts" menu on the timeline toolbar), judged against the design system in
dark and light; automatic rendering on by default; the 2 GiB limit; no keys for the new actions.

Differences from the plan and limits:

- Rendered parts are not copied when a project is duplicated or saved as a recovery copy.
- A range is entered at its start or where playback starts, never half way, so a range finished under
  the playhead is first used the next time round.
- After an edit ranges are offered again about 0.2 s later; until then the changed ones draw live.
- Grain steps 120 times a second and a range holds one picture a frame, so at 30 fps live grain
  moves four times a frame and rendered grain once, as in an export.
- Not measured: machines without a hardware H.264 encoder (VP9 is the fallback), Chrome, a real
  low-memory device.

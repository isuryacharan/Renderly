# 0052. Reverse, smooth slow motion and footage motion blur

- Status: Accepted (by the lead session on the owner's behalf while the owner was away, 2026-12-13)
- Date: 2026-12-12
- Slice: S9.5

## Context

S9.5 asks for reversed clips (sound included), slow motion with a choice of nearest frame, frame
blending or optical flow on the GPU, and motion blur for fast footage, separate from the blur of
transforms (0039). A frame stays a pure function of time, and the preview and export use one path.
Export must never quietly read a low-resolution or lossy stand-in. S9.6 (time remap) will read
reversed footage too.

A video decoder only runs forwards. To show frame N - 1 after frame N it has to start again at a
key frame, so footage with few key frames is expensive to play backwards.

## Decisions

### A reversed clip counts its source time from the end

A reversed clip holds a `reverse` component, and its `in` and clip markers are in **reversed source
time**, `media.duration - source time`. Counted that way, a file played backwards is a file like
any other: trims, splits, speeds, speed curves, transitions and the rule that a clip stays inside
its source needed no second set of rules. Only what reads the file (the decoders) or shows its
real times (thumbnails, waveforms) turns the time back. `clip.reverse` is the only command that
adds or removes the component, takes linked sound along, and is one undo step. Freeze frames, texts
and captions are left alone; a compound clip is refused.

Schema version 31 (29 on its branch, renumbered at integration); the upgrade from 30 changes nothing stored.

The alternative, a transcoded file as a new media item, was not taken: the project would depend on
derived data, each trim past its edge would need a new file, and export would read a copy.

### The decoder reads backwards, for the preview at rest and for export

`decodeReverse` reads the stretch of frames before the last one shown, keeps copies of them in
memory within a limit, and sends them last first. The next stretch is decoded meanwhile. The
frames are the source's own: in every file tried (1080p60 and 4K60 H.264, 4K60 HEVC, a rotated
phone clip) the frames read backwards are **byte for byte the frames read forwards, in reverse
order**. The tolerance is therefore zero.

Reversed cuts sit exactly on frame edges, and some containers round frame times to a millisecond,
so a reversed frame is sent one millisecond early and lookups lean the same way.

Sound is decoded forwards in blocks and turned round in memory before the speed renderer, so a
reversed clip also works at other speeds.

### Large footage also gets a copy to play from, in the background

Reading backwards live is fast enough for 1080p, not for 4K with few key frames. For a clip that
needs more pixels a second than the machine's tier is trusted with (250, 180 and 100 million on
the high, medium and low tiers, about half of what was measured), a job of the kind `reverse`
copies the stretch it uses into a file in which every frame is a key frame: H.264 within
1920 × 1080, 0.3 bits a pixel a frame, picture only, each frame at its source time. Such a file is
read backwards directly, a packet at a time.

- **The copy is played, never exported.** The preview reads it only while the picture moves
  (playing, and dragging the playhead). A picture at rest is decoded from the original, and export
  is never told of the copies: `cutsFromGraph` is given them by the viewer's engine link only. So a
  paused preview equals export, and nothing lossy reaches a file.
- **It plays forwards** like any file. `ReverseCopies.covering(media, from, to)` gives the file and
  the source time it begins at, which is what S9.6 needs.
- **Stretches** begin and end on a 5 s grid with half a second to spare, so a small trim finds the
  same copy. A clip already played from a proxy (0048), or whose file is all key frames, gets none.
  One over about 512 MB (around 110 s at 1080p60) is not made: the clip is decoded live, and may
  drop frames.
- **Storage is the analysis cache** (0049), not a third scheme: the copy is an entry of the kind
  `reverse`, keyed by the file's fingerprint, the stretch and the settings, counted in the 1 GiB
  limit and evicted with the rest. The cache gained entries written straight to disk (`newFile`,
  `keepFile`) and read as a disk-backed `File` (`getFile`), so a copy never sits in memory. Proxies
  stay where 0048 put them: people make and remove those themselves.
- On the low tier the job waits while the preview plays, as proxy jobs do.

### Pictures between frames: nearest, blend or flow

A `retime` component holds `interpolation` (`nearest`, the default, `blend` or `flow`) and
`shutter`. `retime.ts` draws a retimed layer from the frame on screen, the one after it in playing
order, and how far between them the time is. The renderer and the exporter both call
`drawRetimed`, before key, grade, mask and effects.

Flow (`flow.ts`) is ported from the owner's proof of concept: a pyramid of Lucas-Kanade steps on a
grid of at most 480 cells on the long side. Added here: both directions in one pass, a median after
each level, smoothing that stops at edges, and a check of each direction against the other.

- **Occlusions.** Where the two directions disagree, a point is drawn from the direction that can
  be trusted, then from motions found nearby; what nothing explains fades from one frame to the
  other.
- **Cuts.** When most of the picture still does not match after the best motion was found, the two
  frames are different scenes: the first is held until the second is due, for blend and flow alike.
- **Same result everywhere.** The grid does not depend on the preview's size, and the pictures are
  a pure function of the two frames and the settings. Nothing is kept from earlier frames.

Interpolated frames are **not stored**. Measuring a pair costs about 1-3 ms and is done once per
pair, less than reading a stored picture back, and stored ones would need a size and a codec.

### Footage blur

`shutter` (0-720°) averages the picture along its own measured motion over that share of an output
frame. It works at any speed, and on top of any interpolation. It is called "Blur" in a section
"Footage motion", apart from the "Motion blur" of the Transform section, which follows keyframes.

### Memory

The pictures, the flow and the blur are three reservations in the GPU budget: 55 MB together for a
layer at 1080p and 197 MB at 4K. If one is refused, the layer shows the nearest frame, or goes
without the blur. On a low-memory machine the preview can therefore be plainer than its export.
Frames held while reading backwards are bounded by the tier's limit.

## Measurements

Edge 158, RTX 5060 shared with other sessions, 2026-12-12. `pnpm bench --only retime`,
`pnpm test:golden`, `pnpm test:app --only revers`.

**Stutter at 0.25×.** A disc crosses a 30 fps clip at a steady speed; its centre is measured in
each output frame. A perfect result moves 6 px every frame.

| | Step per output frame | Furthest from 6 px |
|---|---|---|
| Nearest | 5.40 ± 10.02 px | 18.69 px |
| Blend | 6.00 ± 0.31 px | 0.64 px |
| Flow | 5.99 ± 0.10 px | 0.19 px |

Blend's centre moves evenly because it fades between two discs; the picture shows both.

**Against the true picture** (drawn scenes, 640 × 360, PSNR in dB halfway between frames):

| Scene | Nearest | Blend | Flow |
|---|---|---|---|
| Pan | 22.6 | 26.5 | 58.4 |
| Two parts crossing | 25.5 | 29.9 | 39.2 |
| Turn | 23.0 | 26.6 | 54.7 |
| Zoom | 24.7 | 29.3 | 57.4 |
| Fast pan | 16.4 | 18.3 | 55.0 |

Footage blur at 180° against the scene averaged over the open shutter, and the sharp picture
against the same: pan 61.1 and 45.1, crossing 45.9 and 42.7, turn 52.3 and 43.5, zoom 54.2 and
47.3, fast pan 64.2 and 26.1. Blend is within 0.12 steps of the same mix worked out on the CPU.
These scenes are drawn and clean; real footage has noise and will do worse.

**GPU cost per output frame:**

| | Blend | Flow | Flow and blur | Extra for a new pair |
|---|---|---|---|---|
| 1080p | 0.05 ms | 0.19 ms | 0.36 ms | 1.2 ms |
| 4K | 0.17 ms | 0.68 ms | 1.26 ms | 2.1 ms |

Footage at 0.25× with flow and a 180° blur plays at 59.6 fps with 0 frames dropped, at 1080p60 and
4K60.

**4K60 H.264 (120 Mbit/s, a key frame every 2 s) backwards:**

| | Frames a second | First frame |
|---|---|---|
| The original, holding 384 MB | 64 | 271 ms |
| Its copy | 161 | 8 ms |

A copy is made at 315 frames a second (10 s of footage in 1.9 s, 48 MB). In the editor a 4K60 clip
played backwards from its copy stayed within 2 frames of the playhead with 0-2 dropped in four
runs, against 9-24 frames and 17-114 dropped from the original. After reopening the project the
copy is found in about 0.5 s and nothing is made again.

## Consequences

- Until a copy is ready, or where one is too large, 4K played backwards may drop frames. Export and
  the paused picture are unaffected.
- A flash or a quick fade can look worse with flow than with blend (26.5 against 30.4 dB in the fade
  scene): flow looks for motion where only the
  light changed. The choice is per clip, and the guide says so.
- Captions are not generated for reversed clips; they are left out with the reason.
- Compound clips cannot be reversed.
- "Blur" on footage costs the same two frames and flow as smooth slow motion, also at normal speed.

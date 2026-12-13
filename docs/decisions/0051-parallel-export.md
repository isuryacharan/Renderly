# 0051. Parallel export

- Status: Accepted (by the lead session on the owner's behalf while the owner was away, 2026-12-13; the 2× target is missed)
- Date: 2026-12-13
- Slice: S9.4 (parallel export)

## Context

S9.4 asks for the timeline to be split at cut points, chunks rendered on several workers and
packets written in order to one file, with the sound mixed once. It is done when the output is
frame-identical to a single pass, and CPU-bound timelines export at least 2× faster on an 8-core
machine.

**The frames are identical. The 2× is not reached.** This record gives the numbers and why.

## What limits an export

Measured in Edge 158 on an i7-14700F (20 cores, 28 threads) with an RTX 5060
(`scripts/export-limits.mjs`). Frames a second in all, rendering and encoding a trivial picture on
1 to 8 workers at once:

| Video | 1 | 2 | 3 | 4 | 6 | 8 |
|---|---|---|---|---|---|---|
| 1080p H.264, hardware | 493 | 508 | 505 | 501 | 497 | 495 |
| 1080p H.264, software | 220 | 306 | 313 | 310 | 282 | 269 |
| 2160p H.264, hardware | 168 | 166 | 170 | 167 | 167 | 166 |
| 2160p H.264, software | 53 | 76 | 65 | 64 | 62 | 62 |

- One hardware encoder session is already the limit, so more workers only share it.
- All WebGL of every worker goes through the browser's one GPU process, and every frame a
  software encoder takes is read back through it: about 300 a second at 1080p, 75 at 2160p.
- A software encoder is several threads already. One 2160p VP9 pass used 176 CPU seconds in 26
  seconds, about seven cores. Split over four it used 275: the same work, done less efficiently.

Sessions are not the limit: 12 hardware encoders, at least 40 software encoders and 64 hardware
decoders opened; 16 WebGL contexts a thread, 32 alive over 32 workers.

## Decision

**Who splits.** `exportWorkers` (`packages/engine/src/export-plan.ts`) decides from the device's
budget (`Budgets.exportWorkers`, decision 0022) and the export:

| Export | Workers |
|---|---|
| VP9 or AV1 with no hardware encoder, 12 or more logical processors | 4 |
| 40 or more moving texts on screen on average | 2 |
| Everything else, footage played backwards (0052: each stream holds up to 256 MB of frames), under 180 frames, GIF, sound only, medium and low tier, a software GPU | 1 |

One worker is the single pass, unchanged. Most exports are hardware H.264 and stay there: split,
they are slower.

**Chunks.** 2 to 20 s, at most 24 MB encoded, about two a worker. They begin at a cut near the
wanted length, otherwise where a single pass has a keyframe (every 2 s).

**Workers.** The first export worker owns the file, the sound and the order. Helpers are more of
the same export worker with their own decoders, reached over message ports. Each draws a chunk
through the same `frameDraws`, compositor and frame sources as the single pass, so anything a
frame comes to depend on reaches both. Each chunk gets a fresh encoder that is flushed at its end:
it starts on a keyframe and no B-frame refers across a join. Packet times are those of the whole
export.

**Writing.** `ChunkCoordinator` (`export-chunks.ts`, pure) writes whole chunks in order. No chunk
starts more than workers + 2 places ahead of the one being written, so memory is bounded, and the
sound, mixed once, keeps to the same window. A chunk whose decoder configuration differs from the
first one's is encoded again by another helper, since one track can have only one.

**Failure.** A helper that cannot start or dies is let go and its chunk done again; with none left
the first worker finishes alone. A lost GPU context ends the export as before, with "Try again".
Pause reaches every helper; cancel removes the file.

## Measured

`pnpm bench --only parallelExport`: 60 s timelines, one pass and split taking turns, three rounds,
median of the ratios. The machine was shared with other sessions; the report gives the other load
before each run.

| 60 s timeline | One pass | Split | Workers | Gain |
|---|---|---|---|---|
| 1080p30 VP9, software encoder | 8.0 s | 6.1 s | 4 | **1.33×** |
| 2160p30 VP9, software encoder | 22.1 s | 14.5 s | 4 | **1.52×** |
| Sixty moving texts, hardware H.264 | 9.9 s | 7.6 s | 2 | **1.31×** |
| 1080p30 hardware H.264 (the app keeps one pass) | 4.5 s | 5.0 s | 2 | 0.89× |

Other work took 1 to 11 % of the processors. A later run on a quiet machine gave 1.34, 1.56,
1.34 and 0.88; two earlier ones 1.29 and 1.32, 1.54 and 1.50, 1.41 and 1.24 for the first three. AV1 with the hardware encoder turned off gained 1.6× and
1.8× with four workers (two rounds, outside the benchmark); with the hardware encoder it keeps one
pass.

On 8 cores (the browser held to 16 threads of the same processor, two rounds): VP9 1080p 1.3× with
four workers, VP9 2160p 1.3×, sixty texts 1.4× with two. On 4 cores the VP9 gain is 5 to 18 %, so
smaller machines keep one pass for it. Longer runs earlier the same day, with other sessions taking
more of the machine, gave up to 2.2×; those are not counted, because a loaded machine slows the
single pass more.

**Frames given to the encoder:** hashes of the pixels are equal for every frame in all the
timelines tried (VP9, AV1 and H.264; effects, scripted transitions, texts, speed, keys, FPS lag, a
range starting inside a clip, 29.97 fps), except 4K HEVC sources. There a single pass differs
from itself as much (16 to 28 of 480 frames, also before this slice): see "Found on the way".

**Decoded frames are not identical**, and cannot be with fresh encoders at the joins. Luma PSNR of
the decoded VP9 file against the picture drawn:

| Luma PSNR, mean (lowest) | One pass | Split |
|---|---|---|
| Frames around seven joins (one before to eight after) | 45.8 dB (42.1) | 40.5 dB (37.1) |
| Frames 25 after each join | 43.0 dB (42.4) | 42.3 dB (41.8) |

The split file is 8 % smaller (22.8 against 24.7 MB). Both have 1,800 frames and packets, 30
keyframes, every frame within 0.33 ms of its time (the container's millisecond clock) and 60.013 s
of sound; beeps land within 0.98 ms of their seconds.

The dip is the encoder's rate control starting again. Joins are at cuts where there are any near.

## Alternatives

- **Raise the limit of 2× by definition**, such as counting only a loaded machine: refused.
- **Split hardware exports too:** slower (0.8 to 0.9×).
- **Encode in one worker and render in several:** removes the joins' quality dip, but the encoder is
  what takes the time in VP9 and AV1, so it gains nothing there.
- **A software encoder of our own in WebAssembly** would avoid the GPU readback only in part, and
  adds a dependency.

## Found on the way

- **Fixed here:** an export hung for good when one output frame passed more source frames than a
  decoder may have out (a clip at 10×, or FPS lag on a fast clip). `FrameQueue.passed` gives the
  passed frames back while waiting. The exporter before this slice hangs on the same project.
- **Fixed at integration:** three workers crash the tab of a 32-bit browser 3-4 s into an export.
  Such a browser gets one worker, but it was not recognised on 64-bit Windows (0022's correction).
- **Fixed afterwards (2026-12-13):** an export with more video layers on screen than its four
  decoders never ended. An export now has a decoder for every layer it shows at once and one for
  the next clip, up to twice the preview's pool (12, 8 or 6; decision 0022), shared between split
  workers, with fewer frames out each when there are many (at least three) and 1 GB in all held for
  reversed clips. Past that the layers take turns on the decoders: the same frames, each turn
  decoded from its keyframe. Fourteen 1080p60 layers on twelve decoders take 9.1 s for 4 s, eight
  layers 2.7 s.
- **Fixed afterwards (2026-12-13):** exports of 4K60 HEVC wrote a later source frame now and then
  (46 to 79 of 240 frames differed between four runs). Drawing a decoded picture only queues the
  read, and this hardware decoder writes its next picture over one that was closed without waiting
  for it. Waiting for the GPU before closing gave 0 differences; waiting before drawing did not
  help. `FrameUploader` (preview and export) now keeps a handle to each picture until a GPU fence
  says it was read. Cost: exports at most 3% slower, and about four more dropped frames in the
  preview's 100-cut 4K stress run.

## Consequences

- Software VP9 and AV1 exports and timelines full of moving texts finish sooner; others are as
  they were.
- Graphics memory grows by one worker's worth each (61 MB at 1080p, 156 MB at 2160p), inside the
  budget.
- Split files dip in quality for a moment at joins.

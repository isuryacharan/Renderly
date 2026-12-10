# 0028. Performance and stability checks

- Status: Accepted (owner, 2026-12-10)
- Date: 2026-12-10
- Slice: R.2 (performance and stability)

## Context

Release 1.0 needs every performance target of spec §6.4 checked on a fixed machine, with an
alert when one is missed or a number clearly gets worse, and evidence that long sessions,
repeated opening and closing, and a killed tab do not lose memory or work. Some §6.4 rows had no
benchmark (three layers with effects, the per-frame effect stack), the nightly workflow only
failed on a missed target and told no one, and nothing played for half an hour, opened a project
dozens of times or killed the tab more than a handful of times.

## Options

- Alerts: a failed job only (what existed), a GitHub issue per failure, or one open issue that
  later failures comment on. One issue keeps a run of bad nights in one place.
- Regressions: fixed thresholds per measure, or a share of a stored baseline. A share alone
  alerts on noise for numbers near zero (dropped frames), a fixed amount alone is wrong for
  large ones (export speed); each measure takes the larger of the two.
- Crash recovery: kill the storage lab's session (S1.4 did six) or the editor itself. The editor
  is what people use, so the editor is killed.

## Decision

- `scripts/bench-compare.mjs` judges a `pnpm bench` results file against
  `scripts/bench-baseline.json` and the targets: a missed target, a failed scenario or a measure
  worse than its tolerance (the larger of a share of the baseline and a fixed amount, per
  measure) fails. It writes a Markdown report (also to the job summary). The nightly workflow
  uploads the results and the report, and on failure opens one issue labelled "benchmark" or
  comments on the open one. A change that moves a number on purpose updates the baseline in the
  same change (`--update-baseline`).
- `pnpm bench` gained an `effects` scenario: three 1080p60 layers, each with five of the app's
  own effects, and the effect stack's time per frame from the renderer's GPU timer queries,
  measured at 1080p (2.25 times the pixels of the 720p target). `--media` (or
  `RENDERLY_TEST_MEDIA`) reads the test media from another folder.
- `pnpm test:soak` plays 400 cuts over three 4K60 files under a 1080p layer with five effects
  for 30 minutes (`--short`: 4) and fails on growth between the samples just after warm-up and
  the last fifth, on a stall, on errors or on frames left on loan. What it judges is in "Soak: what
  is judged" below.
- `pnpm test:stability` opens and leaves a project many times (workers, the page's live WebGL
  contexts, accounted GPU memory and the heap must come back) and kills the editor's tab at
  random moments 100 times (every edit on disk before a kill must be there after reopening).
- The editor and the store screen load on demand; home is the main bundle. Showing a Suspense
  fallback costs about 300 ms (React holds a fallback that long before revealing what replaced
  it, which made opening a project 199 → 457 ms in the first try), so the fallback is avoided:
  `main.tsx` loads the code of the screen the page opens on before the first render, home loads
  the editor's code once the page is idle, and a screen already loaded renders without suspending.
  Home no longer imports `export/cover.ts` (only its event name, now in `cover-event.ts`), which
  had pulled the engine, three.js and the text engine into home's code. `pnpm bench:startup`
  (`scripts/startup.mjs`) measures the main bundle, the script home loads, and home and an open
  project ready on a warm cache from a production build.

## Soak: what is judged, and why not process memory (proposed amendment, 2026-12-10)

The first soak judged the private memory of the renderer and GPU processes (64 MB) and failed
it: +402 MB, almost all from one step of the GPU process at about 1,480 s, while the main heap
and accounted GPU memory stayed flat. To find where that memory sits, each sample now also takes
the browser's own memory-infra dump of both processes, runs a garbage collection in every worker
first (the page's collection only covers the main thread), and reads the GPU process's video
memory from Windows' "GPU Process Memory" counters. Three 30-minute runs (Edge 158, RTX 5060,
Direct3D 11; another agent's browser tests shared the GPU, one loop dropped 813 frames):

| Growth, MB (after warm-up → last fifth) | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| Renderer plus GPU process private memory | +16 | +149 | +92 |
| GPU process video memory (dedicated) | +37 | +2 | -31 |
| GPU process textures and decoded frames (`gpu`, `skia`) | +21 | -19 | -4 |
| Renderer ArrayBuffer contents | +7 | -5 | +16 |
| Main heap | +0.4 | +0.4 | +0.4 |
| Accounted GPU memory | +11 | -2 | -5 |

- Nothing the app allocates grows. The GPU process's private memory is mostly its video memory
  (1,100-1,400 MB: textures, decoded frames and the hardware decoders' surfaces), which moves by
  80-100 MB from one sample to the next as cuts open and close decoders. Means of 36 samples
  still differ by up to 150 MB between runs of the same code.
- The rest of the renderer's growth (+50 to +75 MB in every run) is not held by the app: worker
  heaps not yet collected (`v8/workers` 104 → 131 MB, 58 MB after a forced collection;
  `WebGLQuery` objects from the effect timer and `MessageEvent`s, which a collection frees), and
  Blink heap pages kept after collection (`blink_gc/workers` 22 → 66 MB in a straight line) while
  the objects alive in them stay at 1-2.5 MB, the growing part being DevTools' records of the
  test's network requests (`NetworkResourcesData`, there because the test drives the browser).
- The renderer's ~2.4 GB is mostly the test's own way of reading media: by URL, where each open
  file keeps a 64 MiB read cache (the app reads files with an 8 MiB cache) and ArrayBuffers of
  about 580 MB in flight.
- The one step of the first run did not come back in 90 minutes of the same timeline. It came
  with that run's first dropped frames; video memory was not recorded then. The judged video
  memory row would show whether a repeat is the app's (one leaked 4K hardware decoder holds well
  over 128 MB of surfaces) or the browser's.

So the soak judges growth of: the main heap (8 MB), accounted GPU memory (96 MB), the GPU
process's video memory (128 MB, Windows only), its texture and frame allocators (64 MB), the
renderer's ArrayBuffers (64 MB) and objects alive in the workers after a collection (16 MB).
Private process memory is still recorded and printed, but not judged. A 30-minute run of the
new script passes: main heap +0.4, accounted GPU +3, video memory -9, textures and frames -19,
ArrayBuffers +3, objects alive in workers 3.0 → 6.7 MB (DevTools' request records again), with
private memory +59 MB (reported).

**For the owner to accept:** process memory reported, not judged, in favour of the rows above.
The alternative, an allowance on private memory wide enough for its noise (about 256 MB), would
pass a leak of up to about 14 MB a minute (256 MB between windows 18 minutes apart).

## Not settled: the picture-background flake

The `masks v18` scenario's picture-background check (MEMORY.md, 2026-12-10 log) was looked into
and is **not fixed**. Instrumented, it is one stretch of about 6 to 10 composites in a row
(300-600 ms) in which the clip drawn with the full mask program leaves nothing, while its layer
target holds the right picture, `getError` is 0 and the GL calls made are the same as in a good
composite; the next composites are right again. Measured as composites that differ from the
majority picture over 8 runs of the scenario (about 1,200-1,500 composites, 11-16 reads per
run), none of these changed it clearly: `gl.finish()` after the draw, a priming draw,
straight-line mask code, a program per mask variant, branch-free mask code, three.js uniform
caches cleared per draw, no cover drawing, no GPU-drawn 2D canvases or GPU rasterisation
(`--disable-accelerated-2d-canvas --disable-gpu-rasterization`: 5 soft failures, 47 of 1,368
composites off, against about 31 of 1,152 before). Earlier: `texelFetch` for the mask words and
an eager background upload. It is only seen on Direct3D 11 (not with `--use-angle=gl`) and it
gets more frequent when the machine is busy: three full `pnpm test:timeline` runs passed (43 of
43 each), but 40 runs of the scenario back to back in one browser (`--repeat 40`, a round every
4 s) failed 27 times, each time a preview read lacking a masked clip (the picture background,
the star with stroke and shadow, or "Shadow X changes the picture"). Nothing in the engine was
changed for it.

## Consequences

The nightly job needs the `gpu` runner (open, MEMORY.md). The baseline is one machine's numbers;
a new runner needs a new baseline. Measurements are in MEMORY.md's log of 2026-12-10.

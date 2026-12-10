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
  for 30 minutes (`--short`: 4) and fails on growth of the main heap (8 MB), accounted GPU memory
  (any) or renderer plus GPU process memory (64 MB) between the samples just after warm-up and
  the last fifth, on a stall, on errors or on frames left on loan.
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

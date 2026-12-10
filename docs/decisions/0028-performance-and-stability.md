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

## The picture-background flake: a driver workaround

The `masks v18` scenario's picture-background check (MEMORY.md, 2026-12-10 log) failed because,
for about 6 to 10 composites in a row (300-600 ms), the clip drawn with the full mask program left
nothing: its layer target held the right picture, `getError` was 0 and the GL calls were the same
as in a good composite. None of these changed it: `gl.finish()` after the draw, a priming draw,
straight-line or branch-free mask code, a program per mask variant, three.js uniform caches
cleared per draw, no cover drawing, no GPU rasterisation, `texelFetch` for the mask words, an
eager background upload, and turning off Chrome's program and shader caches.

What it is, as far as can be measured from a page:

- **The driver, not ANGLE or our calls.** With `--use-angle=d3d11on12` and `--use-angle=d3d11-warp`
  (the same ANGLE Direct3D 11 front end over other drivers) the scenario passed 8 of 8 each. The
  earlier "passes with `--use-angle=gl`" said nothing: in headless Edge that flag gives
  SwiftShader.
- **Not reproducible outside the app.** The same shader with the same uniforms in a bare page
  (up to 6,000 draws, paced or not, with a second busy context) never failed. Every GL call of a
  failing run, recorded in the render worker (4,462 calls with their pixel reads) and replayed in
  a fresh context, in a worker, on a presented canvas, paced, three pages at once and beside the
  real scenario, gave the recorded good pictures every time (11 failures in the recording, none
  in any replay). A second, bare context inside the app's own render worker, drawing the same
  program at the same moments, never failed while the app's context did. So no minimal
  reproduction could be made; the bad state is per context and not visible in the WebGL call
  stream.
- **It follows repeated uniform values.** Drawn six times in a row with identical uniforms, one
  draw returned the picture and the next nothing, in runs. A uniform that takes a new value on
  every draw (`uDrawSerial`, never negative) stopped it; the same uniform
  taking turns between 0 and 1 did not (7 of 40 failed, the same numbers as before). This is how
  a driver that builds shader variants for constant values it keeps seeing would behave; we
  cannot see inside the driver to confirm it.

Decision: the compositor gives every clip draw (plain and full mask programs alike) a value of
`uDrawSerial` never used before (`Compositor.passesFor`; read once at the start of `layerAt`).
With the full mask program alone given one, its empty draws stopped but the clip below it (plain
program) now and then went missing too (a star-with-stroke-and-shadow read off by a mean of 3.3,
max 214, 3 times in about 240 rounds); with every clip draw given one, none in 160 rounds.
Cost: one integer uniform per clip draw.

Measured with `--repeat 40` of the scenario in Edge on Direct3D 11 (RTX 5060, driver 621.01):
before, 12 of 40 failed (empty draws: picture background, star with stroke and shadow, text
mask; earlier runs 27 of 40). After: no empty draws; 32 of 40 passed, the 8 failures all the
one-step difference below. Three full `pnpm test:timeline` runs passed.

Left open: in some rounds (2-9 of 40), one preview read of the star with stroke and shadow
differs from export by one step on about 50 pixels (mean 0.000006-0.000007), the next read
matching export. It happens more often the more draws are given a new value (none in 28 good
rounds without the workaround, 1-2 of 40 with the full program only, 2-9 with every clip draw),
so it looks like the driver's other shader variant rounding differently. It is not a
neighbouring frame (those differ by a mean of 2.6-8.3), not the frame upload (converting
software-decoded frames to RGBA ourselves gave the same) and not a missing uniform upload in
any other pass (a new value per draw in every pass gave the same). The scenario's
preview-equals-export check is exact, so these rounds fail.

## Consequences

The nightly job needs the `gpu` runner (open, MEMORY.md). The baseline is one machine's numbers;
a new runner needs a new baseline. Measurements are in MEMORY.md's log of 2026-12-10.

# 0040. Scopes on the GPU in the render worker

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-10
- Slice: S6.4 (scopes)

## Context

S6.4 asks for a histogram, a waveform, an RGB parade and a vectorscope of the frame on screen,
and a magnifier, shown by the Colour layout. Done when the scopes update at the preview's frame
rate and add under 1 ms a frame. The frame lives in the render worker as a half-float texture;
the panels are React on the main thread. Reading the frame back to the page every refresh (a
1080p half-float frame is 16 MB) would cost far more than 1 ms and stall the GPU.

## Options

- **Read the frame back and count on the CPU.** Simple and exact, but tens of milliseconds a
  frame at 1080p, and a synchronous read stalls the pipeline.
- **Count on the GPU with compute.** WebGL 2 has no compute shaders; WebGPU would mean a second
  context and copying the frame between APIs.
- **Count on the GPU by scattering points.** One point per sample (no vertex data: the vertex
  shader reads the frame with `texelFetch` by `gl_VertexID`) drawn with additive blending into
  float targets, then small passes turn the counts into pictures, read back without waiting.
  Chosen.

## Decision

- The renderer computes the scopes after presenting a frame, only when the picture changed and
  only those on screen. With the panel hidden or no scope chosen, `setScopes(null)` frees
  everything: the renderer does no scope work and holds no targets. The cost of a frame's scopes
  shows in the renderer's stats (`scopes`) and the performance budget.
- **Sampling.** The frame is read on a grid of at most 384 columns × 192 rows (small frames
  whole), texel `floor((2i + 1) × size / (2 × count))` in integers on both sides. Columns give
  the waveform its detail. Rows only make the traces denser, but every sample is a blend, so
  there are half as many rows as columns. Levels are 8-bit code values of the frame as graded,
  luma is BT.709 on the encoded values, and the vectorscope bins are BT.709 Cb and Cr on
  256 × 256, centred so greys land on one bin whatever the rounding.
- **Counting.** The waveform target (columns × 256, R, G, B and Y′ in its four channels) serves
  the waveform (Y′), the parade (R, G, B) and the histogram. The histogram is the waveform's
  columns summed in two passes (slices of 16 columns, then the slices), not 256 bins hit by every
  sample. Scattering into 256 bins cost more than everything else together, and one long sum per
  level left the GPU idle. The vectorscope scatters into four copies of its bins by sample,
  added up when drawn, so a flat picture's samples do not all queue on one pixel. Counts are
  exact integers with 32-bit float blending (`EXT_float_blend`); without it, half floats are
  exact up to 2048 a bin, and the renderer says so (`exact`).
- **Pictures.** Display passes write only the strength of each point (0–255), four columns to
  a texel, because each scope's colours are fixed. The panel colours them from the scope tokens
  (`colourScope`). All parts of a frame (the histogram's counts and the three pictures, about
  270 KB) are read into one pixel buffer behind one fence and fetched once the fence has
  passed, at the start of a later refresh, before that refresh queues any work. Fetching a
  buffer is a round trip to the browser's GPU process, so it happens once a frame, not once per
  scope, and early in the refresh. At most two frames are in flight; a third is skipped and
  counted.
- **Panel.** A scopes panel left of the viewer (resizable, 200–640 px; hidden by default, shown
  by the Colour preset). Scopes are stacked histogram, waveform, parade, vectorscope; each is
  toggled from the panel's header (actions `scopes.*`), the choice kept in this browser
  (`renderly:scopes:v1`, waveform and vectorscope by default). Canvases are redrawn once per
  display frame when a new frame or size arrives. The plots stay dark in both themes (tokens
  `scope-*`) so faint traces read. The vectorscope has its 75% and 100% targets and the skin-tone
  line (123°). Layouts saved before this read the panel as hidden (`showScopes`, `scopes`).
- **Magnifier.** `viewer.magnifier` draws 15 × 15 of the frame's own pixels at 10 device
  pixels each around the pointer, over the presented picture only (it is never part of the frame
  or the export). It reads the centre pixel back the same way and the viewer shows its R, G, B,
  luma and position in sequence pixels.

## Consequences

- No schema change: scopes are view state and browser settings.
- Checked against a CPU reference (`scopesReference`, unit-tested on flat colour, a grey ramp,
  75% colour bars, a 1080p grid and out-of-range values). `pnpm test:golden` gives the GPU six
  known pictures (including 75% bars at 1080p, noise and a hue sweep). Every count matches: 0
  samples in another bin, totals equal, 32-bit counts. The panel pictures are within one step
  of the same pictures made on the CPU from the GPU's counts. This holds on the RTX 5060
  (Direct3D 11) and on SwiftShader, 274 of 274 golden checks each.
- Measured in Edge 158 on the RTX 5060, with other sessions using the same GPU:
  - `pnpm bench --only scopes` (4K60 H.264, all four scopes, 30 s): 59.6 fps minimum, 0 of
    1,766 frames dropped, every presented frame got its scopes. GPU 0.80 ms mean per frame (timer
    queries; 2.69 ms worst), worker CPU 0.46 ms mean.
  - `pnpm test:app --only scopes` (a 30 fps clip of flat colours, the worst case for blends on
    one bin): 30 scope frames for 30 presented each second. GPU 0.68–0.79 ms mean over three runs
    (worst 1.4–2.8 ms), worker CPU 0.68–0.71 ms. In this machine's 32-bit Chrome: GPU 0.68 ms,
    worker CPU 1.28 ms.
  - With the panel hidden, no scope frames and no scope targets.
- On the way to these numbers: the first version, with a 384 × 384 grid, a histogram scattered
  into 256 bins, RGBA pictures and one fetch per scope, cost 1.8 ms on the GPU and 2.1–2.9 ms on
  the CPU.
- The worst single frames are 2–3 ms on a GPU shared with other work. Timer queries on
  Direct3D 11 include other work interleaved on the GPU, so the means are the figure to judge.
  The nightly benchmark tracks `scopes.gpuMeanMs`.
- Not done: scopes of a region of the picture, a parade in Y′CbCr, false-colour views and
  zebras, the scope of the source rather than the frame as graded, a CIE chromaticity diagram.
  The magnifier is mouse-only (no keyboard way to move it over the picture).

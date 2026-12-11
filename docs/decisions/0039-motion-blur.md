# 0039. Motion blur on transforms: sample counts and where samples are averaged

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-10
- Slice: S5.6 (post-1.0 plan, phase 1, M5 Motion foundations)

## Context

A clip that moves, scales or turns by keyframes jumps from one frame to the next. A camera smears
such movement over the time its shutter is open. S5.6 adds that smear for movement made by the
transform (not for movement inside footage, which is S9.5's optical-flow blur).

Since S5.1 (decision 0033) every layer is placed by one matrix, so the blur is the same picture
drawn at several placements within the frame's exposure and averaged. The plan asks two questions
before building it:

1. How many samples does preview take, and how many export?
2. Are the samples averaged in display space or in linear light?

## Options

**Samples.**

- *A fixed count.* Simple, but 4 samples leave visible copies on a fast turn and 16 cost four
  times as much on a slow drift.
- *A count per sequence, the same everywhere.* Preview equals export, but a heavy blur can make
  preview drop frames on a small machine.
- *A count per sequence for export; preview at full quality uses it too, and lower preview
  qualities use a share of it.* Preview quality (S2.11) already lowers the picture's size to keep
  playback smooth, Auto included. Tying the sample count to it reuses that control and its
  wording, and at Full preview still equals export.

**Where samples are averaged.**

- *Linear light.* Bright highlights streak as they would on film. But Renderly composites and
  grades in display space (spec §10.1, decision records of S2.3 and S2.6); a blur in linear light
  would be the only stage that converts, a clip with blur and opacity 1/2 would no longer look
  like the same clip at half its samples, and the CPU reference would need the conversion too.
- *Display space.* Each sample is the clip as the compositor draws it now (keyed, graded,
  masked), premultiplied, and the samples are averaged before opacity and blend. It is what a
  stack of N copies at weight 1/N would give, matches every other stage, and needs no conversion.

**Where the average is taken.**

- *N draws into an accumulation picture, added with weight 1/N.* The GPU would add into a
  half-float picture, whose 11-bit mantissa loses up to about a step over 16 additions, and a
  blend mode or mask would need the accumulated picture drawn once more.
- *One draw that loops over the N placements in the shader.* The sum stays in 32-bit float, the
  result goes through opacity and blend exactly as a single sample does, and the CPU reference
  averages the same samples in double precision.

## Decision

- **Settings.** Each clip's `transform` component gains `motionBlur` (default off). Each sequence
  gains `motionBlur: { shutter, samples }`: the shutter angle in whole degrees, 1 to 720
  (default 180, half a frame), and the export sample count, 2 to 16 (default 8). Schema version
  24; the 23 → 24 upgrade gives every sequence the defaults and leaves clips off.
- **Times.** Samples are centred on the frame: sample i of N sits at
  `t + round(frame × shutter × (2i + 1 − N) / (720 × N))` flicks, an integer computed from
  integers with one rounding, so it is the same on every machine. The clip's keys are evaluated
  at those times (core `motionPlacements`), and each placement becomes a matrix through
  `layerMatrix` (core `motionMatrices`). A clip whose placement is the same at every sample (no
  keys on position, scale, rotation or anchor, or holding still) draws once, unblurred.
- **Preview and export.** Export always uses the sequence's count. Preview uses it at Full
  quality, and at 1/2 and 1/4 quality half and a quarter of it, rounded up, at least 2
  (`previewSamples`). The viewer's quality menu and the performance HUD say how many samples the
  preview takes when it takes fewer. At Full, preview equals export.
- **Averaging.** In display space, premultiplied, in one draw: the layer programs loop over up to
  16 inverse matrices (`uSampleFromFrame`), sample, key, grade and mask each placement, sum in
  32-bit float, divide by N, then apply matte view, opacity and blend once. A clip that draws
  once uses the same loop with one matrix, so unblurred pictures are unchanged.
- **Where it applies.** Video, sticker and transition clips. A clip with pack effects is blurred
  when it is placed for its effects, so its effects run over the blurred picture; its mask is
  then applied at the frame's own placement, after the effects, as before.
- **Not now.** Text clips and text masks are drawn placed in the frame by the text engine and are
  not blurred. Adjustment layers have no placement. Blur from movement inside footage is S9.5.

## Consequences

- One number per sequence decides quality; preview quality, Auto included, trades it for speed
  with no new control.
- The blur costs N times the clip's sampling, keying and grading, and only on clips that move.
  Clips without blur run the same programs with one sample.
- If a later colour slice adds a linear working space (M6), the average moves with it: it is one
  loop in two programs and one function in the reference.
- The graph hash and the frame hash include the switch and the settings (and, for a blurring
  clip, its time), so the editor sends the engine an update when either changes.

## Measured (Edge 158, RTX 5060)

- Golden frames (`pnpm test:golden`): eight blur cases (a fast slide at 180° with 8 samples, 360°
  with 16, 2 samples, a spin at 270° with 12, a graded, ellipse-masked clip multiplied at 80%, a
  star mask with stroke and shadow, the half-quality 4 of 8, a clip holding still past its last
  key) within 1 step of the CPU reference on the GPU; on SwiftShader the same, except the star
  with stroke and shadow at 3 steps, as the same star without blur on main. Frame N cold equals
  frame N after playing from 0, and the blur changes the picture.
- Preview at full samples equals export (max 0): `pnpm test:app --only "motion blur"`.
- `pnpm bench`: a full-frame 1080p60 layer sliding every second plays at 59.6 fps minimum with 0
  dropped with 8 samples at 180° and with 16 at 360°, as without blur; the render worker's time
  per refresh stays 0.2-0.5 ms. Every other row is at its baseline.

# 0036. Colour depth: curves, HSL bands and colour wheels

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-10
- Slice: S6.1 (curves), S6.2 (HSL), S6.3 (colour wheels)

## Context

The grade of S2.6 has fourteen sliders and a LUT. M6 adds the controls a colourist reaches for
next: per-channel curves, eight hue bands that change hue, saturation and lightness, and
lift/gamma/gain/offset wheels. Each needed a stored form, a place in the grade's fixed order, a
shader stage that the CPU reference (`packages/engine/src/reference.ts`) mirrors for golden
frames, and inspector controls. One schema version holds all three.

## Options

- **Where the stages sit.** Wheels before or after the tone curve; curves before or after HSL.
  Wheels are a balance tool, so they belong early, on the picture as the white balance and
  exposure leave it; curves and HSL are shaping tools that look at the balanced picture.
- **Curve model.** Bézier handles per point (more control, overshoot, a second editor) or the
  monotone cubic of pack curve parameters (`evaluateCurve` in `@renderly/packs`: never
  overshoots, same editor, same data as effect curves). The monotone cubic was chosen.
- **Curves on the GPU.** Evaluate the spline per pixel (cost grows with points) or bake it to a
  lookup when a point changes. Baked: 1,024 entries a channel in one RGBA float texture.
- **HSL weighting.** Hard bands (banding at the edges), Gaussian bumps (weights do not sum to 1,
  so a change to every band is not the same as a global change), or smoothstep weights between
  neighbouring band centres (sum to 1 everywhere, no edges).
- **Wheels.** Our own formulas, or the published ASC CDL (slope, offset, power, v1.2). The CDL
  was chosen: it is a public standard, so the reference implementation is the formula itself.

## Decision

- **Order** (spec §10.1, display space): sharpen → LUT → white balance and exposure → **wheels
  (one CDL)** → tone curve (the S2.6 sliders) → **curves (luma, then R, G, B)** → **HSL bands** →
  saturation and vibrance → vignette → grain.
- **Schema version 21** (`upgrade20to21` changes nothing stored): three components, each
  optional on a clip or adjustment layer.
  - `curves`: `luma`, `red`, `green`, `blue`, each 2-32 points `[x, y]` in 0..1, x strictly
    increasing, first x 0 and last x 1; default the straight line. Not keyframed. Command
    `curves.set { clips, channel, points }` (one undo step; a drag is one gesture).
  - `hsl`: eight bands `red`, `orange`, `yellow`, `green`, `aqua`, `blue`, `purple`, `magenta`,
    each `[hue, saturation, lightness]` in -1..1, keyframable through `component.setMany` and the
    keyframe commands like the transform's pairs.
  - `wheels`: `lift`, `gamma`, `gain`, `offset`, each `[x, y, luminance]`, the point inside the
    unit disc, luminance -1..1, keyframable.
  The evaluator hands a part on only when it changes the picture, so frames of older projects
  hash and draw as before.
- **Curves.** Monotone cubic, baked to 1,024 entries (R, G, B curves in RGB, luma in A) when the
  grade is planned. The luma curve moves all three channels by f(Y') − Y' (Rec. 709 luma),
  keeping Cb and Cr; then each channel goes through its own curve. Baked against exact stays
  under 0.01 of an 8-bit step.
- **HSL.** Hue from the hexcone, band centres 0, 30, 60, 120, 180, 240, 270, 300°; each band's
  weight is a smoothstep between its neighbours' centres, so weights sum to 1. Hue turns ±30°,
  chroma scales by 1 + s, lightness moves ±0.25 faded in by smoothstep(0, 0.25, chroma), chroma is
  kept inside what the lightness allows; greys are untouched. A 0.05° hue sweep moves the result
  less than 0.01 of a step between neighbours (no banding).
- **Wheels.** A wheel's amount per channel is the hue its point faces (red at the top,
  clockwise) minus that hue's Rec. 709 luma, normalised to a largest channel of 1, times the
  point's distance, plus its luminance. Lift L = 0.25 × amount (at most 0.95), gain G = 2^amount,
  gamma P = 2^−amount, offset O = 0.2 × amount; composed into one CDL: slope (1 − L)·G, offset
  L·G + O, power P, out = clamp(in · slope + offset)^power.
- **Interface.** The Colour tab gains Colour wheels, Curves and HSL sections after Adjust. The
  wheel is a new design-system control (`ColourWheel`, `docs/design-system/components/
  colour-wheel.md`): it moves by the pointer's movement, Shift follows a tenth of it, arrows step,
  double-click centres. Curves reuse the curve editor with a channel switch; HSL is a band
  select and three property rows.

## Consequences

- Golden frames (`pnpm test:golden`, Edge on an RTX 5060 and SwiftShader): 21 new cases (five
  curves, each band and all bands, each wheel and all wheels, a full grade on a turned letterboxed
  layer, an adjustment layer at 70%) all within 1 step of the CPU reference on the GPU (mean
  0.02-0.08) and on SwiftShader (the turned letterboxed case 3 at most); every earlier case
  unchanged; 289 of 289 pass on both.
- `pnpm bench --only graded` now plays 4K60 with every stage including curves on all channels,
  all eight bands and all four wheels: 0 of 1,133 frames dropped, 59.6 fps minimum.
- Curves are not keyframable; animating a curve needs point matching between keys and waits for
  a request.
- HSL bands and wheels store values in -1..1; their scaling (30°, 0.25, 2^x, 0.25 and 0.2) is
  fixed here. Changing it would change old projects' pictures, so it needs a new schema version
  whose upgrade rescales the stored values.

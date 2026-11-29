# 0003. The declarative pack runtime: where effects run, and builtin.color

- Status: Proposed
- Date: 2026-11-29
- Slice: S3.2

## Context

S3.2 runs tier-1 pack effects (JSON and GLSL, docs/packs/format.md) in preview and export with
one code path, and moves the M2 colour tools onto the same runtime as `builtin.color`, with their
golden frames unchanged. Three questions had to be settled:

1. Where a clip's pack effects run among the stages a clip already has (S2.6, S2.7: source →
   chroma key → grade → mask → opacity → blend), and in which coordinates.
2. How `builtin.color` can be an item of the runtime when its pass reads values the format cannot
   express (a 3 × 3 white-balance matrix, a 1,024-point tone curve, a 3D LUT) and its golden
   frames must not change.
3. What "time" is for an effect, so frame N is the same however it was reached (AGENTS rule 4)
   and the preview (which refreshes between frames) shows what export renders.

## Options

Coordinates of clip effects:

1. **The clip's own picture** (layer space, before its transform): effects scale and turn with
   the clip. But the chroma key and the grade are applied as each output pixel samples the clip;
   running effects before the sampling would put them before the key, or force the key and the
   grade into layer space too, which changes the key, mask and colour golden frames of every
   turned or scaled clip (grain, for one, is seeded by the output pixel since S2.6).
2. **The frame** (output space, after the clip is placed): the clip is drawn as it sits in the
   frame, keyed and graded, into a picture of the output size; the effects run over that picture;
   the result is drawn with the clip's mask, opacity and blend mode. An effect on a clip is then
   the same as an adjustment layer over that clip alone; `u_resolution` is the output size (as
   the format says) and point parameters are fractions of the frame (as the format says).

`builtin.color`:

1. **A real pack** (pack.json and a shader): impossible in format version 1 (no matrices, no
   3D textures, no host-computed values).
2. **An app-only item of the runtime**: the same program type as a pack item, with its pass
   assembled the same way (version line, host inputs, prelude), but with uniforms of its own that
   the host binds. Run as a pass over a picture where it stands alone, and fused into a clip's
   sampling where it is the clip's first stage.

Time:

1. **The playhead as it is** (any flick): smooth in preview, but a refresh between two frames
   shows a picture export never renders.
2. **Whole frames of the sequence**: `u_frame` is the frame the clip time falls in, `u_time` that
   frame's start in seconds.

## Decision

- A clip's stack is source → chroma key → `builtin.color` (its `lut` and `adjust` components)
  → its pack effects → mask → opacity → blend. Pack effects run in the frame (option 2), in slot
  order (filter, adjust, grade, stylize); within a slot, in the clip's order (the user's).
  `builtin.color` fills the filter and adjust slots and always comes first, so a pack effect that
  declares the filter or adjust slot runs after the built-in colour, not before it. Effects may
  reach past the clip's edges (a glow); the crop applies before them, the mask after.
- An adjustment layer runs `builtin.color` as a runtime pass over everything below it, then its
  pack effects, and mixes the result in by its opacity.
- `builtin.color` is an app-only runtime item (`builtin.color/color@1.0.0`, slot adjust): its
  GLSL is the S2.6 grade unchanged, its extra uniforms are bound by the host. Projects keep their
  `adjust` and `lut` components; nothing stored changes.
- Effect time steps by whole frames of the sequence (option 2). `u_seed` comes from the clip's
  and the effect's ids; `u_random` from the seed and the frame.
- The effect component (schema version 9) names its item as pack/item@version; the project's
  `packs` list pins each pack's content hash.

## Consequences

- Golden frames are unchanged for every clip with colour (the fused path is the S2.6 shader). The
  adjustment-layer case changes by at most one 8-bit step on 6.7% of its pixels (hardware) and
  3.9% (SwiftShader), from the extra half-float picture between the grade and the mix; it is
  still within one step of the CPU reference, with no outliers.
- An effect on a scaled-down clip works at the output's resolution, not the clip's: a blur of
  10 px is 10 px of the frame. Effects that should scale with the clip need a parameter for it.
- A clip with pack effects costs two more full-frame draws (placing it, drawing the result) and a
  picture of the output size.
- A pack effect cannot run before the built-in LUT or adjust. If packs need that (a technical
  LUT before a grade), `builtin.color` can be split once sharpening moves after the LUT, which
  would change pictures and needs its own golden update.
- Effects step at the sequence's frame rate in preview too, so a 24 fps sequence on a 120 Hz
  display shows each effect frame five times, as export does.

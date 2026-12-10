# 0030. Launch content: generated filters, the five last POC transitions, items added at 1.0.0

- Status: Proposed
- Date: 2026-12-10
- Slice: R.5 launch content (spec §9.6, §17 item 6)

## Context

Spec §9.6 asks for the effects and the 16 transitions of the owner's transitions proof of
concept, ported to packs, plus a starter set of filters, caption styles and text animations. The
owner's bar for 1.0 (2026-12-10) is a small starter set, not a large library. Before R.5, 11 of the
16 POC transitions were ported (8 declarative in `builtin.transitions`, 3 scripted in
`builtin.scripted`); cube, page curl, mosaic, pixel sort and feathers were missing. There were no
filters (LUT looks) in any built-in pack.

## Decision

1. **Filters are generated from our own colour math.** `builtin.filters` 1.0.0 holds eight looks
   (Golden Hour, Overcast, Slide Film, Bleach Bypass, Dusk, Black and White, Pastel, Moonlight),
   each a 25-point `.cube` written by `scripts/make-filter-luts.mjs` from `scripts/filter-luts.mjs`:
   white balance in linear light, exposure, a highlight roll-off, an optional channel mix, a
   logistic tone curve, saturation and vibrance, split toning that keeps luma. No table is copied,
   converted or derived from anyone else's LUTs, presets or products. A unit test fails when the
   committed files differ from what the script writes. 25 points (about 330 KB a file, 2.6 MB in
   all) instead of 33 (970 KB): the largest trilinear error measured is 2.9 steps of 255 against
   2.1.
2. **Cube, page curl and mosaic flip are declarative** (`builtin.transitions`): each is one
   fragment shader that ray-casts its geometry (a turning box with a floor reflection, a rolled
   cylinder, a wall of tiles turned by a wave), written for Renderly from the POC's look, not its
   code.
3. **Pixel sort and feathers are scripted** (`builtin.scripted`). Pixel sort needs a different
   number of passes as the threshold moves (a bitonic network down every column, 56 to 111
   passes at 1080p) and exact span indices, which a declarative pack's fixed passes cannot give.
   Feathers are 1,296 instanced quads with depth in a perspective camera; a single fragment shader
   would only approximate them. Both run inside the scripted budgets (1080p, Edge, RTX 5060:
   pixel sort 2.6-3.0 ms a frame mean, feathers 1.4-1.5 ms) and pass the determinism check in both
   sandboxes. Pixel sort sorts a picture half the output's width and the largest power of two of
   rows no more than half its height: at full width it cost 6.6 ms a frame. So it is no longer the
   POC pixel for pixel (the POC match in `pnpm test:scripted` is reported for it, not gated); it
   also keeps tied pixels as a permutation where the POC copied one over the other.
4. **New items go into the built-in packs at 1.0.0, without a version bump.** Projects name
   built-in items by `pack@version` with no hash pin, and items are only added, never changed, so
   every existing project keeps working; a bump would leave old projects naming a version the app
   no longer ships.
5. **Scripted items stay out of the library until scripted packs are offered (M7).** Pixel sort
   and feathers have previews (the previews page now renders `packs/scripted` through QuickJS) but
   people cannot pick them at 1.0. The 16 POC transitions are ported; 14 of them can be used.

## Consequences

- The filters are reproducible and reviewable as code; changing a look means changing the script
  and regenerating, never editing a table by hand.
- Two transitions wait for M7 to reach people. If the owner wants them at 1.0, scripted
  first-party items would need a place in the catalogue before M7.
- Three packs through the public pull-request path from outside contributors (part of the launch
  bar) are not part of this decision and stay open.

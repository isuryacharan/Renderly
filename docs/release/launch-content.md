# Launch content review (release slice R.5)

Every item of the app's own packs (`packs/builtin/*` and `packs/scripted`), reviewed for 1.0
against the spec's launch bar (§9.6, §17 item 6): frame time at 1920 × 1080 against the 4 ms
budget, the determinism check, a transition's ends, and a look at its preview. Decision record:
`docs/decisions/0030-launch-content.md`.

Made 2026-12-10 on the R.5 branch, headless Edge 158 on an RTX 5060 (ANGLE, Direct3D 11).

## How it was measured

- **Frame time, determinism, ends:** `PORT=5904 node scripts/review-builtin-items.mjs`. It runs
  the registry's own browser check (`checkItem` in `apps/spike/src/previews-page.ts`) on every
  item. Frame time is what the item adds to a 1080p frame: the median of 20 frames with the item,
  minus the median without it, at the middle of the item. The page's readback is included, so
  this is a ceiling, not GPU time alone.
- **Noise:** other sessions shared this GPU throughout (about 45 % busy without us, by
  `nvidia-smi`), and a single run of one item moved by up to 2 ms. So:
  - every item was run three times in two full passes;
  - the items near the budget were run seven more times;
  - the tables give the median, and for the costly items also the best run. Other work on the
    GPU only ever adds time, so the best run is the nearest to the item's real cost.
- **Determinism:** frame N rendered cold equals frame N after playing from 0, byte for byte.
- **Ends (transitions):** the largest 8-bit difference from the plain outgoing clip at progress
  0 and from the plain incoming clip at progress 1. Both are 0 for every transition.
- **Other checks:**
  - `pnpm test:golden`, on the GPU and on SwiftShader, covers every `builtin.transitions` item:
    ends within 1 step, the middle differing from both clips, frame 13 cold equals frame 13 after
    0-12. All 268 checks pass on both.
  - `pnpm test:scripted --bench` covers the scripted pack in both sandboxes.
  - `renderly-pack check --builtin` runs the registry's pull-request checks on the built-in packs;
    see "Registry checks" below.
- **Previews:** every still is on one contact sheet, which the owner approved on 2026-12-10.
  Each new item's video was also read frame by frame.

Status: **pass**, or **fixed** (changed in R.5 to pass), or **note** (passes, with something the
owner should know).

## Transitions (`builtin.transitions` 1.0.0)

| Item | 1080p ms (median, 2 passes) | 7 more runs (median / best) | Determinism | Ends | Status |
|---|---|---|---|---|---|
| Crossfade | 1.92, 0.43 | 1.07 / 0.30 | pass | 0, 0 | pass |
| Dip to Colour | 0.70, 0.99 | | pass | 0, 0 | pass |
| Wipe | 2.33, 1.08 | | pass | 0, 0 | pass |
| Slide | 2.32, 0.27 | | pass | 0, 0 | pass |
| Zoom Pull | 3.66, 4.91 | 3.17 / 2.55 | pass | 0, 0 | note: near the budget |
| Spin | 2.62, 2.27 | | pass | 0, 0 | pass |
| Digital Glitch | 1.02, 2.66 | | pass | 0, 0 | pass |
| Liquid Ink | 3.68, 4.04 | 3.78 / 2.50; again 4.65 / 3.43 | pass | 0, 0 | note: over the budget under load |
| Black Hole | 1.49, 1.22 | | pass | 0, 0 | pass |
| Hyperspace | 1.98, 1.28 | | pass | 0, 0 | pass |
| ASCII Decode | 2.13, 0.91 | | pass | 0, 0 | pass |
| Fire Burn | 3.07, 3.34 | 2.88 / 1.91 | pass | 0, 0 | pass |
| Cube (new) | 1.91, 1.06 | | pass | 0, 0 | pass |
| Page Curl (new) | 1.07, 1.12 | | pass | 0, 0 | pass |
| Mosaic Flip (new) | 3.42, 3.02 | 3.75 / 2.80 → after the fix 1.15 / 0.60 | pass | 0, 0 | fixed |

- **Mosaic Flip, fixed.** It tested a ray against 25 tiles per pixel, turning the ray into each
  tile's frame first. A ray that misses a tile's bounding sphere now skips that tile. The sphere
  is the same however the tile turns, so the test is conservative: the preview's decoded frames
  are identical before and after. Cost went from 3.75 to 1.15 ms.
- **Liquid Ink, note.** Its median was 3.68 and 3.78 ms in two passes and 4.65 ms in a third,
  taken while the GPU was busiest. One `renderly-pack check` run timed it at 4.79 ms. The best runs
  (2.50, 3.43 ms) are under the budget. The cost is fractal noise: about 35 noise lookups a pixel,
  three distance fields for its gradient, plus a flow field.
  - It is a shipped item (`builtin.transitions` 1.0.0), and rule 7 says a shipped version never
    changes. So R.5 leaves it as it is.
  - A cheaper version would skip the gradient where the pixel is far from the ink's edge. It is
    within a step of today's picture, but not identical, so it is a new version.
  - Built-in packs are named by version only, so shipping a new version needs a decision from the
    owner first.
- **Zoom Pull, note.** It is under the budget except in the one busiest pass (4.91 ms); its seven
  further runs were 2.55 to 4.24 ms.

## Scripted transitions (`builtin.scripted` 1.0.0; not offered until M7)

| Item | 1080p ms (median, 2 passes) | 7 more runs (median / best) | `test:scripted --bench` (QuickJS, mean / p95) | Determinism (both sandboxes) | Ends | Status |
|---|---|---|---|---|---|---|
| Glass Shatter | 2.28, 1.11 | | 1.59 / 2.82 | pass | 0, 0 | pass |
| Particle Disintegrate | 2.18, 1.22 | | 1.52 / 2.23 | pass | 0, 0 | pass |
| Smoke | 1.85, 2.98 | 1.13 / 0.45 | 3.70 / 6.15 | pass | 0, 0 | note: p95 |
| Feathers (new) | 2.07, 2.77 | 1.19 / 0.69 | 1.41 / 2.10 | pass | 0, 0 | pass |
| Pixel Sort (new) | 4.24, 4.98 | after the fix 2.25 / 1.39 | 4.41 p95 → after the fix 2.57 / 3.80 | pass | 0, 0 | fixed |

The bench numbers are whole frames (composite and GPU, the clips included), not what the item
adds.

- **Pixel Sort, fixed.**
  - First version: a full-width sort, 6.6 ms a frame mean.
  - Half width and half height: 2.6-3.0 ms mean in the bench, but a QuickJS p95 of 4.41 ms, and
    4.24 / 4.98 ms added in the review.
  - Now it sorts half the width and the largest power of two of rows no more than a quarter of the
    height (256 at 1080p, 512 at 2160p): 91 passes while both clips sort, down from 111.
  - The sort is drawn back with linear filtering and the streaks run down the columns, so the look
    is the same at preview size (frame strips compared).
  - QuickJS p95 is now 3.80 ms; review median 2.25 ms, best 1.39 ms.
  - It no longer matches the proof of concept pixel for pixel. `pnpm test:scripted` reports that
    match for Pixel Sort and does not gate on it.
- **Smoke, note.** Its p95 whole frame is 6.15 ms in the bench, as it was before R.5. Its added
  cost in the review is 1.1 ms median. Not changed (a shipped item).

## Effects (`builtin.effects` 1.0.0)

All 15 effects pass. Every one is deterministic, and the most any one added in either pass was
0.82 ms (registry check: worst 1.54 ms).

| Item | 1080p ms (2 passes) | Status |
|---|---|---|
| RGB Glitch | 0.00, 0.00 | pass |
| FPS Lag | 0.14, 0.00 | pass |
| Film Grain | 0.00, 0.82 | pass |
| Light Leaks | 0.75, 0.01 | pass |
| Dust and Scratches | 0.38, 0.73 | pass |
| VHS Tape | 0.10, 0.69 | pass |
| Vignette | 0.46, 0.00 | pass |
| Cinema Bars | 0.57, 0.00 | pass |
| Warm Film | 0.23, 0.00 | pass |
| Teal and Orange | 0.26, 0.00 | pass |
| Faded Vintage | 0.00, 0.09 | pass |
| Noir | 0.23, 0.18 | pass |
| Cyberpunk | 0.11, 0.76 | pass |
| Colour Isolation | 0.63, 0.00 | pass |
| Lens Flare | 0.00, 0.45 | pass |

A time of 0.00 means the item cost less than the noise of the frame without it.

Preview look: the stills of Film Grain, Dust and Scratches, RGB Glitch, VHS Tape, Faded Vintage
and Vignette show little at 192 × 108. Their moving previews show them. This is the owner's
"later" item, choosing preview footage per effect. The owner approved the stills as they are.

## Filters (`builtin.filters` 1.0.0, new)

Golden Hour, Overcast, Slide Film, Bleach Bypass, Dusk, Black and White, Pastel, Moonlight: all
**pass**.

- Every filter is deterministic.
- They run in the compositor's existing LUT stage, so they cost what any 25-point LUT costs; the
  previews page does not time filters.
- The tables come from `scripts/make-filter-luts.mjs`. Its unit test checks for each look:
  - the files equal what the script writes;
  - the grey ramp is monotone;
  - black stays dark and white stays light;
  - the look changes the picture;
  - Black and White has no colour;
  - warm and cool go the right way.
- The `library tabs` scenario of `test:timeline` lists them in the LUTs tab and applies one
  through commands, with export equal to preview.

## Text animations (`builtin.text` 1.0.0) and caption styles (`builtin.captions` 1.0.0)

- **Text animations:** all 20 are deterministic. The most any one added was 1.22 ms (registry
  check: worst 2.02 ms). All **pass**.
- **Caption styles:** all 6 are checked by the golden page's determinism cases, not by the
  previews page. The registry check passes their pack.

## Presets (`builtin.presets` 1.0.0) and stickers (`builtin.stickers` 1.0.0)

- **Presets:** 9 animations, 5 curves and 5 adjustments. They are data applied through commands
  and draw nothing of their own.
- **Stickers:** 3 stickers. They are covered by golden frames (S3.10).

Both packs pass the registry's checks, including determinism. Neither has a rendered preview: the
app shows them with an icon or their own picture.

## Registry checks (`renderly-pack check --builtin`)

`renderly-pack check` refuses the reserved `builtin.` ids, as it must for community packs. R.5
adds `--builtin`, which accepts them, for checking the app's own packs laid out as a registry.

- A registry run never sets `--builtin`. A unit test checks that a `builtin.` id is still refused
  without it and accepted with it.
- Run on a copy of the built-in packs (`packs/builtin.<name>/`, `--published none`): captions,
  effects, filters, presets, stickers and text pass every check.
- Transitions passed every check but frame time: Liquid Ink measured 4.79 ms in that run (see
  above).
- `builtin.scripted` cannot be checked this way:
  - pack format 1 has no scripted item type until scripted packs are offered (M7);
  - its licence files for the simplex noise (MIT) name the noise's home page, which the URL check
    refuses.
  - `pnpm test:scripted` checks it instead.

## Not done

- **Liquid Ink's cost:** accepted as it is for 1.0 by the owner (2026-12-10). A cheaper version
  would need a new version of `builtin.transitions`; measure it again on the `gpu` runner.
- **Three packs from outside contributors** through the public pull-request path (part of the
  launch bar). Nobody outside has sent one yet.

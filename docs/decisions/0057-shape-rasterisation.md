# 0057. Shape rasterisation

- Status: Accepted (on the owner's behalf while the owner was away, 2026-12-13)
- Date: 2026-12-13
- Slices: S10.1 (spike) and S10.2 (vector geometry), post-1.0 plan, phase 3, M10 Vector graphics

## Context

Shape layers need fills, strokes and gradients that stay sharp at any zoom, look the same in
preview and export, and can be checked against the CPU reference within a step. Two ways were
tried: summing signed areas on the GPU, and drawing with the browser's 2D canvas and uploading the
result as a texture.

## Decision

**Signed-area coverage, summed on the GPU.** Geometry is worked out on the CPU in `@renderly/vector`
(no DOM, no GPU): curves become straight lines within 0.05 output pixels, strokes become outlines.
Each line is one instanced quad over its pixel columns, down to the bottom of the paint's
rectangle; each pixel adds the exact signed area of itself that lies below the line, with
additive blending into a one-channel 32-bit float picture. Over a closed outline the sum is the winding number times
the part of the pixel covered, so the rule is arithmetic: non-zero is `min(1, |sum|)`, even-odd a
triangle wave of period 2. A second instanced draw lays each paint's colour or gradient over the
shape's picture, in order.

- Each paint has its own rectangle of the sums, packed in shelves, so paints that overlap in the
  frame do not mix. Paints that do not fit together take another batch.
- Lines are cut to the frame before they are drawn. What is above it becomes its top edge; what is
  below or beside it adds nothing.
- Strokes wind one way whatever way the path runs, so a stroke that crosses itself stays solid.
- Where 32-bit floats cannot be blended (`EXT_float_blend` missing), the sums are 16-bit floats,
  about 1/2048 coarse near 1.
- `reference.ts` `shapePicture` is the same sum in double precision on the CPU. Unit tests compare
  it with counting points inside the outline.

## Measurements

Edge 158, 1920 × 1080, RTX 5060 on Direct3D 11, with other sessions using the machine. Each shape is
drawn into a picture of its own, as layers are. Milliseconds a frame, geometry included.

| Case | Lines per shape | Coverage | Canvas on the GPU | Canvas in software |
|---|---|---|---|---|
| 300 stars of 100 px | 294 | 15.5 | 123 | 3,111 |
| 300 stroked stars of 100 px | 777 | 30.5 | 89 | 2,901 |
| One star, full frame | 938 | 0.75 | 0.69 | 17 |
| One star, zoomed 80 times | 459 | 0.73 | 0.75 | 12 |
| Five-pointed star crossing itself, even-odd | 5 | 0.16 | 0.72 | 10 |
| 400 curves crossing each other, even-odd | 38,559 | 7.0 | 1.6 | 89 |
| The same, stroked | 81,269 | 21.6 | 0.87 | 45 |

The canvas times moved by up to two times between runs; the order did not change. Of the 15.5 ms
for 300 stars, about 5 are drawing and the rest geometry made again for every frame. Shapes that
only move can keep their outlines. (Plain shapes are since drawn together, straight over the
composite, and their outlines are quicker to make: decision 0058, "Measured".)

| Compared with the CPU reference, alpha, 8-bit steps | Coverage | Canvas in software |
|---|---|---|
| Largest difference on the GPU | 1 | 75 to 255 |
| Largest difference on SwiftShader | 1 | the same |

The canvas differences are its anti-aliasing. On a straight edge whose true coverages are 36 and
36 of 255 on the two mirrored sides, the software canvas gave 78 and 2 and the GPU one 0 and 64:
it has four levels there. The two kinds of canvas also differ from each other, so a frame would
depend on the machine.

On SwiftShader coverage is slower than a software canvas (57 ms against 8 for the full-frame star,
20 ms against 7 for a small one). That is the fallback for machines without a GPU and for CI.

## Known limits

- Inside one pixel, parts that overlap add up. Where two lines of an outline cross in a pixel, or a
  stroke passes over itself, that pixel can be more covered than it should (non-zero), and where
  the winding number goes from 2 to 0 its edge is harder. Counting points puts this at 16 pixels
  or fewer (of the half checked) on a five-pointed star crossing itself at 42 px.
- Cost grows with lines times the height below them. Outlines with tens of thousands of lines
  (a detailed map, a traced picture) cost more than on a canvas.

## Alternatives

- **The 2D canvas.** No code of our own, and faster for very dense paths. Refused for its coarse
  and machine-dependent edges, the upload of a whole picture a layer, and a second renderer whose
  pixels cannot be checked.
- **Distance fields**, as text has: they round corners, and would be made again at every change of
  a path.
- **Multisampled triangles**: need a tessellator and give 4 to 8 levels at an edge.
- **Stencil then cover**: the same levels, and a stencil the half-float targets do not have.

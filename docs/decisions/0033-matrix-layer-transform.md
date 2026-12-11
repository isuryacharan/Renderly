# 0033. Matrix layer transform: one 3 × 3 matrix places every layer

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-10
- Slice: S5.1 (post-1.0 plan, phase 1, M5 Motion foundations)

## Context

Until now a layer's place in the frame has been worked out from separate fields: position,
per-axis scale, rotation, anchor and mirroring. Five pieces of code each wrote the same mapping
out by hand:

- the compositor's shader, backwards, once per output pixel;
- the CPU reference (`reference.ts`, `layerPosition`), backwards;
- text placement (`text-scene.ts`, `textView`), forwards;
- text masks (`mask-text.ts`), forwards;
- the viewer's handles (`apps/editor/src/viewer/overlay.ts`), both ways.

The post-1.0 plan adds things that do not fit separate fields. Parenting and nulls (S7.3) put
one transform inside another. A camera (S7.4) moves every layer below it. Motion blur (S5.6)
draws the same picture at several sub-frame placements. Corner pin and 2.5D layers (M14) need a
projective map. Each would otherwise mean changing all five copies again.

The plan asks two questions before this slice is built:

1. Should the transform be affine now, with a 3 × 3 type?
2. How do pack effects learn the layer's scale under a camera?

## Options

**Where the matrix lives.**

- *A matrix field in `LayerTransform`, filled in by core.* This matches the plan's wording.
  However, `transformAt` would need the frame's size, and every place that builds a transform
  from parts would have to keep the field in step with the others. That includes `toTransform`,
  the golden cases, caption placement and text masks. A stale matrix would draw the wrong place
  with no error.
- *One pure function, `layerMatrix(transform, width, height)`, in core.* Every drawing path
  calls it, and none of them reads the separate fields to place a layer. The fields stay the
  clip's own values, which are what the inspector and the viewer handles edit. Parenting and the
  camera (M7) compose further matrices in front of this one.

**The space the matrix works in.**

- *Fractions of the frame.* This is independent of the frame's size. However, rotation must
  happen in pixels or a non-square frame shears, so the aspect would have to appear in every
  product.
- *Pixels of the picture being drawn.* Layer pixels are measured from the layer's centre, and
  frame pixels from the frame's top-left corner, y down. Rotation is plain. A preview at a lower
  resolution scales uniformly, so the same transform at another size gives the same picture.

## Decision

- Core has `matrix.ts`: a `Mat3` type (nine numbers, row-major) with `multiply`, `invert`,
  `apply` and constructors. It also has `layerMatrix(t, width, height)`. That function maps
  layer pixels from the layer's centre to frame pixels from the top-left, y down:

  ```
  M = T(centre + position × size) · R(rotation) · S(scale) · T(−anchor × size) · F(flip)
  ```

  This is exactly the mapping the five copies wrote out by hand.
- The type and the shader uniform are 3 × 3, so a projective map can use them later without
  another rewrite. Only affine matrices are made for now. `apply` divides by the third
  coordinate, so a projective matrix will already work through it.
- The compositor computes the inverse once per draw on the CPU, in double precision. It uploads
  the inverse as `uLayerFromFrame` (a `mat3`). Both layer programs sample through it instead of
  the old offset, scale, rotation, anchor and flip uniforms. The reference applies the same
  inverse in double precision.
- Text placement, text masks and the viewer's handles also go through `layerMatrix`.
- The project schema does not change. `LayerTransform` keeps its fields. They are the clip's own
  values, and drawing derives the matrix from them.
- **Pack effects** keep running in frame space over the placed picture, as they do now
  (decision 0003). They do not see the matrix. When the camera arrives (S7.4), the host will
  give them the layer's on-screen scale: `matrixScale`, the square root of the matrix's area
  scale, which text already uses to size its atlas. That will be a host input in the shader
  prelude. Nothing is added now, because no effect needs it yet.

## Consequences

- Placement is one function, and parenting, cameras and motion blur become matrix products.
- Every existing golden frame must come out the same. This record is accepted only after the
  slice compares each case's GPU picture before and after the change, and after `pnpm bench`
  shows no regression.
- The matrix is computed per draw, not stored in the frame graph. When parenting arrives
  (S7.3), core will compose a parent matrix and the frame graph will carry it. That is when the
  graph's hash must include it.

# 0058: Shape clips and their model

Status: accepted on the owner's behalf while the owner was away, 2026-12-13. Slice S10.3.

## Decision

- A shape is a clip without a source on a video track, with a `shape` component (schema version
  32; `upgrade31to32` changes nothing stored).
- The tree is kept flat: `nodes` by id, `root` and each group's `children` listing ids, the first
  on top. A field's path is `nodes.<id>.<field>`, so keys, expressions and links go through the
  component registry and keep naming a node when it moves.
- Nodes: group, rectangle, ellipse, polystar, path, fill, stroke. Paints are solid, linear or
  radial. A paint covers every outline before it in its group, those of groups before it included.
- Lengths are style units, as a text's: 1/1080 of the frame's shorter side, from the layer's centre.
- Commands: `shape.add`, `shape.addNodes`, `shape.removeNode`, `shape.moveNode`. A node's own
  fields use `component.setMany` and the keyframe commands.
- Shapes are drawn by the one compositor (rasterisation: 0057), like a text: the clip's effects,
  mask, opacity and blend follow.
- Aligning measures what a shape paints; a measured share may now carry its centre's offset.

## Limits

- A path's vertices cannot be keyed (a key holds at most four numbers).
- Groups are not isolated: a group's opacity multiplies into each paint. No blend mode per part.
- Motion blur samples the clip's placement, not the shape's own keys.
- No speed, freeze frames or transitions on shapes. Paths have no drawing tool until S10.4.

## Measured

Edge, RTX 5060, other sessions running: 17 golden cases within 1 step of the CPU reference, on the
GPU and SwiftShader. `pnpm bench --only shapeLayers` (300 shapes over 1080p60, every outline keyed,
so each is flattened and drawn again every frame): **34.4 fps at the lowest, 44% dropped, 22.8 ms
of render work a frame, 88 MB. The 60 fps target is missed.** Not yet known: how much of it is
flattening, uploads or draw calls, and the cost with outlines that do not change.

# 0058: Shape clips and their model

Status: accepted on the owner's behalf while the owner was away, 2026-12-13. Slice S10.3.

## Decision

- A shape is a clip without a source on a video track, with a `shape` component (schema version
  37; `upgrade36to37` changes nothing stored).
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

Edge, RTX 5060: 18 golden cases within 1 step of the CPU reference.

`pnpm bench --only shapeLayers`: 300 shapes over 1080p60, every outline keyed, so each is
flattened, stroked and drawn again at every display refresh (165 Hz here). Other sessions were
open, with the processor 12 to 27% busy.

| | Lowest fps | Dropped | Render work a refresh |
|---|---|---|---|
| First version | 34.4 | 44% | 22.8 ms |
| Shapes drawn together | 50.4 | 5.6% | 11.9 ms (profiler on) |
| Outlines made without waste (three runs) | 59.6 | 0 | 4.6-5.0 ms, 9.8 at most |

A profile showed half the time in geometry and nearly all the rest in three draws, two clears
and a ramp upload for each shape. So:

- **Plain shapes go over the composite together.** Shapes that follow one another are one draw of
  edges and one of paints, as long as their sums fit. A shape with an effect, a mask, a matte, a
  blend mode, motion blur or a compound's box around it still gets a picture of its own, and so
  does a see-through one with several paints, which would show through each other. The same 300 shapes at 90% opacity, a
  fill and a stroke each, reach 54.7 fps at the lowest, 2.9% dropped, 9.3 ms (one run).
- **Outlines of keyed parts are not kept.** They are never used again, and 300 new entries a
  refresh made the garbage collector stop playback for longer than a frame. Parts that do not
  change keep theirs.
- Key paths are read once for a shape, and edges share one buffer instead of one for each paint.

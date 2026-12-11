# 0045. Many layers: drawing only what a layer covers

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-10
- Slice: S7.1 (many-layer compositor)

## Context

S7.1 asks for 50 to 300 small layers (texts, stickers, pictures) to play at 1080p60 and stay
under the GPU memory ceiling. It is done when a new benchmark plays 300 text and picture layers
at 1080p60 and every golden frame is unchanged.

Before this slice every layer cost the whole frame, whatever it covered:

- Every picture layer had a frame-size half-float target (16 MB at 1080p). 150 stickers asked
  for 2.4 GB. The 1.5 GB ceiling refused most of them, so they were not drawn.
- Every layer's mapping pass into the composite ran over every pixel of the frame.
- A text cleared and drew its shared picture over the whole frame: about two full-frame passes
  per text, plus a full-frame pass for each pass of its style (shadow, glow, strokes).
- A text's scene (layout, glyph states, quads) was built again every frame, even for a text
  that never changes. That was about 17 of the 30 µs a text cost on the CPU.

## Options

- **Draw straight into the composite, with no layer target.** This is the plan's wording. A
  sticker or text drawn straight into the composite would need its own placed drawing code
  (quads mapped by the layer matrix), a second path beside the mapping pass the CPU reference
  and golden frames check. For texts it would also change the pictures: the scratch passes
  blur at the pass's size. Not taken.
- **Keep one picture per layer, but clip each pass to what the layer covers.** The pictures
  and the mapping are the same as before; pixels the layer cannot change are not drawn.
  Chosen. It is the same draw on fewer pixels, so preview, export and golden frames still share
  one path (rule 5).
- **A pool of small targets shared by layers drawn one after another.** Stickers keep their
  pictures between frames and redraw them only when they change, so sharing targets would
  turn every sticker into a redraw per frame. Not taken. Each sticker keeps its own target,
  sized to how big it is shown.

## Decision

- `withinRect` (`gpu.ts`) runs a draw with three.js's scissor on its target, clearing included.
  An empty rectangle skips the draw.
- **Plain picture layers.** A picture layer with no clip effects, a normal blend and a mask the
  plain program draws (not `needsFullMask`) changes no pixel outside its placed picture box.
  Its mapping pass is limited to `placedBounds`: the box's corners through `layerMatrix`
  (every motion-blur sample's matrix when it is blurred), plus 2 px. Crop only takes away, so
  the uncropped box is used.
- **Texts.** A text with no pack effects, no mask and a normal blend is drawn *bounded*. For
  each pass of its style, the ink is the bounding box of its quads.
  - The pass down the blur writes the ink grown by the radius plus 2.
  - The pass across writes that plus the radius again, so the pass down reads only fresh pixels.
  - The scratch clear covers that plus the radius once more.
  - Each pass is drawn over the picture within its region scaled to the picture, plus 2 px for
    bilinear reads of passes drawn smaller.
  - The picture is cleared only within the union of those regions. The composite is drawn
    only there.

  Texts with effects, a mask or a blend mode, and text masks, read the whole picture, so they
  are drawn as before.
- **Static texts keep their scene.** A text with no keyed style, no animation and no caption
  draws the same at every time. `TextLayouts.scene` keeps its scene, by the graph's text
  object. The scene is reused while all of these hold:
  - the placement's own values are identical;
  - the frame size is the same;
  - the fonts' generation is the same;
  - every page of the scene's atlases has the generation it had when the scene was built.

  Reusing a scene touches the pages its glyphs are on, as building it would, so another
  text's glyphs cannot evict them in that frame.
- **Stickers' targets are sized by how big they are shown.** `footprintShare` gives the share
  of the frame's size a sticker's picture is kept at: twice its largest scale (over its motion
  samples), as a power of two, from 1/32 up to the whole frame. Anything shown at a quarter
  size or more keeps the whole frame's size, as before. The target keeps the frame's shape, so
  the picture box and the mapping are unchanged. A change of scale that crosses a power of two
  makes a new target, and the sticker is drawn into it again.
- Decoded video layers keep frame-size targets. The decoder count already bounds how many there
  are.
- The benchmark `manyLayers` plays a 1080p60 clip under 150 stickers and 150 texts. Each
  sticker is a 256 px PNG at 7% scale circling on keys; each text is a small label. The target
  is 59 fps or more, under 0.5% dropped and no target refused. `bench-compare` tracks the
  lowest fps and the share dropped.

## Measurements

Edge 158, RTX 5060 on Direct3D 11; the machine was shared with other sessions.

| Version | Lowest fps | Dropped | Render per refresh | Text per layer | GPU peak | Targets refused |
|---|---|---|---|---|---|---|
| `main` | 50 | 2.5% | 2.9 ms | not drawn | 1,552 MB | 137,312 |
| Clipped draws only | 58 | 1.2% | 3.0 ms | not drawn | 1,552 MB | 174,104 |
| Clipped draws and small sticker targets | 57-58.7 | 1.1-1.5% | 5.9-6.8 ms | 27-31 µs | 261 MB | 0 |
| All of this decision | 59.5-59.6 | 0% | 3.4-3.5 ms | 11 µs | 261 MB | 0 |

- **`main` and clipped draws only:** most stickers and every text were refused a target past the
  ceiling, so they were not drawn. That is why the render time is low.
- **Clipped draws and small sticker targets:** every layer drawn, without the kept scenes.
- **All of this decision:** three runs, one of them through `--project`, which also builds the
  stickers as sticker clips.

Golden frames: all pass in Edge and Chrome, on the GPU and on SwiftShader.

- On SwiftShader every picture is byte for byte the same as `main`'s.
- On the Direct3D 11 GPU, 37 of 200 pictures differ from `main`'s by one step on at most 8 bytes.
  Repeated runs give exactly the same pictures. The differing pixels are inside layers, not at
  the edge of a clipped region.

This looks like the driver rounding differently with the scissor state, the effect decision
0028 saw with uniform values. Nothing is cut off.

## Consequences

- A small layer costs what it covers. 300 layers fit in 261 MB instead of asking for about
  4.8 GB.
- A plain layer may only change pixels inside its placed box. A future stage that reaches
  outside the box (a drop shadow, a glow on a picture) must either be a clip effect, which turns
  bounding off, or grow `placedBounds`.
- Cached scenes rely on scenes being read only, and on the graph's text object changing when
  the text does.
- A sticker shown very small and later scaled up is drawn again at the new size, which is one
  frame of extra work.
- Not done: texts with effects, masks or blend modes still draw over the whole frame. Animated
  texts still build their scene every frame (about 30 µs each).

# 0043. Camera layer: a view matrix folded into the layers below

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-10
- Slice: S7.4 (post-1.0 plan, phase 2, M7 Nesting and rigging)

## Context

S7.4 adds a camera: one clip whose movement moves everything below it, so a push-in, a pan or a
Ken Burns move is keyed once instead of on every clip. M7's exit asks that a camera zooming 800%
into a compound holding text and a 4K still stay as sharp as the same layers un-nested.

Since decision 0033 every layer is placed by one matrix, and decisions 0041 and 0042 give each
layer a chain of outer placements (compounds, parents). The plan asks:

1. Which layers does a camera move?
2. What stays in screen space?
3. How do cameras inside compounds combine with cameras outside?
4. How do pack effects learn the layer's scale under a camera? Decision 0033 left this open,
   proposing `matrixScale` as a host input.

## Options

**How the camera applies.**

- *A pass over the composite* (scale and move the finished picture below the camera). Simple,
  but the composite is at output size, so an 800% zoom shows the picture's pixels eight times
  bigger: it fails the exit test. Effects and masks below would also zoom as pictures, not
  re-render.
- *A matrix multiplied into every layer below* (the camera's inverse folded into each layer's
  chain). Each source is resampled once at its final size, so a zoom stays sharp. Text sizes its
  atlas from its matrix already, so it stays sharp too.

**Which layers.**

- *Every layer in the sequence.* Then a title or caption cannot sit still over a moving shot
  without being placed on another sequence.
- *The tracks below the camera's track.* The track order already means "drawn under", so the
  camera films what is under it, and anything above it stays on screen.

**What pack effects see.**

- *Nothing new.* Effects run in frame space over the placed picture (decision 0003), so a 4-pixel
  blur stays 4 output pixels when the camera zooms 800%: the effect seems to shrink against its
  clip.
- *The layer's whole on-screen scale* (`matrixScale` of its full matrix). That includes the
  clip's own scale, which effects ignore today; giving it now would change how existing effects
  that adopt it behave under a plain scale.
- *The scale added above the clip's own transform:* cameras, compounds and parents. A clip's own
  scale keeps its present meaning (the person set it while looking at the effect), and anything
  that zooms the finished clip zooms its effect too.

## Decision

### Shape and meaning

- A `camera` component on a sourceless clip on an effect track, with the transform's field names
  and meaning: `position`, `scale` (a pair), `rotation`, `anchor`, all keyframable through the
  keyframe commands with `component: "camera"`, plus `motionBlur` (default off). Its fields
  describe a **viewfinder**: the frame-sized rectangle, placed as a layer would be, whose content
  fills the output. The view matrix is

  ```
  V(t) = T(centre) · K(t)⁻¹,   K(t) = layerMatrix(camera fields at t, width, height)
  ```

  so the identity camera changes nothing, a viewfinder half the size (`scale` 0.5) shows 200%,
  and turning the viewfinder clockwise turns the picture the other way. The inspector shows scale
  as **Zoom** (100% over scale) and keeps the stored field. A camera clip may have a parent
  (decision 0042), which places the viewfinder; flip, opacity, fit, crop and every picture
  component are refused on it. A clip is a camera, a null, or an adjustment layer, never two.
- One schema version (numbered by the lead at integration); the upgrade changes nothing stored.

### Scope

- A camera moves every layer on the **tracks below its track** while its clip covers the time:
  video, text, sticker and compound layers, their transitions' pieces, their masks (text masks
  included, being placed through the clip's matrix) and their mattes' sources when those are
  below it too. Each such layer's matrix becomes `V(t) · (its chain) · L(t)`, computed by core's
  frame evaluation with the rest of the chain, so preview, export and golden frames agree.
- Several camera clips on one track at different times cut between cameras. A camera on a higher
  track also moves the layers below a lower camera: `V_high · V_low · …`. A camera films what is
  under it, cameras included.
- **Screen space**: caption tracks (placed by their caption style in frame fractions), the
  sequence background (colour, picture, the blurred fill: it is not a layer), adjustment layers
  (they grade the composite where they are, whatever the camera did below), and everything on or
  above the camera's track. The viewer's guides, rulers, safe areas, the magnifier and the scopes
  are views of the output frame and stay in screen space; scopes and the magnifier read the
  picture after the camera, as presented.
- **Compounds**: a camera inside a nested sequence is part of the inlined layers' chain at the
  nested level: `O · F · V_inner · P · L` for a layer under it, then any outer camera in front:
  `V_outer · O · F · V_inner · P · L`. Cameras compose; neither replaces the other.
- **Motion blur**: a layer with its own switch on blurs with whatever moves it, camera included.
  A camera with `motionBlur` on blurs every layer it moves by the camera's movement, whatever
  their switches, at the sequence's shutter and samples (decision 0039).
- **Viewer handles and layout tools** go through the full matrix, so a handle sits on the
  picture people see. Moving a clip under a camera changes its own position by the drag mapped
  through the inverse of everything above its own transform (exact for affine matrices). Align,
  distribute and snapping (decision 0035) measure boxes after the camera and solve the position
  the same way.

### Pack effects

- A new host input `layerScale` (`u_layerScale`, `float`, effects and transitions): the scale
  added above the clip's own transform, `matrixScale(M · L⁻¹)` where `M` is the layer's full
  matrix and `L` its own `layerMatrix`. It is 1 with no camera, compound or parent, so every
  existing effect draws exactly as now. An adjustment layer gets 1 (screen space); a transition
  gets its outgoing clip's value before the cut and its incoming clip's after.
- Authors multiply pixel-sized parameters by it to follow the zoom: `p_radius * u_layerScale`.
  `docs/packs/format.md` lists it under host inputs, `layerScale` joins the reserved keys, and
  an item that reads it declares `requires.renderly` of the version that adds it.
- Text keeps sizing its atlas from `matrixScale` of its full matrix, so the camera needs nothing
  more there.

### Presets and commands

- `camera.add`: a camera clip on the top free effect track (a new one above everything when none
  is free), spanning the selection or the whole sequence. One undo step.
- Camera moves ship as `animation` items in `builtin.presets` (push in, pull out, pan left and
  right, whip, Ken Burns) that key `position`, `scale` and `rotation`. `animation.apply` accepts a
  camera clip and keys its `camera` component; on any other picture clip it keys the transform,
  so the same preset moves one clip. A preset may be applied stretched over the clip's whole
  length (its key times scaled to the clip). One undo step each.

## Consequences

Tests that prove it:

- Golden frames against the CPU reference: an 800% push-in on a compound holding a text and a
  4K still, within tolerance of the same layers placed un-nested at the same zoom (M7's exit); a
  turned camera; a parented camera; two stacked cameras; a camera inside a compound under an
  outer camera; captions and an adjustment layer unmoved by a camera below them; a test effect
  reading `u_layerScale` at zoom 1 and 4.
- Every existing golden frame unchanged (`u_layerScale` is 1 everywhere).
- Core: `V` is the identity for the default camera; the composed matrices of nested and stacked
  cameras equal their products; the frame hash changes when a camera key changes and not when a
  camera on a track above nothing changes.
- Interface: each preset applies in one undo step, on a camera and on a single clip.
- `pnpm bench`: 4K60 under a keyed camera with ten layers holds 60 fps.

Costs: what "below the camera" means depends on track order, so moving a track across the
camera's track moves it in or out of the shot; the track header shows a camera mark on tracks a
camera moves. Pack effects that do not read `u_layerScale` keep their pixel sizes on screen under
a zoom.

## As built (S7.4)

Built as decided (schema version 29 on its branch), with these additions and differences:

- **Motion blur under a camera.** A picture, sticker or compound layer is sampled in one draw, its
  clipping boxes placed per sample too. A text is drawn once per sample and averaged in one more
  frame-size picture, reserved in the memory budget; only each sample's own ink is drawn and
  added. Past the memory ceiling the text is drawn once, unblurred. Which cameras film is decided
  at the frame's own time, so a blur never runs across a cut between two cameras.
- **Not blurred per sample:** text masks, several masks and mattes are placed once, at the frame's
  time. A clip with pack effects is blurred before its effects, as in decision 0039. The
  compound's own movement still has no blur (decision 0041).
- **Presets describe what the picture does.** On a clip they key the transform; on a camera the
  same keys are turned into the viewfinder movement that moves the picture that way. A camera has
  no opacity: a fade is refused on it, and the Animation tab lists only camera moves for a camera.
- **When the moves run.** The format asks an `in` preset to end, and an `out` preset to start, with
  the clip as it was set, so applying one twice does not add up. Pull out and Whip are therefore
  `in` (the first 2 s and 0.4 s), Push in is `out` (the last 2 s), and the pans and Ken Burns are
  `combo` (the whole clip). "Runs for: The whole clip" stretches the first three. A `combo` that
  does not start at the clip's own framing adds up when it is applied twice, as combos always have.
- **Viewer.** The selected camera shows corner brackets, a cross at its anchor and a round handle.
  They move the picture: dragging inside pulls it along, a corner pulled outwards brings it
  closer, the round handle turns it, and the viewfinder takes the opposite change. While a camera
  is selected, a press inside the brackets aims it and does not select the clip under the pointer.
  Scaling a clip by its handles snaps only when nothing around it turns or mirrors it.
- `u_layerScale` is first available in Renderly 1.0, so an item reading it asks for `>=1.0`.
- As in S7.2, the golden harness draws pictures at the frame's size: the 800% push-in is a test
  pattern and a text in a compound, sampled once at their final size and compared with the same
  layers un-nested. The density of a 4K still is not measured there.

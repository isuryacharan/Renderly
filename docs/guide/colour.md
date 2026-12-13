# Colour and effects

What you see in the viewer is what you export: the preview and the export draw every frame with
the same code.

## The Colour tab

Select picture clips and open the inspector's **Colour** tab.

**LUT.** Choose one of the project's LUTs and its **Intensity**. **Import .cube…** adds a `.cube`
file to the project (3D LUTs from 2 to 65 points a side; other kinds are refused with the reason).
The library's **LUTs** tab lists the project's LUTs and those of installed packs: click one to
apply it to the selected clips, **+** to apply it to the clip at the playhead, or drag it onto a
clip.

**Adjust.** Sliders in three groups, each at 0 for no change:

- **Light:** Exposure, Contrast, Highlights, Shadows, Whites, Blacks.
- **Colour:** Temperature, Tint, Saturation, Vibrance.
- **Effects:** Sharpen, Vignette, Fade, Grain.

The grade always runs in the same order (sharpen, LUT, white balance and exposure, tone,
saturation, vignette, grain), so the order you move the sliders in does not matter. Every slider
can be keyframed.

- **Save as preset…** keeps the values under a name in this browser; **Apply a preset…** puts
  them on the selected clips.
- **Apply to all** gives every picture clip of the sequence these values, in one undo step.
- The library's **Presets** tab also has colour presets from packs, under "Colour".

## Adjustment layers

**Add an adjustment layer** (in the timeline's corner, or the palette) puts a clip on an effect
track. It has no picture of its own: its colour settings and effects apply to everything below
its track, for as long as it lasts. Its opacity (the **Amount** in its Video tab) mixes the
result. Use one to grade a whole scene at once.

## Masks

The **Mask** section in the **Video** tab limits a clip to a shape: Rectangle (with a corner
radius), Ellipse, Circle, Linear (keeps what is on one side of a line), Mirror (a band), Star,
Heart, Polygon, or Text (the clip shows through the letters of words you type). Each shape has a
position and size, **Feather** (a soft edge) and **Expand**, and **Keep** chooses inside or
outside. Shapes other than Text can have a **Stroke** and a **Shadow**. Drag the handles in the
viewer to move, size and turn the mask. Every number can be keyframed.

## Chroma key

The **Chroma key** section removes a colour, such as a green screen. Turn the **Key** on and set
the **Key colour**, or use **Pick the key colour from the viewer** and click the background in
the picture. Then adjust:

- **Tolerance:** how far from the key colour is removed.
- **Softness:** how gradually the edge fades.
- **Spill:** takes the key colour's tint off the edges of the subject.
- **Smoothing:** softens a jagged edge.

**Show the selected clip's matte** (<kbd>Alt+M</kbd>) shows the clip's transparency as grey: white
is kept, black is removed. Use it to check the key and the mask.

## Cut out people

Select a video clip and turn on **Cut-out** in the Video tab of the inspector. The first time,
Renderly asks to download a model (26 MB) that finds people on your device; nothing is uploaded.
Until then the clip is drawn unchanged. Choose no background, a colour or a blur, and adjust the
edge and the outline. **Prepare cut-outs** finds the people in the whole clip ahead of time, so
playback does not wait; an export always uses every frame's own mask. The **People** effects in the
library use the same model.

## Effects

The library's **Effects** tab lists the effects you have, by category, with a search field,
favourites (the star) and recently used ones. Point at an effect to see it on the selected clip
without changing anything; click to apply it, or drag it onto a clip. Dropped on an empty part of
an effect track, it makes an adjustment layer with that effect.

A clip's effects are in the inspector's **Effects** tab, in the order they run: turn each on or
off, move it earlier or later, change its settings (most can be keyframed), or remove it. An
effect that takes too long to draw is marked **Slow**, with its time. A clip with effects shows a
small mark on the timeline.

Effects come from packs. The app's own packs are always there; the **Pack store** in the toolbar
installs more, and **Attributions** lists who made what you have installed. A project keeps a
copy of the packs it uses in its folder, so it opens the same on another computer. If an effect a
project uses is missing, its clips draw without it and the effect is marked **Missing**;
**Download missing effects again** looks for it again. When a newer version of an effect is
installed, clips keep the version they have until you choose **Update this clip**.

## Generators

A generator makes a picture instead of reading one from a file: the library's **Generators** tab
has Solid, Gradient, Noise, Paper, Film and Light rays. Click one, or its **+**, to add five
seconds of it at the playhead, on a video track above the main one; trim it to any length.

Its settings are in the inspector's **Generator** tab, and can be keyframed. **Another variation**
draws the same settings with another random pattern. A generator is placed, masked, blended and
given effects like any other clip: Paper or Film over footage with the **Multiply** or **Screen**
blend mode gives it a texture.

## Picture tools

- **Show the safe areas** (<kbd>'</kbd>) and **Show a rule-of-thirds grid** (<kbd>Shift+'</kbd>)
  draw guides over the viewer.
- **Full screen viewer** (<kbd>F</kbd>) fills the screen with the viewer; <kbd>Esc</kbd> leaves.
- **Preview quality** (Auto, Full, 1/2, 1/4) lowers the preview's resolution to keep playback
  smooth on a slower computer. Auto does this by itself. Export always draws at full size.
- **Performance overlay** shows frame rate, dropped frames and memory while you play.

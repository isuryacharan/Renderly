# Timeline clip

A timeline clip is a block on a track that stands for a piece of media, text or an effect over a span of time.

The preview is a styling reference: in the app the track area is drawn on one canvas, using the same tokens.

- Tracks sit on `viewer`, separated by 1px `border` lines. Video tracks are `track-video` tall, audio tracks `track-audio`, and text and effect tracks `track-aux`. Track headers sit on `surface` with a `caption` label in `text-secondary`.
- A clip is filled by kind — `clip-video`, `clip-audio`, `clip-text`, `clip-effect` — with `radius-sm` corners, a `space-2` gap to its neighbours, and its name in `small` and `on-clip` at the top left, truncated with an ellipsis.
- **Every video and image clip shows thumbnails.** A filmstrip of frames fills the clip between its name row and its audio strip. Each tile keeps the source aspect ratio at the strip's height, with a 1px gap in the clip colour between tiles; the last tile is cut off by the clip edge, never squeezed.
- Tiles are pinned to source time: the first tile is the frame at the clip's in-point, and trimming or zooming reveals or hides tiles instead of sliding the pictures around.
- Thumbnails are shown at full strength, with no tint and no dimming. A still image repeats its one picture. A clip too narrow for one tile shows the left part of its first frame.
- While frames are loading, the strip shows the plain clip colour and tiles appear as they are decoded, nearest the centre of the view first. A coarser cached tile stands in until the exact one is ready. Never show a spinner on a clip.
- **Every audio clip shows its waveform.** It is a filled shape mirrored about the centre line, in `on-clip` at about 70% strength, filling the clip from under its name to its bottom edge. Silence is a hairline, never blank, so a quiet clip still reads as audio.
- A video clip that has sound shows a slim 14px waveform along its bottom edge, separated from the picture area by a faint line.
- The waveform shows what will be heard: it scales with clip gain, and fades are drawn as a 1px `on-clip` curve over it. Peaks that clip are drawn in `danger`.
- While peaks are still being computed, draw a flat centre line and fill the waveform in from left to right as data arrives. Never show a spinner on a clip.
- At low zoom draw the peak envelope; at high zoom, where one pixel covers a few samples, draw the actual sample line.
- **Selected**: a 2px `selection` outline drawn inside the clip's bounds with a 1px `selection-edge` line inside it, on top of the thumbnails. The fill does not change, so the clip's kind stays readable.
- **Keyframes**: 8px `selection` diamonds with a 1px `selection-edge` ring, over the filmstrip.
- **Compound clips**: the fill of a video clip, with the `compound` icon before the name. The filmstrip shows the footage that is on top inside at each moment, and the strip along the bottom the loudest of the sounds inside; a stretch where nothing inside has footage shows the plain clip colour. "Offline" shows when any media inside is offline.
- **Offline media**: the clip keeps its position and size, shows a `warning` icon with the word "Offline", and loses its thumbnails.
- **Disabled or hidden**: the clip is drawn at half strength; its label stays readable.
- **Colour label**: a labelled clip is filled with its `label-*` colour instead of its kind's; nothing else about it changes. Wherever a label is chosen, its colour is named in words.
- A track's height is set by dragging the bottom edge of its header (28 to 240 px); the heights are a view setting kept per project in the browser, not part of the project.
- **Drop mode**: while a clip is dropped or dragged onto a free track, a small `accent` label with `on-accent` text says "Insert" or "Overwrite" (and "new track" below the last track) beside it.
- The playhead is a 1px `playhead` line with a small handle in the ruler. It is the only thing on the timeline in that colour.
- **Markers** are flags along the top of the ruler in their colour (`accent` by default, or a `label-*` colour), with a 1px line down the ruler and their name in `caption`, `text-secondary`, on the ruler colour. A selected marker has a `selection` ring with a `selection-edge` line.
- **Rendered parts** (parts drawn ahead for smooth playback): a 3px line along the top of the ruler, under the marker flags. Solid `rendered` where a part is rendered, 6px dashes of `rendered` while it is being rendered, 2px dots of `text-tertiary` where it is still to render; nothing where the part plays smoothly as it is. The ruler's tooltip says which in words.
- **In and out marks**: a `selection` band at 35% along the bottom of the ruler between them, with a bracket at each mark.
- Ruler labels use `timecode` at 11px in `text-tertiary`.

Clips never animate into place. Moving, trimming and snapping show the result immediately.

The consumer provides the clip's kind, name, start and duration, selection state, keyframe times and media state.

## In code

- **Styles**: none: the track area is drawn on a canvas. Use the resolved values in `packages/ui/src/tokens.ts`
- **Implementation**: `apps/editor/src/timeline/view.ts` draws clips; `thumbnails.ts` loads the filmstrips
- **Classes**: see the reference markup in `docs/design-system/preview/timeline.fragment.html`
- **Preview**: `docs/design-system/preview/index.html`

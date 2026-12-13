# The timeline

A project has a sequence: tracks of clips over time, with a frame rate and a canvas size. The
timeline shows it, and the viewer shows the frame under the playhead.

## Tracks

| Track | Name | Holds |
|---|---|---|
| Video | V1, V2, … | Video clips, pictures, stickers and generators. Higher tracks are drawn over lower ones. |
| Audio | A1, A2, … | Sound. |
| Effect | E1, … | Adjustment layers, which change everything below them ([Colour](colour.md#adjustment-layers)). |
| Text | T1, … | Text clips; a caption track is a text track for captions ([Text and captions](text-and-captions.md)). |

The buttons in the timeline's top-left corner add a video track, an audio track, an adjustment
layer and a text; **Add a caption track** is in the library's Captions tab. Every one of them is
also in the command palette. Each track header has buttons to **lock** it (its clips cannot be edited),
**hide** it, **mute** it, make it **magnetic** and **solo** it, plus a **…** menu with **Delete
track and its clips**. Drag the bottom edge of a header to change the track's height.

**The main track.** The first video track is magnetic: its clips always sit end to end, so moving,
trimming or deleting a clip there closes or opens the gap after it. The magnet button switches
this on or off for any video or audio track; switching it on closes the gaps (one undo step).
Other tracks start free, so clips can have gaps between them.

## Moving around

- <kbd>Space</kbd> plays and pauses; <kbd>L</kbd> plays, <kbd>K</kbd> pauses and <kbd>J</kbd>
  steps back a second (playing backwards is not supported yet).
- <kbd>←</kbd> and <kbd>→</kbd> step one frame, with <kbd>Shift</kbd> ten frames. <kbd>↑</kbd> and
  <kbd>↓</kbd> go to the previous and next cut. <kbd>Home</kbd> and <kbd>End</kbd> go to the start
  and end.
- Click the ruler to move the playhead, or drag it to scrub.
- <kbd>Shift+L</kbd> loops the selected clips, or the whole sequence when nothing is selected.
- The mouse wheel scrolls time; with <kbd>Shift</kbd> it scrolls the tracks, and with
  <kbd>Ctrl</kbd> or <kbd>Alt</kbd> it zooms. A trackpad scrolls both ways and pinches to zoom.
  You can choose other modifiers in **Change keyboard shortcuts…**.
- <kbd>=</kbd> and <kbd>-</kbd> zoom in and out; <kbd>Shift+Z</kbd> fits the whole sequence.

## Selecting

Click a clip to select it; <kbd>Shift</kbd>-click or <kbd>Ctrl</kbd>-click adds to the selection. Drag from an empty part of
the timeline to select every clip in a box. <kbd>Ctrl+A</kbd> selects everything, <kbd>D</kbd> the
clips under the playhead, <kbd>Ctrl+Shift+→</kbd> everything from the playhead on and
<kbd>Ctrl+Shift+←</kbd> everything before it. <kbd>Esc</kbd> clears the selection.

## Editing clips

- **Move** a clip by dragging it, to another time or another track. It snaps to clip edges, the
  playhead and markers while **Snapping** (<kbd>N</kbd>) is on.
- **Overwrite or insert.** A drop or a move covers what is under it. In **Insert mode**
  (<kbd>Shift+V</kbd>) it pushes later clips along instead. Holding <kbd>Ctrl</kbd> while dragging
  does the other one; a badge beside the clip says which. Dropping below the last track makes a
  new track.
- **Trim** a clip by dragging its start or end. A trim stops at the end of the source footage, at
  the neighbouring clip and at one frame. A picture has no end, so it can be any length. <kbd>[</kbd> and <kbd>]</kbd> trim the selected clips'
  start or end to the playhead.
- **Split** at the playhead with <kbd>S</kbd>, or click with the **Blade tool** (<kbd>B</kbd>;
  <kbd>V</kbd> returns to the selection tool). **Rejoin the cut at the playhead** puts a split
  clip back together.
- **Delete** with <kbd>Delete</kbd>, which leaves a gap, or **Ripple delete**
  (<kbd>Shift+Delete</kbd>), which closes it. <kbd>Q</kbd> and <kbd>W</kbd> delete the part of the
  clip before or after the playhead and close the gap.
- **Nudge** the selected clips a frame with <kbd>,</kbd> and <kbd>.</kbd> (ten with
  <kbd>Shift</kbd>), or to the track above or below with <kbd>Alt+↑</kbd> and <kbd>Alt+↓</kbd>.
- **Copy, cut and paste** with <kbd>Ctrl+C</kbd>, <kbd>Ctrl+X</kbd> and <kbd>Ctrl+V</kbd> (pastes
  at the playhead, onto the tracks the clips came from). <kbd>Ctrl+D</kbd> duplicates the selected
  clips after themselves. **Paste attributes** (<kbd>Ctrl+Alt+V</kbd>) copies chosen settings of
  the copied clip (transform, colour, effects and so on) onto the selected clips.
- **Freeze frame** holds the frame at the playhead for 2 seconds, pushing the rest of that track
  along.
- **Colour labels** colour clips so you can tell them apart; the label menu is in the timeline's
  toolbar, with buttons for most of the edits above, mirroring the selected clips and turning
  them a quarter clockwise.

Every edit is one undo step: <kbd>Ctrl+Z</kbd> undoes, <kbd>Ctrl+Shift+Z</kbd> redoes, and
**Undo history** (<kbd>Ctrl+Shift+H</kbd>) lists every step since you opened the project; click
one to go back or forward to it. <kbd>Esc</kbd> during a drag cancels it.

## Markers and in and out marks

- <kbd>M</kbd> adds a marker at the playhead; <kbd>Shift+M</kbd> gives it a name, a colour and a
  note. Markers are flags on the ruler: click one to go to it, drag it to move it, double-click it
  to edit it. <kbd>Shift+↑</kbd> and <kbd>Shift+↓</kbd> go to the previous and next marker.
- <kbd>I</kbd> and <kbd>O</kbd> mark the in and out points of the part you want to export;
  <kbd>Shift+I</kbd> and <kbd>Shift+O</kbd> go to them and <kbd>Alt+X</kbd> clears them. Export
  offers this range as **In to out**.
- <kbd>Alt+Shift+M</kbd> adds a marker to the selected clip at the playhead. A clip marker stays on
  the same moment of the clip's picture when you move, trim, split or speed up the clip, shows on
  the clip as a small flag, and is a snap point while dragging.

## Parts that do not play smoothly

Many layers or heavy effects can be more than your computer draws in time. Renderly then renders
those parts in the background, in two-second pieces, and plays them from a file. A thin line along
the top of the ruler shows it: solid where a part is rendered, dashed while it is being rendered,
dotted where it is still to be done. Point at the line to read it in words.

- The **Rendered parts** menu, at the right of the timeline toolbar, renders the selected clips (or
  the marked range, or the part at the playhead) when you ask, turns automatic rendering off or on,
  and deletes what was rendered.
- Automatic rendering starts a few seconds after your last change and waits while you play or drag.
  You can pause or cancel it in the jobs list.
- Change something and only the parts it changes are rendered again. Undo brings the earlier ones
  back at once.
- Rendered parts are only for playback. A paused picture, scrubbing, scopes and every export are
  drawn from your footage.

## Compound clips

A compound clip is several clips grouped into one. You can move, trim, scale, fade or add effects
to the group as if it were a single clip, and open it at any time to edit what is inside.

- **Make one:** select the clips, at least one of them on a video track, and choose **Make a
  compound clip of the selected clips** (<kbd>Alt+G</kbd>) in the toolbar. The picture and sound stay
  as they were. The compound goes on the lowest video track you took clips from; the button says
  so when other clips are in the way there.
- **Recognise one:** it has a stack icon before its name. Its thumbnails show the footage on top
  inside. The inspector's **Compound clip** section says how many clips it holds.
- **Open it:** double-click it, or select it and press <kbd>Alt+Enter</kbd>. The timeline and the
  viewer now show what is inside, at the same moment. Everything works as usual there: playback,
  markers, undo, the inspector.
- **Go back:** the bar above the timeline shows the way, such as **Main › Compound 1**. Click a name
  or press <kbd>Alt+Shift+Enter</kbd> to go up one level. Your edits show in the picture outside.
- **Expand it:** **Expand the compound clip back into its clips** (<kbd>Alt+Shift+G</kbd>) puts the
  clips back on the tracks. It needs a compound at normal speed with no settings or effects of its
  own, and not trimmed through a clip inside; the button says what is in the way.

Good to know:

- Compounds can hold compounds, up to eight levels deep.
- Copies of a compound clip share what is inside: an edit in one shows in all of them. The inspector
  says when there are others.
- What you set on the open sequence itself counts only when it plays by itself, not in the
  compound: its background, in and out marks, track and master audio effects, and loudness.
- Undo is for the whole project. If you undo the making of the compound you are in, the timeline
  goes back to the sequence around it.
- A compound clip can play at another constant speed or with a [time remap](#time-remap), but takes
  no speed curve, transition or audio effects of its own. Add those inside.

## The inspector's Video tab

Select clips to change them in the inspector. The **Video** tab has:

- **Transform:** position, scale (both axes together or apart), rotation, anchor, opacity, and how
  a picture of another shape fills the frame (**Fit**, **Fill** or **Stretch**). With a clip
  selected the viewer shows handles to move, scale and turn it. **Motion blur** smears a clip
  that moves, scales or turns by keyframes, as a camera's shutter would (not for text).
- **Blending:** the blend mode, such as Multiply, Screen or Overlay.
- **Crop:** cuts the picture back from each edge.
- **Chroma key** and **Mask:** see [Colour and effects](colour.md#masks).

Every number is a property row: drag its label to scrub it, type a value, or use the slider. A
change made to several selected clips at once is one undo step.

## Placing clips in the picture

The viewer's **Align and guides** menu lines up the selected pictures, texts and stickers: their
left edges, centres or right edges, and their top edges, centres or bottom edges, to the frame or,
with **Align to the frame** off and two or more selected, to each other. **Space evenly across**
and **Space evenly down** make equal gaps between them. Each is one undo step.

<kbd>Alt+Shift+R</kbd> shows rulers in sequence pixels along the viewer's top and left edges. Drag
from a ruler into the picture to make a guide; drag a guide to move it, or back onto a ruler to
remove it. Guides are saved with the sequence; **Remove all guides** clears them.

While you move a clip in the viewer, its edges and centre snap to guides, the frame's edges and
centre, and the other clips' edges and centres. The scale handles snap the side you drag the same
way (a corner keeps the clip's shape), unless the clip is turned. Hold <kbd>Alt</kbd> to move or
scale freely.

## Shapes

**Add a shape** in the timeline toolbar adds a rectangle, an ellipse, a star, a polygon or a line
at the playhead, as a clip on a video track. Shapes stay sharp at any size, and take effects,
masks, blending, transforms and mattes as other clips do.

The inspector's **Shape** tab lists the shape's **Parts**, top first. Outlines (rectangles, stars
and so on) say where, and each **Fill** or **Stroke** paints the outlines listed above it in its
group. **Add** puts in another part; the buttons beside a part show or hide it, move it up or down,
move it into or out of a group, or remove it. Choose a part to change it:

- **Outlines:** position, size, corners, the number of points, and how round they are.
- **Fill** and **Stroke:** a solid colour, or a linear or radial gradient, and opacity. A fill's
  **Overlaps** are filled or cut out. A stroke has a width, line ends, corners and dashes.
- **Group:** position, scale, rotation, skew and opacity for everything in it.

Numbers and colours can be keyframed, and numbers can take an
[expression or link](#expressions-and-links).

## Keyframes

The diamond beside a property adds a keyframe at the playhead; change the value at another time
to add the next one. The arrows beside it go to the previous and next keyframe. Right-click a
keyframe's diamond to choose its easing: **Linear**, **Ease in**, **Ease out**, **Ease in and
out**, **Auto (smooth)** or **Hold**. Keyframes show as diamonds on the clip in the timeline; drag
one to move every keyframe at that time. Zoom in to see each of many close together.

The **Animation presets** in the library's **Presets** tab (and the inspector's Animation tab for
text) add ready-made keyframes, which you can then edit.

## Expressions and links

A number in the inspector can follow another clip's number, or a small formula.

1. Right-click the number's keyframe diamond and choose **Expression or link…**.
2. Press **Add a link**, choose the clip and the property, and set a delay in frames if it should
   follow later. The link's name is now a word you can use in the expression.
3. Change the expression if you like: `title * 0.5`, `value + wiggle(2, 0.1)`, `time * 100`. The
   window shows what it gives at the playhead, or what is wrong with it.
4. Press **Apply**.

`value` is the number's own setting or keyframes. `wiggle(2, 0.1)` moves it at random about twice a
second by up to 0.1. Numbers are as the project stores them: 1 is 100%, and a position is a share
of the frame (0.1 is a tenth of its width).

The row then shows the expression in place of the slider. Press it to change it, or the cross at
the row's end to remove it. Two numbers cannot follow each other in a circle. If you delete a clip
that others follow, they keep the movement it gave them.

## Staggering clips

Select two or more clips on tracks whose magnet is off, and press **Stagger the selected clips** in
the timeline's toolbar. Each clip then starts a step after the one before it.

## Speed

The **Speed** tab sets a clip's speed: **Constant** (a speed or a duration) or a **Curve** that
changes speed through the clip, drawn in the curve editor or chosen from the presets. **Pitch**
chooses whether the sound keeps its pitch or follows the speed. Changing a clip's speed changes
its length; on the main track the clips after it move up.

**Direction** plays the clip **Forwards** or **Backwards**, picture and sound; **Play the selected
clips backwards** in the command palette does the same. Large footage is hard to play backwards
straight from its file, so a smaller copy is made in the background (see the jobs list). Until it
is ready the clip may stutter while playing. A paused picture and every export always use your
original file.

### Time remap

A time remap sets which moment of the footage shows at which moment of the clip, with keyframes. A
clip can then speed up, slow down, stop and run backwards, as often as you like. It works on video,
sound and compound clips.

1. Select the clip and choose **Remap** in the Speed tab. Nothing changes yet: the clip gets
   keyframes that say what it already does.
2. Put the playhead where something should change and set **Source time** to the moment of the
   footage you want to see there. That adds a keyframe.
3. Press **Edit in the graph** to shape it. In the value graph a steep line is fast, a flat line
   holds the picture, and a line going down plays backwards. The speed graph shows the same as a
   speed. Drag keyframes and their handles.

**Speed here** shows how fast the clip plays at the playhead. To hold a picture, give two keyframes
the same source time, or choose **Hold** as the first one's easing.

- The clip keeps its length. Trim it as usual: what you trim away comes back when you pull the edge
  out again.
- Sound follows the picture, and linked sound goes along. It is silent while the picture is held and
  where it would play faster than 16 times normal speed.
- A compound clip runs everything inside it at the remapped time. Transitions inside it show as
  cuts.
- A transition next to a remapped clip holds that clip's first or last frame.
- Choose **Constant** to take the remap away. The clip then plays at one speed between the moments
  it began and ended on.

**Footage motion**, in the same tab, is for footage that moves:

- **In between** chooses what to show when a clip plays slower than it was filmed. **Nearest**
  repeats frames, **Blend** fades from one to the next, and **Smooth** works out how things move
  and draws them on their way. Smooth gives the best slow motion for most footage. Where the
  light flashes or things change shape quickly, Blend can look better.
- **Blur** adds the motion blur of a camera with a slower shutter, following what moves in the
  picture; 180° is a film camera's usual shutter. To blur a clip that you move with keyframes, use
  **Motion blur** in the Video tab instead.

## Transitions

A transition plays across the cut between two clips on a video track.

- Drag one from the library's **Transitions** tab onto a cut, or click it to add it after the
  selected clips, or press <kbd>Shift+T</kbd> to add one at the end of the selected clips.
- The badge on the cut shows the transition; drag its edge to change its length. Its settings are
  in the inspector's **Transition** tab.
- **Apply the transition to every cut** copies it to every cut; **Remove the transitions of the
  selected clips** takes them off. Both are in the command palette.

A transition that needs more footage than a clip has holds the clip's edge frame.

## The canvas

With nothing selected, the inspector shows the sequence's **Canvas**: its ratio (16:9, 9:16, 1:1,
4:5, 4:3 or 21:9), its size and frame rate, and the **Background** behind the clips: a colour, a
blurred copy of the picture, or a picture you choose. Changing the ratio keeps your clips as they
are and centred.

Under **Motion blur**, the **Shutter** says how much of each frame the blur covers (180° is half a
frame, 360° a whole one) and **Samples** how many copies of the clip make each frame: more look
smoother and cost more. The preview takes every sample at Full quality; at 1/2 and 1/4 it takes
fewer and the quality button says so ("blur 4/8"). Export always takes them all.

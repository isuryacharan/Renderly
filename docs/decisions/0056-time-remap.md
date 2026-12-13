# 0056. Time remap: keyed source time, evaluated as stretches that run one way

- Status: Accepted (on the owner's behalf while the owner was away, 2026-12-13)
- Date: 2026-12-13
- Slice: S9.6

## Context

S9.6 asks for a clip whose source time is keyed: it may run at any speed, hold, and run backwards,
shaped in the graph editor like any other property. It must work for footage and for compound
clips, at every nesting level, with sound where sound makes sense, and the preview must equal the
export. Speed (0002), freeze frames and reverse (0052) already say how a clip's time runs, so the
first question is how they live together.

## Decisions

### One source of timing per clip: the `remap` component

A remapped clip holds a `remap` component with one field, `time`: the source time shown, in whole
flicks of the media (or of the nested sequence), keyed over clip time by the ordinary key lists
(hold, linear, curves with handles, and loop, ping-pong and continue outside the keys). Such a
clip stores `in: 0` and `speed: 1` and has neither a speed curve nor a `reverse` component; the
project check refuses anything else. `keepPitch` stays on the `speed` component.

The values are absolute source times, not offsets or speeds. A key then says "this picture, at this
moment", which is what people place keys for, and a trim or a split has nothing to recompute.
Keying the speed instead was not taken: a hold would need speed 0, every edit of one key would
move every picture after it, and the exact source time of a frame would be an integral.

Outside a file the value is held at its first or last moment, so a curve that overshoots shows the
first or last frame, never nothing. A compound's nested sequence may be read past its end, which is
empty, as at any other speed.

`clip.remap` adds and removes it, linked sound and captions along, one undo step:

- **In**: a constant speed becomes two linear keys, a speed curve becomes eased keys fitted until
  they are within a hundredth of a frame of it, a reversed clip keys that run down, a freeze frame
  one key that holds. Every frame stays as it was; clip markers of a reversed clip go back to
  real source time.
- **Out**: the clip gets the constant speed that runs from its first to its last source moment, to
  the nearest thousandth when that lands within 3 ms (reversed when that runs down, a freeze frame when they are the same). Where there is none (a
  speed outside 0.1 to 10, a compound running backwards) it plays at speed 1 from its earliest
  end. What lies between the ends is lost, which the undo step brings back.

`clip.speed` and `clip.reverse` leave remapped clips alone, and say so when nothing else is
selected. `clip.freeze` on one makes a still of the moment shown there.

### What the edits do

- **Trim and split** move the keys with the clip and never cut them: keys may lie before the
  clip's start or after its end, as looping lists already do. Every frame left is bit for bit the
  one that was there, extending a trimmed clip brings back what was trimmed, and **rejoining** the
  halves of a split is exact. A trim has no source limit: past the keys the value is held.
- **Ripple, moves, copy and paste** carry the component. Paste attributes refuses it, as it does
  reverse: its values are moments of one source.
- **Linked sound** has the same keys. Editing the keys of one clip of a link changes those of its
  partners whose keys were the same before, in the same step.
- **Clip markers** stay on their source moments, and show at every time the clip passes them.
- **Fades, keys of other properties, parents, mattes and links** are in clip time, as before.
  `time` itself takes no expression (below); other properties may follow it.
- **A new frame rate** moves the clip's edges; the keys keep their clip times.
- **Captions** linked to the clip follow the same map. Generating captions leaves remapped clips
  out and says why, as it does reversed ones.

### Evaluation: cut into stretches that run one way

A decoder reads forwards or (0052) backwards, and the engine asks of a run that its source time
only grows. So core cuts a remapped clip where its time turns: at keys, at the extremes inside a
curved span and where the value meets the source's ends. Each stretch becomes a graph clip of its
own with the same clip id: a run forwards, a still, or a run backwards in reversed source time.
The engine keeps its one edit list, its decoder budget and its reverse path. What it gains is one
field, `sourceClock`: the source time at a timeline time, in whole flicks, evaluated from the keys
themselves. Nothing is sampled into a table.

`Clock` (0041) gains steps: a straight line, then any number of key lists or clip timings, each
rounded to whole flicks. A remapped compound cuts its span the same way and lowers its nested
sequence once per stretch, with the key list as a step of the nested clock. Inside, everything
reads that clock: texts, keys, effects, cameras, parents, mattes, and any remap nested deeper.
Where a nested clip begins and ends on the played timeline is found by bisection over whole
flicks, so the picture at every time is the nested sequence's at the mapped time. The compound's
own transform, effects and fades stay in its own clip time.

Frame edges: a forwards run shows the frame that holds the moment. The reverse path leans a
millisecond (0052), so a backwards stretch asks for a moment 1 ms and 1 flick earlier in reversed
time, which makes it show the same frame for the same value. With blending or flow the lean is
one source frame instead: the pair and the phase are then those of the forwards run. A held moment
shows the nearest frame, also with blending or flow.

The whole map is in the graph hash. The frame hash has the mapped times, and now also the source
speed around the frame for clips with footage blur, whose picture depends on it.

### Sound

A stretch is a voice through the same map, pitch kept or not, forwards or backwards (0052 already
turns sound round). A held stretch is silent, and so is a stretch faster than 16×: it would be
noise, and reading it would pull minutes of sound into memory for a moment. Inside a remapped
compound the volume, pan, fades and effect keys of the nested clips are read at the mapped time:
a voice and each stage around it may carry the clock their times are counted in.

### Reverse copies

The stretches that run backwards ask for reverse copies (0052) as reversed clips do, in the
preview only and only while the picture moves.

### In the editor

The Speed tab's mode gains **Remap** (also the action `clip.remap`, no key): the source time at the
playhead with its keyframe control, the speed there, and a button that opens the curve
(`clip.remapGraph`). The graph editor shows it as any one-value list, in seconds of source; its
speed graph reads in ×, so it is the clip's speed, negative where it plays backwards. A dragged key
keeps to frames of the sequence and inside the source. `component.setMany` edits a key of a remap a
clip has; it never adds one. Thumbnails, waveforms, caption pages and beat markers follow the map;
held stretches and those faster than 16× draw no waveform, as they make no sound. Opening a
remapped compound goes to the moment it shows; leaving goes back to the nearest time that shows the
nested playhead, or where the playhead was when none does.

## Left out, with what happens instead

Decided while the owner was away (2026-12-13). The first item is the one place where "a remapped
compound equals its frames at the mapped times" is not met: while a nested transition plays.

- Transitions **inside** a remapped compound are left out: the nested clips meet with a cut.
- A transition beside a remapped clip holds that clip's edge frame, as beside any clip at another
  speed.
- No expression can drive `time`: where the stretches begin could not be worked out from an
  arbitrary function.
- Texts, stickers, adjustment layers, nulls and cameras have no source time and cannot be remapped;
  they can be put in a compound clip.
- A compound takes no speed curve, as before: a remap does that and more.
- A very fast stretch decodes every frame it passes. Use a hold to jump.

## Consequences

- Schema version 32 (renumbered at integration if needed). The upgrade from 31 changes nothing
  stored.
- Several graph clips may share one clip id on a layer. Code that looks one up by id gets a
  stretch, so it must ask by time.

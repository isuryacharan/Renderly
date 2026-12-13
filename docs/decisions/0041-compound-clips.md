# 0041. Compound clips: inlined layers, footprint intermediates, one decoder budget

- Status: Accepted (owner, 2026-12-11); built in S7.2
- Date: 2026-12-10
- Slice: S7.2 (post-1.0 plan, phase 2, M7 Nesting and rigging)

## Context

A compound clip is a clip whose source is another sequence (`clip.sequence`). The schema has
allowed it since version 1, `sourceDuration` measures it, and `clip.add` refuses one that would
contain itself (`reaches` in `timeline-commands.ts`). Nothing draws it: `evaluateSequence` skips it
with the reason `"compound"`, and `evaluateAudio` gives it no voices.

S7.2 makes compound clips draw and sound. The plan sets three rules: there is no "collapse"
switch, so a compound is always drawn at on-screen density; an intermediate, when one is needed,
is sized to the compound's footprint on screen, never to the nested sequence's own size; and
nested runs share the one edit list and the one decoder budget. M7's exit asks that a camera zoom
800% into a compound holding text and a 4K still and come out within tolerance of the same
layers un-nested.

Three questions had to be settled before building:

1. How does the evaluator turn a compound into layers the engine already knows how to draw?
2. When is an intermediate picture needed, how big is it, and how is its memory accounted?
3. How do nested runs share decoders, and what happens to time and sound?

The code this builds on:

- `GraphLayer` is one track: one clip at a time, drawn through the clip's `LayerTransform`.
- Since decision 0033 every placement is `layerMatrix(t, width, height)`. The compositor samples
  through its inverse (`uLayerFromFrame`) and the matrix is derived per draw, not stored.
- Layer targets, the `placed` picture for clip effects and the transition sides are
  output-size half-float targets reserved in `MemoryBudget` (`packages/engine/src/memory.ts`).
  S7.1 pools them and lets plain layers draw straight into the composite.
- Decoders: a pool per device tier (decision 0022: 6, 4 or 3), served by `wantedRuns` in
  `packages/engine/src/timeline.ts`, current runs first, top layer first.

## Options

**How a compound draws.**

- *Render the nested sequence into a picture of its own size, then place that picture like
  footage.* Simple, and it is what the engine does for media. But a 1920 × 1080 nested sequence
  zoomed 800% is upscaled eight times, which fails M7's exit, and every compound costs a full
  frame of memory even when it is a small inset.
- *A "collapse" switch that inlines the layers when it is on.* People must learn when to turn it
  on, and the default is the blurry one. The plan rules it out.
- *Always inline; isolate only when the picture needs it.* The evaluator copies the nested
  layers into the parent graph with the outer placement multiplied in front of their own, so each
  source is resampled once, at its final size. Only a compound whose own stages need the nested
  picture as a whole (opacity over overlapping layers, a mask, effects, a blend mode) draws into
  an intermediate first, and that intermediate is already in frame space.

**The intermediate's size.**

- *The nested sequence's size.* Wrong density when zoomed, and wasteful when small.
- *The output frame.* Right density, simple, but a 200-pixel inset costs a whole frame.
- *The compound's footprint:* the bounding box of its picture box through its matrix, clipped to
  the output frame. Right density and only as large as what shows.

**Decoders for nested runs.**

- *A decoder budget per nesting level.* Easy to reason about, but six decoders per level runs out
  of hardware on two levels.
- *One edit list for the whole tree.* Nested video becomes cuts on layers of the parent's edit
  list, and the existing `wantedRuns` priority decides which get streams.

## Decision

### The evaluator inlines

- `evaluateSequence` evaluates a compound clip's sequence recursively and puts its layers in the
  parent graph at the compound's track. A track holding compounds becomes as many consecutive
  engine layers as the deepest stack among its clips needs (its *sublayers*); a plain clip on
  that track uses the bottom sublayer. Inlined layers keep their nested order (bottom first) and
  their own kinds (video, text, sticker, adjustment), and their transitions.
- Each inlined `GraphClip` gets a **chain**: the outer placements it is drawn through, innermost
  first. A chain link is the compound clip's transform and keys, its clip start (for clip time),
  and the fit that maps the nested frame (`w' × h'`) into the parent's frame-sized layer, exactly
  as `fit` maps a picture today. The layer's matrix at time `t` is

  ```
  M = O(t) · F · L(t)
  ```

  where `L` is the nested clip's own `layerMatrix` at the nested size, `F` the fit, and `O` the
  compound clip's `layerMatrix` at the parent's size. Deeper nesting multiplies more links.
  Parenting (decision 0042) and cameras (decision 0043) add links to the same chain. The engine
  receives the chain as data and multiplies it per refresh (`runMatrixAt`, replacing
  `runTransformAt`'s use for placement); `graphHash` and the frame hash include it.
- **Time.** A nested clip's timeline times are mapped through the compound clip: nested time
  `n = in + (t − start)` at speed 1, or through the clip's constant speed. Nested clips are cut to
  the compound's window `[start, start + duration)`. A compound clip may have a constant speed or
  be a freeze frame (every inlined run becomes a freeze frame at the mapped time). A speed curve
  on a compound is refused by `clip.speed` until time remap (S9.6): two curves do not compose
  into one curve of the stored form.
- **Bounds.** A compound shows only what lies inside its nested frame, less its crop, like any
  picture. Inlined layers carry the compound's box through `O · F` as clip planes (each nesting
  level adds four half-planes in frame pixels, tested in the layer programs; up to 16 planes, so
  four levels of clipping, after which the compound draws into an intermediate). Crop on a compound
  only moves those planes and needs no intermediate.
- **Background.** The nested sequence's background is not drawn inside a compound: a compound is
  transparent where its layers draw nothing, so it equals its layers un-nested. The background
  shows when the sequence is played or exported itself.
- **Limits.** Nesting depth is capped at 8, checked by the commands and by the schema's
  whole-project check (as cycles already are), so no stored project can exceed it.

### When an intermediate is needed

Normal "over" compositing is associative, so inlining gives exactly the picture an isolated group
would. A compound is drawn **isolated**, into an intermediate, only when that stops being true or
its own stages need the whole group:

- it has pack effects, a mask, a matte (S7.5), a chroma key, a grade that changes the picture, a
  blend mode other than normal, or opacity below 1 with more than one inlined layer drawing at
  that time;
- inside it, an adjustment layer or a layer with a blend mode other than normal (both must stop
  at the compound's bottom);
- it is in a transition (the transition already draws each side whole, into its side picture);
- its clip planes would pass 16.

The decision is made per frame by core (`FrameLayer` gains `isolate`), so preview and export
agree.

**The intermediate is in frame space at the output's resolution.** The inlined layers are drawn
through their full chains into it, so nothing is resampled twice. It covers the compound's
footprint: the bounding box of the compound's box through `O`, clipped to the frame and rounded
out to whole pixels. With pack effects it is the whole frame, because effects may spread past the
clip (a glow), as clip effects do now (the `placed` picture). The intermediate is then drawn 1:1
with the compound's mask, matte, opacity and blend. Motion blur on the compound itself draws the
intermediate at each sample's placement relative to the frame's (`O(tᵢ) · O(t)⁻¹`), the one place
a picture is resampled twice.

**Memory.** Intermediates come from S7.1's target pool, sized up to multiples of 64 pixels to
limit churn, and are reserved in `MemoryBudget` under `compound <depth>` keys. Drawing is depth
first, so at most one intermediate per nesting level is alive (siblings reuse it); the worst case
is 8 output-size targets. Past the ceiling a compound draws inlined without its group stages and
is counted with the refused layers in the performance HUD; export has its own budget and
degrades the same way.

### One edit list, one decoder budget

- `cutsFromGraph` lowers inlined video and sticker clips to cuts on their sublayers like any other
  layer, with their chains and mapped timing. There is no per-level budget.
- `wantedRuns` serves current runs first, top layer first; inlined layers sort by their place in
  the flattened stack, so a compound's top layer is above its bottom one. Layers left without a
  stream show their nearest keyframe twice a second, as today.
- A sequence used by two compound clips gives two sets of runs, each with its own streams.
  Sharing work between them is prerender's job (S9.3), which keys intermediates by the frame hash.

### Sound

`evaluateAudio` recurses the same way: nested voices become voices of the parent's mix on lanes
of their own, mapped through the compound's time and speed, cut to its window. The compound
clip's `audio` gain is added to each nested voice's gain in dB, its `audioFade` envelope
multiplies theirs, and its pan is a second balance stage after the voice's own (a new optional
`balance` on `AudioVoice`). Solo inside a nested sequence counts only within it. A muted or
hidden compound track behaves as for any clip.

### Commands and schema

- No schema change: compound clips are already stored. The depth cap joins the whole-project
  check; no stored project can be deeper today, because nothing can make one.
- `compound.make { sequence, clips, id, sequenceId }`: the selected clips (with linked partners)
  move into a new sequence of the parent's size, rate and background; one nested track per source
  track, same kind, order and settings, with an id derived from the source track's
  (`deriveId("nest:" + track + ":" + sequenceId)`); clip ids are kept (they move, they are not
  copied). One compound clip takes their place on the lowest source picture track, spanning
  them; one linked audio compound when sound was selected. One undo step.
- `compound.expand { clip }`: the reverse. Nested clips go back to the parent tracks whose derived
  ids match the nested tracks, others to new tracks above, at the compound's start minus its
  `in`, through the compound's transform only when it is the identity (otherwise refused with a
  reason until parenting can carry it); the nested sequence is removed when nothing else uses
  it. Make then expand gives back the original bytes.
- Opening a compound's sequence is view state (a tab per open sequence, spec tier 2).

## Consequences

Tests that prove it:

- Golden frames: a compound holding a text and a 4K still under an 800% zoom (the compound's
  scale until the camera exists, then a camera, decision 0043) against the same layers un-nested,
  within golden tolerance; a compound with opacity 0.5 over two overlapping layers against the
  CPU reference drawing it isolated; a nested multiply layer that stops at the compound's bottom;
  a cropped compound; three levels of nesting.
- Core: make then expand restores the bytes (property test over random selections); a cycle and
  depth 9 are refused; a random edit fuzz never stores either; nested times map exactly at clip
  edges and under constant speed.
- Sound: the AudioWorklet's mix of a compound with two nested voices equals the export path's
  bit for bit (the existing null test).
- Engine: unit tests of sublayer assignment, chain matrices and `wantedRuns` with nested runs;
  intermediates reserved and released (accounting returns to its start after the compound
  leaves); the refused path draws without its group stages and is counted.
- `pnpm bench`: a scenario with a three-layer compound over 1080p footage at 60 fps.

Costs: the layer count of a track is now the deepest compound on it, so S7.1's direct drawing and
pooling carry the load. Isolation is decided per frame, so a compound whose opacity is keyed can
switch between inlined and isolated pictures; both are the same picture, so nothing jumps. Speed
curves on compounds waited for S9.6, which gives them a time remap instead (decision 0056).

## As built (S7.2)

Built as decided, with these differences:

- Intermediates are output-size targets, one per nesting level (plus a second when a blend mode
  or an adjustment layer inside needs one), reserved as `compound <depth>`, drawn and composited
  within the compound's footprint by scissor; not textures sized to the footprint. A level no
  compound used in a frame is given back at the end of that frame.
- A nested sequence of another shape is placed through its fit, but its clips' picture boxes and
  text units assume the played frame's shape: right for the same shape, approximate otherwise.
- Transitions inside a compound are kept only when the compound plays at speed 1; a compound clip
  itself takes no transition. A text mask inside a compound is approximate. Motion blur of the
  compound's own placement is not done (nested clips' own blur goes through the chain).
- Sound: a compound's voices carry an outer stage (its volume, balance, fades and normalisation)
  in the one mix plan, so the AudioWorklet and export run the same code; the null tests compare a
  compound with the same settings on the clips, bit for bit, in any chunking (mixer level, not the
  browser's worklet).
- The golden harness draws pictures at the frame's size, so "a 4K still under an 800% zoom" is a
  test pattern under the zoom, sampled once at its final size, against the same layer placed
  directly; the 4K density itself is not measured there.
- `compound.make` puts the compound on the lowest video track holding a moved clip and refuses to
  cover a clip left there; it needs at least one clip on a video track. `compound.expand` takes a
  compound at speed 1 with no components whose clips all lie inside its window.
- The editor's actions were built after S7.2 (`apps/editor/src/compound`, 2026-12-12).
  `ViewState.sequence` names the open sequence and `ViewState.nest` the way back to the main one
  (per level: the parent, the compound clip, its playhead, zoom and scroll); neither is project
  data. The sequence at the bottom of that path, not the open one, is what export and the project's
  cover take unless the person chooses otherwise in the export dialog.

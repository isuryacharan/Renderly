# 0038. Motion paths: spatial tangents on pair keys, and auto-orient

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-10
- Slice: S5.4 Motion paths (post-1.0 plan, M5 Motion foundations)

## Context

A pair key list (position) moves in a straight line from key to key; only the timing between keys
is curved (decision 0037 and the "Keyframes (S2.2)" row in `MEMORY.md`). Motion design needs the
place itself to follow a curve, seen and shaped in the viewer, and a layer that turns to face the
way it moves.

## Decision

**Keys gain optional spatial tangents.** A key may hold `pathIn` and `pathOut`, offsets from its
value in the value's own units (for position, shares of the frame). A span where either end has
one is the cubic P0 = A.v, P1 = A.v + A.pathOut, P2 = B.v + B.pathIn, P3 = B.v. Spans without
tangents keep the exact straight `mix` they had, bit for bit, so stored projects play as before.
Schema version 23 (`upgrade22to23` changes nothing stored).

**Timing stays where it is; place follows arc length.** The span's ease gives progress p (0..1) as
before, and the point is the one at arc length p × L along the cubic, through a cumulative-length
table of a fixed 1,024 steps (`motion-path.ts`, `PATH_STEPS`). A linear ease therefore moves at an
even speed along the curve, and the result is a pure function of the keys. The table's error falls
with the square of the step; at 1,024 an insert moves the motion by under 1e-6 of the frame
(measured: 1.2e-5 at 256 steps, 7e-7 at 1,024). The last 16 tables are kept, since a layer asks
for the same span every frame.

- **Arc length is measured in the value's units, not screen pixels.** On a 16:9 frame a share of
  the width is longer than one of the height, so the speed along the path on screen is not exactly
  even when the path turns between horizontal and vertical. Chosen so key edits and the evaluator
  need no sequence, and resizing a sequence does not retime motion.
- **Overshooting eases** (p outside 0..1) carry on in a straight line along the end direction by
  the same share of the length. An insert where an ease overshoots keeps the motion only
  approximately; the property tests use eases that do not overshoot.

**Inserting a key keeps the path.** `insertKey` splits the cubic by de Casteljau at the parameter
of the insert's arc-length share and writes the halves' tangents onto the neighbours and the new
key, so inserts, trims (`shiftKeys`) and clip splits keep the motion (property tests, 1,500 and
1,000 random cases). Inserting outside the keys drops the end key's outer tangent, which shaped no
span.

**Auto-orient is a transform flag that only changes the evaluated rotation.** `transform.autoOrient`
(optional boolean, set by the `transform.autoOrient` command; `component.setMany` takes only fields
with defaults). Core's evaluator puts the frame's aspect on the layer (`LayerTransform.orient`) and
`transformAt` adds the path's direction on screen, atan2(dy, dx × aspect) in degrees clockwise, to
the rotation. Nothing else in placement changes, so the move to a layer matrix (S5.1) takes it as
it is. Where the path stops (before the first key, after the last, an ease that holds) the
direction is the nearest span's end direction. Separated axes use a central difference.

**Commands.** `keyframe.set` takes `pathIn` and `pathOut` (null removes one), only on a pair's
key. `keyframe.path` makes a pair's path smooth (Catmull-Rom-like tangents, a third of the distance
to each neighbour) or straight, one undo step. Separating a pair whose path is curved is refused
with the key to straighten (the per-axis lists cannot hold a spatial curve), and the Separate button
is disabled with that reason.

**Viewer.** For one selected clip with position keyed as a pair, the overlay draws the path, a dot
on each frame (close dots are slow), a square at each key (filled at the playhead) and a round
handle at each tangent's end. Dragging a handle is one gesture over `keyframe.set`; the key's
other tangent turns to stay opposite, keeping its length, unless Alt is held. Actions: "Make the
motion path smooth", "Make the motion path straight", "Orient along the motion path" (pressed
when every selected clip has it), in the inspector's Transform section; no default keys.

## Consequences

- Golden frames: a clip on a curved path with auto-orient, 1.3 s in, against the CPU reference.
- The graph editor's value graph of a pair still shows each axis over time; it does not show the
  spatial curve (the viewer does).
- Not done: dragging a key's square in the viewer (move the key's value), tangents on anchor and
  scale pairs in the viewer, arc length in screen pixels.

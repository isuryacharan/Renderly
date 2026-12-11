# 0037. Graph editor: a view of the stored curves, and pairs keyed per axis

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-10
- Slice: S5.3 Graph editor (post-1.0 plan, M5 Motion foundations)

## Context

Keys already hold a curve per span (decision row "Keyframes (S2.2)" in `MEMORY.md`): a cubic in
progress space, handles stored as `[time offset in whole flicks, progress offset]`, "auto" and
"bezier" keys deriving handles that are not written. People shaping motion want to see and drag
that curve, as a value over time and as a speed over time. Position, scale and anchor are pairs
keyed as one list, so their X and Y cannot ease differently; the spec's tier-2 line asks for a
"keyframe curve lane under the clip".

## Decision

**The graphs are views of the stored curve, nothing new is stored for them.**

- The value graph draws `valueAt` of the property's key list. A handle sits where its curve's
  control point lands in value units (`time`, `a + progress × (b − a)`); dragging it writes the
  handle back in progress space, its time clamped to the span and rounded to whole flicks. Keys
  of a one-value list drag in time (snapped to frames, between their neighbours) and value. A pair
  kept as one list has no value handles, because one progress curve shapes both of its values.
- The speed graph is the analytic derivative of the same curve (value units a second, signed for
  one value, the length of the velocity for a pair). It is derived and never stored: dragging a
  handle there changes the handle's reach and progress so the speed at the key becomes the speed
  dropped, then writes the handle as before. The reach is at least a hundredth of the span.
- Each drag is one store gesture over a new command, `keyframe.set` (one key of one clip: its
  value, time, handles, ease), so it is one undo step; Escape cancels. The other handle of the key
  follows so the curve stays smooth through it (same speed, its own reach); Alt drags one alone.
- The panel shows in the timeline's place (`graph.toggle`, Shift+G), the timeline staying
  mounted. Mode, lane and the chosen property are view state kept in localStorage
  (`renderly:graph:v1`), not the project.
- The lane on timeline clips (`graph.lane`) draws the chosen property over each selected clip's
  body with the graph's own drawing function (`drawLane`).

**Pairs can be keyed per axis (project schema version 22).**

- The transform gains `separated`, a list of the pairs (position, scale, anchor) keyed per axis.
  Their keys live under `position.x` and `position.y`; the pair's own field keeps the value of an
  axis that has no keys. Absent means none, so the upgrade from 18 changes nothing stored.
- `keyframe.separate` (one undo step) separates by writing out every derived handle first, then
  copying the list per axis, so the motion is unchanged at every time. Joining puts both axes on
  the union of their key times (through the existing motion-keeping insert), then merges span by
  span; it is refused, with the time, when both axes move in a span with differently shaped
  curves, rather than baking keys and losing the easing. Property tests check both ways.
- Every keyframe command and `component.setMany` accept `position.x`; naming `position` on a
  separated pair means both axes. The evaluator reads per-axis lists. Animation presets refuse a
  separated pair (they write whole-pair keys).

## Consequences

- Nothing about how a frame is computed changes; graph edits are ordinary key edits, so preview,
  export and golden frames need no change.
- A separated pair cannot carry spatial tangents (S5.4 motion paths); separating such a pair is
  refused there.
- The speed graph's handle drag is the one place a view edits through a derived quantity; its
  test checks the dropped speed is the evaluated speed.

## Alternatives considered

- Storing curves in value space for the graph: two representations of one curve, and every
  existing key would need converting.
- Joining by baking a key every frame when axes differ: silently loses the easing; refused instead.
- Separation as a flag on each key list: the flag belongs to the property, and a list with no keys
  could not say it.

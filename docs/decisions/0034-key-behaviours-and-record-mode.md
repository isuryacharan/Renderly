# 0034. Key behaviours and record mode

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-10
- Slice: S5.2

## Context

S5.2 asks for three things: a record mode that keys whatever property the person changes, one
command that eases every key at a time, and a per-property choice of what happens before the
first key and after the last (hold, loop, ping-pong, continue), evaluated in closed form in
`packages/core/src/keyframes.ts`. The last one is a schema change.

Key lists reach many readers: the evaluator in core, the render and export workers (through the
frame graph), the audio mix (volume and pan keys every 128 samples), text animation and effect
parameters. Every one of them calls `valueAt(keys, t)`. Trims, splits, speed changes and rejoins
also rewrite key lists, and each of them promises the visible motion does not change.

## Options

**Where the behaviour is stored.**

1. A separate record on the component, `extend: { [field]: { before, after } }`. Clean data, but
   every reader of a key list would need the record beside the list: a new argument through the
   frame graph, the engine's transform and effect runs, the mix plan and text states.
2. On the end keys of the list itself: the first key may carry `before`, the last `after`.
   Every reader already has the list, so `valueAt` gets the behaviour for free; the cost is an
   invariant (only the ends carry it) that every edit of a list must keep.

**What a trim or split does to a looping list.** A trim past the first key used to add a key at
the new start and drop the keys before it. With a loop that shortens the cycle, so the motion
after the cut changes.

1. Rebuild a cycle starting at the cut: a loop jumps from the last value to the first at each
   boundary, which a key list can only approximate.
2. Keep every key and let keys lie before the clip's start (`t` may be negative). The motion is
   exact, and a rejoin finds the right half's list equal to the left's.

## Decision

- The behaviour is stored on the end keys (`before` on the first, `after` on the last; one of
  `loop`, `pingPong`, `continue`; none means hold). The schema refuses either field on any other
  key. Edits that can change which keys are the ends (`insertKey`, `keyframe.move`,
  `keyframe.remove`, rejoin, speed changes) put the behaviour back on the new ends
  (`placeBehaviour`). Schema version 19; `upgrade18to19` changes nothing stored.
- Loop and ping-pong map the time back into the keys in whole flicks (`modulo`), so a looped
  value is bit for bit the value inside the keys and exact at every boundary. Each cycle is
  closed on the keys' side: every boundary after the keys shows the last key's value (as the last
  key itself does), every boundary before them the first key's.
- Continue goes on in a straight line at the slope the end span has at its end: the straight
  slope for a linear span, the handle's slope for an eased span (the span's straight slope when
  the handle is vertical), none for a held span. A single key is constant whatever its behaviour.
- A list that loops, ping-pongs or continues keeps all its keys through trims and splits; key
  times may be negative (before the clip's start). Lists that hold behave as before.
- Inserting a key outside the keys of a cycling list takes the value shown there and makes the
  cycle longer: outside the old keys the motion becomes the one the new key asks for. Inside the
  keys insertion keeps the motion, as before.
- A speed change moves keys to the clip times that show the same source moments. Keys of a list
  that holds on both sides are clamped into the clip, as before version 19; a cycling list's keys
  are not, and move by the end speeds beyond the clip's ends, so its cycle stays on the same
  source moments (back to the old speed, the keys are where they were).
- Record mode is view state (`ViewState.record`, off whenever a project opens). With it on,
  inspector and viewer changes dispatch their usual command with `time` at the playhead and
  `record: true`; `component.setMany` and `effect.set` then give a field that can animate
  (numbers, lists of numbers, colours) a key list if it has none. Fields that cannot animate
  (choices, switches) are set as before. A drag stays one store gesture, so one undo step.
- `text.setStyle` takes `record` too, for whole texts only (refused with a range): every value of
  the patch that can animate is keyed at the playhead. While recording, the Text tab styles the
  whole text even with a range selected in the viewer, since keys apply to the whole text; a
  value inside the strokes list goes through `component.setMany` with `record`.
- `keyframe.easeAt` eases every key at a timeline time on the given clips, on every property of
  every component and effect, in one step; `keyframe.behaviour` sets before and/or after for
  fields of clips.

## Consequences

- No reader of key lists changed: the workers, the mix and text get the behaviour with the list.
- Every new edit of key lists must keep the end-key invariant; the store refuses a project that
  breaks it, so a mistake fails loudly instead of drawing wrongly.
- Keys before a clip's start are invisible on the timeline and in the inspector's key navigation.
- Auto handles of the end keys stay flat; a loop is not smoothed across its boundary.
- Caption looks (`captions.setLook`) are never keyed, so record mode leaves them as they are.

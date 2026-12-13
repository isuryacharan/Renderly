# 0054. Keyframes from a sound

- Status: Accepted (by the lead session on the owner's behalf while the owner was away, 2026-12-13)
- Date: 2026-12-13
- Slice: S8.5 (audio to keyframes), post-1.0 plan, phase 2, M8 Audio depth

## Context

People make a picture move with its music: a scale that swells with the level, an opacity that
flashes on the beat. The analysis is there already: waveform peaks (S2.4) and beats (decision
0050), both kept in the analysis cache. What was open is whether a property follows the sound live
or is given keyframes once, what a frame's level is, and what happens to what the property had.

## Decision

**Keyframes are baked once.** `keyframe.bake` takes a value for every sequence frame of a stretch
and writes ordinary linear keyframes. The sound is analysed and turned into values before anything
is dispatched, and the values travel in the payload, so the command gives the same project
wherever it runs. No project data changes (no new schema version), and nothing follows the sound
afterwards: if the sound moves, the person makes the keyframes again (the window says so).

### What a frame's value is

- **Level**: the loudest waveform peak in the stretch of source the frame plays, on the sequence's
  frame grid, through the clip's trim, speed, speed curve and direction. Linear amplitude, so the
  motion looks like the waveform drawn on the clip. Optional smoothing is a raised-cosine average
  centred on the frame, so it does not lag the sound (it also starts before it).
- **The range is the whole clip of sound's**, after smoothing: its quietest frame is the low value,
  its loudest the high one, even when the target shows only a part. Two targets under one sound
  then move alike.
- **Beats**: a pulse whose peak is on the frame nearest the beat, rising in a straight line over
  the attack and falling over the decay. Where two overlap the higher counts. Only beats the clip
  plays count.
- **The sound is the file's**: the clip's volume, fades, effects, mute and solo do not count. A
  muted guide track can lead, and mixing afterwards does not put the keyframes out of date. Turned
  off video-clip sound (detached), freeze frames and compound clips are not offered.

### What happens to the property

- Keyframes inside the stretch are replaced. Outside it every frame keeps its value: the old
  motion is keyed on the frame either side of the stretch, and a property without keys holds its
  own value there. Motion that loops, ping-pongs or goes on past its keys is written out a frame at
  a time first.
- An axis of a pair leaves the other axis as it was. Linked scale bakes both.
- A property that follows an expression is refused, with the reason: keyframes would not show.
  So are values outside the property's range, locked tracks and a sound that does not play while
  the clips do.
- **Redundant keys are dropped**: one that lies on the line between its neighbours, within 1e-12 of
  the largest value, changes no frame. Silence and steady sound cost two keys, a pulse three to
  five; a lively level keeps nearly one a frame.
- At most 20,000 keys a property (about eleven minutes of level at 30 fps). More is refused with
  advice, not thinned: thinning further would change frames.

### Interface

**Keyframes from a sound…** is in the right-click menu of every keyframe control that can have an
expression, and in the command palette (`keyframes.fromSound`, which asks for the property). The
timeline draws only the keyframe diamonds that are at least half a diamond apart; before, hundreds
of them would have covered the clip and cost a path each.

## Alternatives

- **A live link** (an expression reading a sound): the evaluator would need the analysis in the
  render and export workers, and a project without its cache would draw differently. The baked
  curve of decision 0044 would hold it, but could not be edited as keyframes.
- **Decibels** instead of amplitude: quiet rooms and tails then move the picture as much as the
  music does. It can be offered later as another thing to follow.
- **Reducing keys by a tolerance**: fewer keys, but the frames no longer equal the sound.

## Checks

Unit tests compare the baked keys with the analysis at every frame for seven clips (trimmed, slow,
fast, speed curves, reversed), and the motion outside the stretch before and after for random
keys. The scenario "keyframes from a sound" in `scripts/app-e2e.mjs` compares the baked scale with
the samples of a generated song trimmed and played at 1.5×, the pulses with its known beats, and
the preview with the export.

## Found on the way

- **A film with a sound-only file on its timeline could not be exported** ("Cannot open source 1:
  no-video-track"): the exporter opened every source as video. Exporting the current frame and the
  project's cover failed the same way. It now opens only sources with pictures to show.
- **`drivableRange` gave no ranges** (S7.6): it read a field the schema library no longer fills, so
  expressions were not held inside a property's range and whole-number fields counted as drivable.
  It now reads the schema's own checks.

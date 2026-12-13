# 0060. Transcript editing

- Status: Accepted (on the owner's behalf while the owner was away, 2026-12-13)
- Date: 2026-12-13
- Slice: S11.5 (transcript editing), post-1.0 plan, M11

## Context

Cutting an interview means finding words in a waveform. The words are known already: speech
recognition (decision 0016) keeps them with their times in the analysis cache (0049). What was
open is what a deletion does to the rest of the timeline, where exactly it cuts, and how deleted
words can stay on view and come back without storing a second version of the edit.

## Decision

**The transcript is derived, never stored.** The words belong to the recording, the clips say
which stretch of it they play, and the two together give the transcript of the open sequence. A
word belongs to the clip that plays its middle. A word of a recording on the timeline that no clip
plays is shown struck through, beside the clip it was cut from. Trims, splits, speeds and undo need
no care: the list follows the clips. There is no new project data and no schema version.

It follows that footage trimmed by hand shows as removed words too, and that once no clip of a
recording is left, its words are gone from the list (undo brings them back).

### Deleting: `words.remove`

The command takes stretches of timeline time, worked out before it runs, and takes them out of the
whole sequence in one undo step:

- Every unlocked track closes up by the same amount, so linked sound, captions, a second camera
  and another speaker keep their place against the speech. Markers and the in and out marks move
  with it.
- Titles and adjustment layers without keyframes, and unlinked sound that says nothing (a music
  bed), play on through the cut and lose their end instead of jumping.
- What another speaker says at the same moment goes too. The interface says how many words.
- Locked tracks stay. Words on one are refused, and so is an edit that would move a clip away from
  its linked partner on one.

### Where it cuts

On the frame grid, at the frame edge with the least sound within 10 ms of it. The pause before the
deleted words stays and the pause after them goes, but for up to 200 ms of breath. Where words
touch, the cut is looked for up to 80 ms into both.

**Words are first trimmed to where they sound.** Whisper stretches a word over the pause beside it:
in the test speech "woman." runs 1.1 s and ends inside the first sound of the next sentence. A cut
at the given times took a piece of a word with it (peak 78 of 255). `soundingSpeech` keeps the
longest stretch a word sounds in, by the waveform peaks: quiet of 200 ms or more under 6% of the
word's own peak ends it, and sound beyond such a pause goes to the word it touches. Until the
waveform is known the recogniser's times are used. The cached transcript and the captions keep the
recogniser's times.

### Restoring: `words.restore`

It opens the space on every track and lengthens the clip beside the cut. Two halves that are
continuous again become one clip, so deleting and restoring gives back the same project. A title
that lost its end in the cut does not get it back (undo does). Refused when another magnetic track
has nothing to fill the space with.

### Filler words and silences

Nothing is removed without being listed first. Hesitation sounds (um, uh, äh, euh) are ticked.
Phrases that often mean something ("you know", "like"; English, German, French, Spanish) and words
said twice are listed but not ticked. Silences of 0.7 s or more are ticked and keep 0.25 s; both
numbers can be changed. A silence is quiet under 12% of the median level of the words, with nobody
speaking on another track. Removing the ticked ones is one undo step.

### Left out, with a reason shown

Reversed clips (the words would run backwards) and compound clips (open one to edit its words).
Clips without sound, muted tracks and freeze frames are not read.

### Interface

A **Transcript** tab in the library. Transcribing uses the existing window; the panel takes the
best transcript kept for a recording: the whole recording before parts, then the larger model.

## Alternatives

- **Storing removed words, or a "removed" flag on clips**: a second truth that every trim, split
  and undo would have to keep right.
- **Rippling only the tracks of the speaker**: the other camera and the titles would slide against
  the speech.
- **Fades at the cuts**: not needed while cuts land in silence. A cut inside continuous speech can
  still be heard; short fades there are a later addition.

## Checks

Core tests check the frames and samples left after a deletion, undo and restore byte for byte,
trims, constant speeds, two clips of one recording, locked and linked tracks, overlapping speakers
and the stretched-word case. The timeline fuzz test deletes and restores words. The scenario
"transcript: delete, undo, restore, follow, review" in `scripts/ai-e2e.mjs` transcribes the test
speech, then does the whole job in the browser. The test speech has no hesitations, so the scenario
changes one kept word to "uhmm": finding one a recogniser really wrote is not checked, and Whisper
tends to leave hesitations out of its text.

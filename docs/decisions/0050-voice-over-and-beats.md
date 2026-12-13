# 0050. Voice-over recording and beat detection

- Status: Accepted (owner, 2026-12-13)
- Date: 2026-12-12
- Slice: S8.4 (voice-over and beats), post-1.0 plan, phase 2, M8 Audio depth

## Context

People narrate a cut while watching it, and cut pictures to music. Both need times that can be
trusted: a take has to land where it was spoken, though sound takes tens of milliseconds to reach
the ears and to come back through a microphone; beats have to be within a frame of the music.
A recording must not live in memory or be lost with the tab, and nothing may leave the device.
Beats are also the first input of audio to keyframes (S8.5). No project data changes (no new
schema version): a take is a media item and a clip, and beats are clip markers (S5.5).

## Decision: voice-over

**The microphone is recorded on the preview's own `AudioContext`**, so what is played and what is
recorded are counted on one clock. An AudioWorklet mixes the input to mono, keeps its level for
the meter and, while recording, writes it to a 30 s shared ring. Its own output is silence: the
microphone is never played back, so nothing feeds back (we suggest headphones).

### Asking

`getUserMedia` runs only when the person presses "Turn on the microphone" in the voice-over bar,
and the microphone is let go when the bar closes. Echo cancellation, noise suppression and gain
control are asked off: they pump and thin a voice, and S8.3 will offer noise reduction that can be
undone. Refusal, no device, a device in use and a browser without the API each get a plain
sentence. The hosted app's permissions policy becomes `microphone=(self)` (decision 0029): the app
itself may ask, no frame may, and the browser still asks the person.

### Where a take lands

With the sample counts of one clock, the sample of the take that belongs at the playhead is

    offset = start + (output + input) × rate − first

- `start`: the context frame at which playback's first sample was mixed, from the playback
  worklet's clock (S0.4);
- `first`: the context frame of the first recorded sample;
- `output`: how long a mixed sample takes to reach the speakers: `currentTime` minus the time
  `getOutputTimestamp()` says is being heard, the median of up to 100 readings while recording;
- `input`: the microphone's delay as its track reports it (`getSettings().latency`), 0 if it
  does not.

The clip starts at the playhead where recording began, rounded to a frame, and reads the file from
`offset`; the lead-in stays in the file, so the clip's start can be dragged out. **The last two
terms are what the browser reports, not measurements of the person's hardware.** Bluetooth
headphones and some interfaces report too little, so the bar has "Adjust timing" (±500 ms, kept in
this browser) that shifts the takes that follow.

### While it plays

A count-in of 3 s (or 5, or none) is shown over the picture and clicked; it ends before recording
begins. Playback normally ends with the sequence, so the preview gained `holdOpen(until)`, which
makes the mix longer with silence (at most 4 hours past the start) without touching the project.
Recording ends on Stop, on pause, when the playhead jumps, when an edit restarts the sound, when
the device goes, when writing fails or falls behind, and when the preview restarts. Every one of
them keeps what was recorded so far.

### On disk

A worker drains the ring into closed part files of 2 s (24-bit mono PCM) in the project's
`media/.takes/<id>/`, beside a `take.json` with the sequence, the playhead and the offset. A
file open for writing is lost with its tab; closed ones are not, so **a crash costs at most the
last 2 s**. At the end the parts are streamed into one WAV file in `media/`, the media item and the
clip are added in one undo step (on a track named "Voice-over" with room, on an empty audio track,
else on a new one; never over another clip), and the parts are deleted once the project is saved.
When a project opens in the tab that writes it, takes left behind are finished the same way and
the person is told. A Web Lock per take keeps another tab from taking a running one for lost.

Considered: `MediaRecorder` (compressed, its start is not tied to the playback clock, and a
truncated file needs repair); one growing file (lost with the tab, or rewritten on every flush); a
second `AudioContext` for the microphone (two clocks that drift apart).

## Decision: beats

**Our own detector** (`packages/audio/src/beats.ts`), from published methods: the rise of log
band energies between short spectra as the onset strength (spectral flux; Dixon 2006, Bello et al.
2005); tempo from windowed autocorrelation with a preference for moderate tempi (Ellis 2007),
followed through time by a Viterbi path so it may drift or change (after Klapuri et al. 2006);
beats picked by dynamic programming over onset strength and even spacing (Ellis 2007), then moved to
the steepest rise of the level within 30 ms. No learned model and no dependency.
Sound 80 dB under full scale, or 60 dB under what is sounding, does not count as an onset, so hiss
and steady tones have no beats. A pulse with a clarity under 0.22 is reported as "no steady beat"
rather than guessed.

It runs in a worker that decodes the stream chunk by chunk (byte ranges, flat memory), as a job
with progress and cancel. The result is

    { beats: [{ t, strength }], tempo, clarity }     t: flicks on the media's source time

kept through `AnalysisCache` (decision 0049) under kind `beats`, model `renderly-beats` and a
revision that changes whenever the results would. **S8.5 reads the same result** with
`Beats.analyse(media, stream)` in `apps/editor/src/audio/beats.ts`.

Beats become clip markers by one command, `clipMarker.setBeats { clips: [{ clip, beats }] }`, in
one undo step for the whole selection. Markers live on source time, so they follow trims, splits
and speed, and snap. A beat marker's id is derived from its time, which tells it from the person's
own: running it again replaces beat markers only, and one that the person moved is theirs. Only the
beats in the stretch a clip plays are marked; after dragging a clip longer, marking again is
instant. Beat markers are drawn as short ticks at the clip's foot.

## Evidence

Headless Edge 158, RTX 5060.

- **Loopback** (`pnpm test:app --only "voice-over: a take"`): what the app sends to the speakers
  comes back as the microphone, delayed by the output delay the browser reports (48-50 ms) plus a
  microphone delay of 40 ms that its track reports. Beeps played at whole seconds are recorded at
  the same places, every beep of a take off by the same amount: 11.0 to 18.0 ms late
  in five runs, and 20.0 ms in one in Chrome. Handing sound through a `MediaStream` and back, which the test
  needs, costs 20.7 ms by itself when measured alone, so most or all of it is the test's. Without
  the correction the takes would be about 90 ms later; the last few milliseconds are not known, and **no real microphone and speaker was measured**.
- **Trouble** (`--only "voice-over trouble"`): refusal, no device, device in use; unplugged after
  2 s: 2.0 s kept; the tab killed 5.5 s into a take: 3.9 s back on the timeline after reopening.
- **Beats**, 23 generated signals of 30 s (fixed, drifting and changing tempi, swung, syncopated,
  gaps, loose playing, in three and in six eight, soft chords, noise): 22 have every beat marked and none
  extra, most within 1 ms; the worst are soft chords (15.1 ms) and a bass that only plays off the
  beat (26.5 ms), within a 30 fps frame. The miss: a broken beat at 172 a minute is found at half
  its tempo, 42 of its 84 beats. Silence, hiss, a steady tone, random hits and four recordings of
  speech give no beats. About 0.3-0.5 s for 30 s of sound. **No real music was measured**: there is
  none in the test media.
- **In the app** (`--only "beats:"`): 42 beats of a 128 a minute WAV at 44.1 kHz, 0 missed,
  0 extra, worst 0.75 ms; found in 1.1 s; a second time from the cache without a job.

## Consequences

- A fast or slow piece can be marked at half or double its felt tempo; there is no control for it
  yet. Marks at half tempo are still on beats.
- One microphone channel mix per take; no stereo recording, no monitoring of one's own voice, no
  punch-in over an existing take (a second take gets its own track).
- A take under 2 s is lost whole if the tab dies.
- Tests: `packages/audio/src/beats.test.ts`, `capture.test.ts`, `packages/storage/src/takes.test.ts`,
  `apps/editor/src/audio/recording.test.ts`, `packages/core/src/layout.test.ts`, and the three
  `test:app` scenarios above.

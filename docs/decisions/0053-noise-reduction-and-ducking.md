# 0053. Noise reduction and ducking

- Status: Accepted on the owner's behalf while the owner was away, 2026-12-13 (as relayed by the lead session)
- Date: 2026-12-13
- Slice: S8.3 (noise reduction and ducking), post-1.0 plan, phase 2, M8 Audio depth

## Context

Voices are recorded over fans, hum and hiss, and music has to make room for them. Both usually rest
on state built up while playing: a noise estimate that adapts, a side-chain compressor that follows.
Our rules forbid that: a moment rendered cold must equal the same moment reached by playing, and
preview must equal export sample for sample in any chunking. Nothing may leave the device, and no
GPL code or models may be used.

## Decision: noise reduction

**A fourth node type, `audioNoise`, in the audio effect chains** (decision 0047), on clips, tracks
and the master: `reduction` (0 to 30 dB, default 12), `sensitivity` (-12 to +12 dB, default 0) and
the noise `profile`. The two numbers can be keyed on clips.

**The noise is learned once and stored in the project.** `NoiseProfiler` listens to the whole sound
that reaches the node (the export path's mix with the chain before it, as a job with progress and
cancel) and keeps, for each of 77 frequency bands, the level the sound falls to in its quiet tenth
(quantile noise estimation: Stahl, Fischer and Bippus, ICASSP 2000). Playing then estimates nothing.
"Learn the noise again" replaces the profile, for when the clip or an effect before it changed.
A node without a profile changes nothing and says so. The button puts the node first in the chain:
effects before it change the noise, and a compressor does not change it evenly.

**The processing** is a short-time transform (1,024 samples, a quarter apart, root-Hann windows).
A frequency's gain is a Wiener gain where there is sound and the chosen floor where there is only
noise, mixed by how likely sound is there (after Cohen and Berdugo, Signal Processing 81, 2001).
Both come from averages over a fixed number of neighbouring frames and frequencies, never a running
average, so an output sample depends on at most 2,048 samples on either side. That is the node's
declared lookahead (43 ms, taken by reading ahead, so there is no latency) and well inside the 1 s
of history both hosts already play in. Both channels share one gain, so the stereo image stays.

### Why not a learned model

Permissive models exist, but they would be a download with consent, run once in an AudioWorklet and
again in a worker, and keep recurrent state: cold would not equal played without rendering the sound
ahead of time. They win on noise that changes (traffic, a café). This node is for steady noise. A
model can come later as a rendered, cached file.

### Measured

Three recordings (English, Arabic and Hindi) with white noise, pink noise and hum added 5, 15 and
25 dB under the speech, at the defaults:

| | |
|---|---|
| Noise in the pauses | 9.1 to 12.0 dB lower |
| Error against the clean recording (SI-SDR) | 2 to 9 dB better |
| Level of the speech | -0.01 to -0.86 dB |
| Intelligibility index (STOI) | up in every case (for example 0.890 to 0.918) |
| The recordings as they are, no noise added | STOI 0.998 to 0.999 |
| Cost | 13 to 21 ms per second of sound, one stereo node |

In the browser check a pause's peak is 10.3 dB lower and preview against export differs by 0 over
192,000 samples.

## Decision: speech detection

Our own detector, not the speech recogniser: ducking must not need a 762 MB download. It works on
the whole file, 100 frames a second: the level over a floor (each band's quiet tenth in the 4 s on
either side; after Martin, 2001, and Ramirez et al., 2004), a higher threshold to start a span and
a lower one to end it, and a check that the span repeats at a voice's pitch, which hiss, hum and
knocks do not. It runs in the beat detector's worker as a job per file, and its result is kept in
the analysis cache (kind `speech-activity`) on the file's own time.

Words the project already has from speech recognition are not used: they exist only for some files,
and their times (90% within 20 ms, some worse) are no better.

| Start and end against known speech | Start | End |
|---|---|---|
| Generated, clean (20 phrases, three pitches) | median 9 ms, worst 14 | median 7, worst 9 |
| Generated, pink noise 5 dB under | worst 70 | worst 15 |
| Two English recordings, as recorded (58 phrases) | median 0, worst 10 | median 10, worst 30 |
| The same, white noise 20 dB under | worst 30 | 90% within 10, worst 220 |
| The same, pink noise 5 dB under | worst 210 (6% of speech missed) | worst 280 |

No phrase was lost or made up down to noise 10 dB under. "Known" for the recordings is their level,
which is right only because they are clean. The Arabic and Hindi recordings have loud rooms, so
their numbers against level mean little; looked at one by one, the differences were breaths and
room noise.

**It does not tell speech from singing or a solo instrument.** It is for a track that holds a voice.

## Decision: ducking

**Ducking writes ordinary volume keyframes** (`audio.duck`, one undo step), not a live side chain:
people can see, move and delete them, and playback and export need nothing new. The music is down
when the speech starts (the fade comes before it) and comes back once it ends; a pause shorter than
the hold, or too short for both fades, stays down. Settings: amount (1 to 40 dB, default 12), fade
down (0.3 s), fade up (0.6 s), hold (1 s), kept in this browser.

**The volume from before is kept with the clip** (`unducked` on the `audio` component, with its own
keys), which trims, splits and speed changes carry along like any keyed property. The new keys are
the sum, in dB, of that volume and the ducking, exact through eased spans. So:

- Volume keyframes made **before** ducking are kept, and their shape survives under it.
- Ducking again starts from that earlier volume and replaces the first result.
- Volume keyframes changed **after** ducking are replaced by ducking again, and the inspector says
  so before. Keeping them would need guessing which part of a changed key was the person's.
- "Remove ducking" (`audio.unduck`) brings the earlier volume back exactly.

**Whose speech**: all other tracks (default), one track, or chosen clips ("Use as the voice").
Muted tracks and silent clips are not listened to; solo is ignored, as it is for listening. The
voice's spans go through the same time mapping as its sound: trims, speed and speed curves, reversed
clips and compound clips. The result is a snapshot: after moving the voice, duck again.

Refused with a reason: clips on locked tracks, clips whose sound is off, and a volume that loops
past its keys or follows an expression.

## Project format

Schema version 32 (`upgrade31to32` changes nothing stored): the `audioNoise` component and chain
node, and the optional `unducked` field of `audio`. The lead may renumber it at integration.

## Not done

- Noise that changes, clicks, reverb and echo.
- Noise reduction does not learn again by itself after a trim or an edit before it.
- Ducking a compound clip's inside from outside, or keeping ducking in step with later edits.
- Telling speech from singing.

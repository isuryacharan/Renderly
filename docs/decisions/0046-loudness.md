# 0046. Loudness: measurement, normalisation as stored gain, and the live readout

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-10
- Slice: S8.1 (post-1.0 plan, phase 2, M8 Audio depth)

## Context

Platforms play programmes at a loudness target and turn down anything louder: streaming services
at about -14 LUFS, podcasts at -16, broadcast (EBU R128) at -23. Before S8.1 the editor showed
only peak meters, which say little about loudness. S8.1 measures loudness as ITU-R BS.1770-4 and
EBU R128 define it, and normalises clips and the mix to a target.

Questions the slice had to settle:

1. Where measurement runs, and over what sound.
2. What normalisation stores, so that preview equals export.
3. What the gain is when the target and the true-peak ceiling disagree.
4. What the live readout measures, and how it stays cheap in the audio thread.

## Options

**Where measurement runs.**

- *Over the decoded sources, per clip.* Misses everything the mix does (volume, pan, fades, speed,
  the master), so a measured clip could still play at another loudness.
- *Over the export path's mix, in the export worker.* The same samples export writes, rendered as
  fast as the machine allows, as a job with progress and cancel. Clips are measured by a mix with
  only that clip in it.
- *In the AudioWorklet while playing.* Real time only; useful as a readout, not for a button.

**What normalisation stores.**

- *A flag ("normalised to -14"), the gain worked out when the mix is planned.* The mix would have
  to be measured on every plan, and preview and export would each measure.
- *The gain, worked out once from a measurement, stored with what it came from.* Playback and
  export just apply a number; the stored measurement says why the number is what it is.

**Target against ceiling.**

- *A limiter* that holds peaks under the ceiling while reaching the target. That is a processor
  with state, which S8.2 (audio effects) brings with its own rules.
- *A pure gain*: the smaller of the gain that reaches the target and the gain that keeps the true
  peak under the ceiling. Never distorts; when the ceiling wins, the result lands under the target
  and the dialog says so.

## Decision

- **Measurement** (`packages/audio/src/loudness.ts`, no DOM): K-weighting as two biquads made from
  the analogue prototypes by the bilinear transform (at 48 kHz exactly BS.1770's published
  coefficients); mean squares per 100 ms sub-block, summed per channel sample by sample in order,
  so any chunking gives the same numbers; momentary (400 ms), short-term (3 s), integrated with
  the -70 LUFS absolute and -10 LU relative gates, loudness range (EBU Tech 3342: short-term
  values every 100 ms, -70 absolute and -20 LU relative gates, 95th less 10th percentile by
  nearest rank), and true peak by 4× oversampling (a 48-tap polyphase windowed sinc, Kaiser β 7,
  each phase normalised to unit gain at DC) together with the sample peak.
- **Measuring jobs** run in the export worker over the export path's mix (`startMix`, `mixChunk`
  in 1,024-sample chunks), through the shared job protocol (progress in seconds, cancel). A clip is
  measured by core `clipSubject`: a mix of that clip alone, heard whatever its track's mute or
  solo, with its own volume, pan, fades, keys and earlier normalisation taken out, over its time
  on the timeline. The mix is measured by `masterSubject`: the whole sequence over its marked
  range (`markedRange`), with clip normalisation in and the master's own left out.
- **Stored data**, project schema version 25 (`upgrade24to25` changes nothing stored): a clip may
  hold a `loudness` component and a sequence a `loudness` field, both `{ gain, target, ceiling,
  measured, truePeak, range }` (dB, LUFS, dBTP, LU). The gain is
  `min(target − measured, ceiling − truePeak)`, clamped to ±60 dB and rounded to 0.001 dB.
- **Commands**: `loudness.normalizeClips` (measurements of several clips, one undo step; locked
  tracks and clips without sound refused), `loudness.normalizeMaster`, `loudness.clear` (clips,
  the master or both). `component.set`, `component.setMany`, `component.reset`, the keyframe
  commands and `clip.pasteAttributes` refuse the loudness component: it is measured, never typed
  or keyed, and a gain measured for one clip means nothing on another. Splits and trims keep it
  (the gain stays right for both halves of the same sound).
- **The mix**: a clip's gain is a trim on the voice under its volume (`MixVoice.trim`); the
  master's is a gain on the summed mix before the master meters (`MixPlan.master`). Both are
  part of the plan both hosts share, so the AudioWorklet and export apply them bit for bit alike;
  the graph hash includes the master gain.
- **Live readout**: the AudioWorklet measures what it plays (from the start of each playback) and
  publishes momentary, short-term, integrated, range and true peak in five more meter slots
  (`LOUDNESS_AT`; `METER_SLOTS` grew by 5, track meters capped at 64). The meter there keeps
  integrated and range in histograms 0.01 LU wide (`LoudnessHistogram`), so its cost does not
  grow with the length played; measuring jobs keep every value and are exact. The viewer's
  transport shows "I, S, LRA, TP" beside the master meter.
- **Interface**: a Loudness dialog (`loudness.open`, the transport's loudness button; no default
  key): target presets Streaming -14, Podcast -16 and Broadcast -23 LUFS, each with a -1 dBTP
  ceiling, or custom values (kept in this browser, `renderly:loudness:v1`); the mix's last
  measurement and its stored normalisation; the selected clips' normalisation. Actions
  `loudness.measureMix`, `loudness.normalizeMix`, `loudness.normalizeClips`, `loudness.clearClips`,
  `loudness.clearMix`, all in the palette. New icon `loudness` (Tabler volume-2).

## Consequences

- A normalised clip stays normalised through edits that do not change its sound; edits that do
  (volume, a new source range) leave the old gain, and normalising again measures afresh.
- Normalising the mix after changing it needs a new measurement; the dialog's reading is shown
  only while the mix it measured is unchanged.
- The live integrated reading covers only what was played since playback started, so it equals
  the exported loudness only when the whole programme is played.
- A limiter, and loudness-aware ducking, belong to S8.2 and later; the stored measurement lets a
  later version re-derive the gain without measuring again.

## Measured (Edge 158, RTX 5060)

- Unit tests (`packages/audio/src/loudness.test.ts`, 30): Tech 3341 cases 1-5 within 0.1 LU
  (case 1 also momentary and short-term), case 9's short-term, Tech 3342 cases 1-4 within 0.1 LU,
  true peak cases 15-19 (12 kHz at 0°, 45°, 60°, 67.5°, 88.2°) and 1, 8 and 18 kHz within
  +0.2/-0.4 dB; white noise at the level the filter's power response predicts; 44.1 kHz; the same
  numbers in any chunking; the histograms within 0.01 LU of the exact values.
- Against `ffmpeg -af ebur128=peak=true` (ffmpeg 7.1.1, `scripts/loudness-ffmpeg.test.mjs`, runs
  when ffmpeg is found): five generated signals and five recordings (speech in three languages, a
  two-hour music file's first 5 minutes, a 12-lane benchmark mix) agree within 0.05 LU on
  integrated and 0.1 LU on range (ffmpeg prints one decimal), true peak within 0.1 dB. Two known
  differences on full-band white noise that swells from -40 dBFS: range 22.50 against 22.9 LU
  (ffmpeg also counts short-term windows before the first 3 s fill; counting them too gives 22.89),
  true peak -6.21 against -4.5 dBTP (energy up to 24 kHz, where the two interpolators differ).
- Browser (`pnpm test:app --only loudness`): a 440 Hz clip measured -14.68 LUFS, normalised
  +0.68 dB, exported as WAV and measured back at -14.00 LUFS; the live readout said -14.02 while
  it played; with a second clip the mix measured -14.93, normalised +0.93 dB, exported at
  -14.00 LUFS (true peak -4.18 dBTP); each one undo step, and undo exports -14.93 again.
- Live meter cost (Node, one core): 15 µs per 128-sample quantum (0.6% of the quantum's time at
  48 kHz), integrated and range together 0.02 ms after 10 minutes.

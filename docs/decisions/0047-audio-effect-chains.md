# 0047. Audio effect chains: equaliser, compressor and limiter

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-11
- Slice: S8.2 (post-1.0 plan, phase 2, M8 Audio depth)

## Context

Until S8.2 the mix (`packages/audio/src/mix.ts`, decisions in MEMORY.md for S2.4, S2.5, S8.1) was
memoryless: every output sample depended only on the input sample at the same time, the volume
and pan keys at that time, and the fades. That is why preview (the AudioWorklet, 128-sample
quanta) and export (the export worker, 1,024-sample chunks) give the same samples bit for bit,
from any start. S8.2 adds the three processors a podcaster expects, an equaliser, a compressor
and a limiter, on clips and on tracks. All three have state (filter memories, an envelope, a
lookahead delay), and the limiter needs to see the future. AGENTS.md rule 4 says an effect with
history must declare it and re-simulate it in fixed steps; rule 5 says preview equals export.

Questions the slice had to settle:

1. What a project stores: which components, where chains live, their order, what can be keyed.
2. Which filter and dynamics designs, from public sources.
3. How state stays deterministic and independent of chunk sizes, and what happens at a seek.
4. Where in the mix the chains sit.
5. How the limiter's lookahead is compensated so preview, export and the clock still agree.

## Options

**Stored data.**

- *One `audioChain` component holding a list of nodes.* One place, but keyframes would need paths
  into a list (`nodes.2.threshold`), and the generic component commands could not edit a node.
- *One repeatable component type per processor* (`audioEq`, `audioCompressor`, `audioLimiter`),
  each with an `id`, like pack `effect` components. Strict typed fields, keyframes by plain field
  name through the existing keyframe commands (named by the id, as effects are), order given by
  their order among the clip's components.

**Seeks.**

- *Start every node empty at the playhead.* Preview after a seek would differ from export of the
  same range for as long as the state takes to settle, and export from P would differ from
  playing from P.
- *Process every voice from its start, the whole track from 0.* Exact everywhere, but a seek into
  a one-hour track would re-run an hour of DSP.
- *A fixed pre-roll.* Both hosts start every node empty a declared time before where they were
  asked to start, process up to it and discard that sound. Same start, same samples; different
  starts differ only by what the state still remembers after the pre-roll.

**Lookahead.**

- *Delay the output by the lookahead and shift the clock and export by it.* Touches the clock,
  the render worker's sync and every exporter; the delay would change whenever a limiter is added.
- *Constant latency on every path (pad stages without a limiter with a delay).* Simple per stage,
  but every voice pays a delay line, and the clock still has to move.
- *Read ahead instead of delaying.* The mixer keeps each lane's samples a little past the chunk it
  outputs; nodes that feed a limiter run that far ahead of the output, and the limiter hands back
  samples on time. Output stays on the timeline's sample grid: nothing outside the mixer changes.

## Decision

### Stored data (project schema version 26)

- Three component types, each **repeatable** on a clip (`REPEATABLE_COMPONENTS`), each with
  `id` (16-character id, unique among the clip's repeatable components) and `enabled`:
  - `audioEq`: `lowCut` (on/off) and `lowCutFrequency` (20-1,000 Hz, default 80); `lowShelfGain`
    (-24 to +24 dB) and `lowShelfFrequency` (20-1,000 Hz, default 100); two peaking bands
    `peak1Gain`, `peak1Frequency` (20-20,000 Hz, default 400), `peak1Q` (0.1-10, default 1) and
    `peak2…` (default 3,000 Hz); `highShelfGain` and `highShelfFrequency` (1,000-20,000 Hz,
    default 8,000); `highCut` and `highCutFrequency` (1,000-20,000 Hz, default 16,000). Every
    gain defaults to 0 and both cuts to off, so a new EQ changes nothing.
  - `audioCompressor`: `threshold` (-60 to 0 dBFS, default -18), `ratio` (1-20, default 4),
    `knee` (0-24 dB, default 6), `attack` (0.1-200 ms, default 10), `release` (5-1,000 ms,
    default 150), `makeup` (-12 to +24 dB, default 0).
  - `audioLimiter`: `ceiling` (-20 to 0 dBTP, default -1), `release` (1-1,000 ms, default 50).
    The lookahead is fixed (below), not stored.
- A clip's chain is its audio effect components in the order they appear in `components`; the
  commands keep that order and move one with `audioEffect.move`.
- Every number of a clip's audio effect can be keyframed, in clip time, through the existing
  keyframe commands naming the component by its id (the `effect` id parameter now names any
  repeatable component). On/off switches and the cut switches are not keyed.
- Tracks (audio and video) gain `audioEffects`, and sequences gain `masterEffects`: lists of the
  same three shapes (a union by `type`), in order. They are **not keyed** in this slice: track
  and master automation needs lanes on the timeline, which do not exist yet.
- `upgrade25to26` changes nothing stored: both lists are optional and absent means empty.

### Designs (all at the mix rate, 48 kHz)

- **Equaliser**: second-order sections from R. Bristow-Johnson's *Cookbook formulae for audio EQ
  biquad filter coefficients* (W3C Audio EQ Cookbook note): low shelf and high shelf with shelf
  slope S = 1, peaking EQ with the band's Q, low cut and high cut as Butterworth high-pass and
  low-pass (Q = 1/√2, 12 dB per octave). Run in transposed direct form II in double precision, in
  the fixed order low cut, low shelf, peak 1, peak 2, high shelf, high cut; a band at 0 dB, or a
  cut that is off, is skipped (a keyed gain band stays in, so its state never jumps). Coefficients
  are worked out per 128-sample block from the values at that block's start (below); a change to
  which bands run resets their state.
- **Compressor**: feed-forward, stereo-linked (the larger of the two sides), log-domain, as in
  D. Giannoulis, M. Massberg, J. D. Reiss, *Digital Dynamic Range Compressor Design — A Tutorial
  and Analysis*, JAES 60(6), 2012: level in dB, the soft-knee static curve (their eq. 4), the
  gain reduction smoothed by their "smooth branching" peak detector in the log domain, with
  α = exp(−1 / (τ · fs)) for attack and release, then makeup.
- **Limiter**: true-peak aware lookahead limiter with a fixed lookahead of `L` = 64 samples
  (1.33 ms). Each input sample's needed gain is `min(1, ceiling / peak)`, where `peak` is the
  largest of the sample and the interpolated points on either side of it (all four phases of the
  same 4× polyphase interpolator the loudness meter uses, BS.1770-4 Annex 2, decision 0046; the
  interpolator's delay of 7 samples is taken from the lookahead). The gain is the minimum of the
  needed gains over a window covering the averaging window and 6 samples either side (so a gain
  also covers the interpolated points next to its sample), released exponentially (attack is
  instant), then averaged over the rest of the lookahead (a box filter), and applied to the input
  delayed by `L`. The average of values each no larger than the gain a sample needs is no larger
  than it either, so every output sample is under the ceiling. Over hot test signals the
  interpolated peaks came within 0.0002 dB over, so the limiter aims 0.01 dB under its ceiling
  (`LIMITER_MARGIN_DB`); the tests hold sample and true peak at or under it. The window's
  minimum is a monotone deque that drops the gain leaving the window before taking the new one
  (taking it first overflowed the deque during long decays and let a burst through at 1.08
  against a 0.89 ceiling; a test keeps that signal). The interpolator is skipped while every
  sample of its history is under the ceiling divided by the largest sum of a phase's absolute
  taps: no interpolated point can then reach the ceiling, so the output is the same sample for
  sample.

### Determinism, history and seeks (rule 4)

- Every node processes a contiguous run of samples on the timeline's own sample grid, in order,
  sample by sample, so how the run is cut into chunks never matters. Keyed values are evaluated at
  the start of each 128-sample block of the stage's input position on the timeline (not of the
  chunk), and coefficients are constant within a block, as volume and pan keys already are.
- When a mixer starts, every stage is first fed what lies within its lead before the first
  sample, from silence (`warmUp`), so the stages after a limiter start on time rather than `L`
  samples late; both hosts make the same mixer from the same start.
- **Declared history: a pre-roll of 1 s.** When a plan holds any audio effect, both hosts start
  every node empty at `S = max(0, P − 1 s)`, where `P` is where playback or the export starts,
  ask the decoder for the lanes from `S`, process up to `P` and discard it. When a plan holds
  none, `S = P`, as before. So playing from P and exporting from P give the same samples bit for
  bit; playing from 0 and from P agree once P is past the pre-roll, up to what the state still
  remembers after 1 s:
  - every EQ band at 20 Hz or above with Q up to 2 has decayed below -270 dB; the worst allowed
    band (20 Hz, Q 10) below -54 dB;
  - a compressor's envelope differs only until the next time the signal rises above both
    envelopes (attack wins); otherwise the difference shrinks by e^(−1 s / release) over the
    pre-roll, to 37% of what it was for the longest release (1 s) and to 0.1% for the default
    (150 ms);
  - a limiter forgets everything older than its window and its release (1 s at most).
- The worklet runs the pre-roll while it primes (at most 2,048 samples a quantum, before it may
  start), so a start is not delayed beyond the decode of the extra second; export runs it before
  its first chunk.

### Where the chains sit

voice: channel mapping → **clip chain** → loudness trim (S8.1) → volume (keys) → fades → pan →
enclosing compounds' volume, balance and fades (S7.2, decision 0041, innermost first) → track
sum → **track chain** → track meter → master sum → master loudness gain (S8.1) → **master
chain** → master meters, loudness readout, output.

- The clip chain runs only over the clip's time on the timeline: its input is silent before the
  clip starts and after it ends, and what it puts out past the clip's end (a filter's ringing,
  the limiter's last samples) is cut there, as clip effects end with their clip.
- Measuring a clip's loudness (`clipSubject`, S8.1) keeps its chain on: normalisation is a gain
  after the chain. Measuring the master (`masterSubject`) keeps clip and track chains and leaves
  the master's own gain and chain out, as it leaves out the master's gain today. A master chain
  with a compressor therefore moves the result off the target; with only a limiter that rarely
  acts, it stays close.
- Inside compounds (S7.2): a nested clip's chain runs on its own sound, as on the timeline, and
  its keys read clip time through the compound's speed (`(t − keyStart) × keyRate`, as volume and
  pan do). Its state is kept by the voice's path id (`C1/C2/clip`), so one nested sequence played
  by two compounds at once keeps two states. A nested sequence's own track and master chains do
  not run when it plays inside a compound (its voices join the compound's track); a compound
  clip holds no chain of its own (the commands refuse effects on clips without media). Both can
  come later if people ask.

### Lookahead without latency

- Each stage (clip, track, master) has a **lead**: how far ahead of the output its input must be.
  The master stage's lead is `L` per enabled-or-not limiter in the master chain; a track's is the
  master's plus `L` per limiter in the track's chain; a voice's is its track's plus `L` per
  limiter in its own chain. `D`, the plan's largest lead, is how far the mixer reads ahead.
- The mixer keeps, per lane, a window of `chunk + D` samples (the last `D` of the previous chunk
  plus the new chunk), so every stage reads its input at its own lead and every limiter hands back
  samples exactly on time. The output, the clock, the meters and export are unchanged; at the end
  of the sound, once every lane has finished, the lanes are padded with silence so nothing is
  lost.
- A limiter that is switched off still delays by `L` (it passes the sound through untouched), so
  the leads only change when a limiter is added or removed. That counts as a change of what is
  decoded (like a speed change): playback restarts at the playhead. Changing any value, or
  switching any node on or off, reaches a playing mix at once.

### Commands and interface

- `audioEffect.add` (a kind, at the end or at a position, on the selected clips with a new id
  each, or on a track, or on the master), `audioEffect.set` (fields of one node; for a clip's node
  at a time when keyed), `audioEffect.remove`, `audioEffect.move`: one undo step each. Splits,
  trims, paste and paste attributes carry clip chains like other components (paste attributes
  replaces the whole chain, as for pack effects).
- Inspector, Audio tab: "Clip effects", "Track effects" (of the selected clip's track) and
  "Master effects" sections; each node is a block with on/off, remove and reorder, and its
  numbers on property rows (clip nodes with keyframe buttons). Actions in the registry:
  `audioEffects.addEq`, `audioEffects.addCompressor`, `audioEffects.addLimiter` (to the selected
  clips, or, given a `track` or `master` argument by the inspector's sections, to that chain); no
  default keys. Frequencies are on linear sliders (typed values are exact); a logarithmic slider
  would suit them better and is left for later.

## Consequences

- Preview equals export for the same start, bit for bit, with chains anywhere; the null test
  checks it with chains on several clips and tracks.
- A seek costs one more second of decode and DSP before sound starts, only in projects that use
  audio effects.
- Track and master chains cannot be animated until there are automation lanes (a later slice);
  clip chains can.
- The limiter could normalise the master (0046's open point): normalise to the target ignoring the
  ceiling and let a master limiter hold the ceiling. Not done here; it changes what a measurement
  means (the limiter is non-linear), so it needs a second measurement after limiting. Left for the
  owner.
- Compound clips (S7.2) add nested voices as more lanes: chains are kept per voice (by clip id and
  start) and per track, never by lane number, so they need no change there.

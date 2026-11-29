# 0002. Speed: an exact time map and our own time-stretch

- Status: Accepted (by the owner, 2026-11-29)
- Date: 2026-11-29
- Slice: S2.5

## Context

Clips need constant speeds and speed curves, with sound that keeps its pitch (or plays like a
tape, if the user chooses). Preview, export and the audio must agree on which source moment plays
at each timeline moment, and splits and trims of a curved clip must not change its motion. Time
in the project is integer flicks.

The plan asked for "a permissively licensed WASM stretcher". The one considered, Signalsmith
Stretch (MIT, npm `signalsmith-stretch`), is published only as an AudioWorklet node that owns its
own clock and buffers. The mix runs in our own AudioWorklet and in the export worker, reading
rings that the decode worker fills, so the stretch has to run inside the decode worker as a plain
function of samples. Reaching the library's WASM module outside its node would have meant
patching or wrapping the published file.

## Options

Time map:

1. **Tabulated integral** (a table of 1 / speed summed over the source, inverted by search):
   simple, but approximate, and a split gives a different table.
2. **Log-linear segments with a closed form**: between curve points the speed changes at a
   constant rate in log space, so the time spent on a stretch of source and its inverse are
   exact formulas. Slicing a curve is the same function on the part.

Time-stretch:

1. **A WASM library behind its own AudioWorklet node**: high quality, but outside our mix graph
   (preview and export would not share it) and with its own clock.
2. **The library's WASM core called directly**: high quality, but depends on internals of the
   published bundle that are not an API.
3. **Our own phase vocoder in TypeScript**: identity phase locking (Laroche and Dolson, 1999),
   2048-sample frames, four times overlapped; runs anywhere, no dependency, the same code in
   preview and export. Transients are softened at slow speeds.

## Decision

- Speed curves are points (x a fraction of the clip's source, v the speed, 0.1× to 10×, points at
  least 10⁻⁶ apart), log-linear between points. `timemap.ts` in core maps clip time to source time
  and back exactly, scaled so the map ends on the clip's frame-aligned length. The clip's `speed`
  is its average; a `speed` component holds the curve and `keepPitch`. Schema version 5.
- Splits and trims cut the curve at the source position of the cut. Keys stay on the source
  moments they were set on when the speed changes. Changing the speed keeps the clip's source and
  changes its length; a magnetic track closes up, and on other tracks the clips after a clip that
  grew move later by as much.
- Sound at another speed is rendered in the decode worker through the same map: our own phase
  vocoder when it keeps its pitch, cubic interpolation (a tape) when it does not.

## Consequences

- Measured in `pnpm test:timeline` (Edge): a beeping clip at 0.25× (pitch kept) and at 4× (like a
  tape) puts every beep within 2.8 ms of where the time map says; the AudioWorklet's mix and
  export's are identical over 9 s; the picture was in sync with the sound on every one of ~1,500
  refreshes. `pnpm bench` (`speed`, RTX 5060, 165 Hz display), each clip after 2 s at 1×: 1080p60 at 0.25×,
  2× and 4× and 4K60 at 0.25× played 10 s with 0 refreshes out of sync and 0 audio drop-outs.
  The 120 Mbps 4K60 file is decode-bound above 1×: at 2× 0-2 of ~1,960 refreshes out of sync,
  at 4× (240 decoded frames a second) about 20 of 1,970, in short moments mid-clip; proxies (M6)
  are the fix. A decoder prepared while another clip plays is paced;
  it is unpaced as soon as its clip plays, or it could not keep up above about 2×.
- The phase vocoder has history (its phases). Sound from a start in the middle of a stretched
  clip can differ slightly from sound that played from the clip's start; preview and export agree
  when they start at the same place. Rule 4 asks effects with history to re-simulate from a fixed
  point; it is accepted for speed, since the difference only exists at the
  place playback starts. How audible it is has not been measured.
- A time-stretched transient is spread around its place: at 0.25× a 20 ms beep's energy centre
  is within 3 ms of where it belongs, but its leading edge starts about 30 ms early. If that is
  not good enough for music, a transient-aware stretcher can replace `TimeStretch` without
  changing anything else; the WASM option can be revisited then.
- Varispeed (pitch follows speed) does not filter before reading faster than 1×, so very fast
  playback can alias.

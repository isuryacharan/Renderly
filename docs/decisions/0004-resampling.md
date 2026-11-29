# 0004. Resampling: our own band-limited interpolator in the decode worker

- Status: Proposed
- Date: 2026-11-30
- Slice: the owner's change request 10 of 2026-11-30 ("no sound heard"); the resampler of M2

## Context

The output runs at 48 kHz. Until now a source at any other rate was refused without a word, so
the most common downloaded sound (MP3 and AAC at 44.1 kHz) was silent. The media layer accepts
8-192 kHz (S1.6). Playback (the AudioWorklet) and export (1,024-sample chunks) mix the same rings
filled by the same decode service and must stay identical sample for sample; speed (S2.5) reads
the source through a time map in that same service.

## Options

1. **The browser's own conversion** (`OfflineAudioContext` or an `AudioContext` at the source
   rate): not available in workers, its filter is unspecified and may change between versions,
   and it converts whole buffers, so chunked output would depend on where chunks start.
2. **A library**: the well-known high-quality converters are C libraries (some BSD, some GPL)
   that would need a WASM build and glue; none is needed for the quality we want.
3. **Our own windowed-sinc interpolator** (J. O. Smith, "Digital Audio Resampling"), Kaiser
   window sized by Kaiser's formulas: about 150 lines of TypeScript, pure, testable.

## Decision

Option 3, `packages/audio/src/resample.ts`, run in the decode worker as sources are read:

- Output sample m sits at source position m × source / 48000, worked out in integers, so each
  sample is a pure function of its index: any chunking and any start point give the same
  samples, and the kernel's symmetry adds no delay.
- Low-pass at the lower Nyquist rate: passband to 90% of it, stopband from it, 100 dB stopband
  (Kaiser β = 10.06). 132 taps from rates below 48 kHz, 238 at 88.2 kHz, 260 at 96 kHz, 516 at
  192 kHz. Each phase row is normalised to pass DC at exactly 1.
- One exact kernel row per phase when the two rates share a large divisor (44.1 kHz: 160 rows);
  otherwise (e.g. 44,056 Hz) 1,024 rows read with linear interpolation between them.
- It converts before speed: the speed renderers read a source already on the 48 kHz grid, so
  the two compose without either knowing of the other.
- Audio-only files start at their own time 0: samples stamped before it (MP3 and AAC encoder
  priming) are not part of the sound. Before, an MP3 played 25 ms late.

Measured (unit tests): a 1 kHz tone keeps its frequency within 0.01 Hz and its level within
0.1% from 8, 22.05, 32, 44.1, 44.056, 88.2, 96 and 192 kHz; everything other than the tone is
115-147 dB down; tones near the top of the band (19 kHz from 44.1 kHz) 105 dB; tones above
24 kHz from 96 and 192 kHz are removed to -115 dB or lower; an impulse lands within 0.01 sample
of its time.

## Consequences

- Every rate the media layer accepts plays and exports. A sound that still cannot play (a codec
  this browser cannot decode, a decode failure mid-file) is marked "No sound" on the clip and in
  the bin, with the reason as a tooltip.
- Cost: about 260 multiply-adds per output sample and channel at 96 kHz; small next to decoding.
- HE-AAC streams whose decoder output rate differs from the rate the container states are
  refused with a message rather than played at the wrong speed.

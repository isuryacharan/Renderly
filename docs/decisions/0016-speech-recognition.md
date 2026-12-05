# 0016. Speech recognition: Whisper through Transformers.js, on device, models downloaded on consent

- Status: Proposed
- Date: 2026-12-05
- Slice: S4.7 (auto-captions; the recogniser and its model manager, not the caption clips)

## Context

Auto-captions need words with their start and end times, in many languages (Arabic, Hindi and
English at least), on the device: media and transcripts never leave it (AGENTS.md, privacy
defaults), models are downloaded only with the person's consent and must be permissively licensed
(no GPL, AGPL, LGPL or non-commercial terms). A 10-minute talk should be captioned faster than
real time. Media is never read whole into memory (rule 3) and long work uses the job protocol
(rule 10).

## Options

- **Model.** Whisper (OpenAI, MIT weights and code; 99 languages; word times from its
  cross-attention through dynamic time warping) against smaller single-language models (good
  English, weak or missing Hindi and Arabic) and newer multilingual models whose licences are
  non-commercial or whose browser runtimes do not exist. Whisper is the only family that is
  multilingual, permissive and already exported for the browser with word timestamps.
- **Runtime.** Transformers.js 4 (Apache-2.0) on ONNX Runtime Web (MIT), WebGPU with a
  WebAssembly fallback, against a port of whisper.cpp to WebAssembly (MIT, CPU only in the
  browser, so a 10-minute talk would take longer than 10 minutes on the larger sizes) or our own
  ONNX graph code (months of work for the decoder loop, timestamps and DTW).
- **Where models come from.** The model's own publisher on Hugging Face at a pinned revision,
  against hosting copies ourselves (no hosting exists yet: open question 2).

## Decision

**Model and runtime.** Whisper's ONNX exports with alignment heads from the `onnx-community`
organisation on Hugging Face (`whisper-base_timestamped`, `whisper-small_timestamped`,
`whisper-large-v3-turbo_timestamped`), run by Transformers.js 4.3.2 on ONNX Runtime Web
1.31 in a worker (`packages/ai/src/ai-worker.ts`). WebGPU when the browser has an adapter, else
WebAssembly (the threaded SIMD build, with `asyncify`); `device` can force either. Weights: base
and small run a full-precision encoder and a 4-bit decoder, turbo a 4-bit encoder and decoder.

**Sizes offered.** Three, each with its download size in the consent dialog:

| Model | Download | Use |
|---|---|---|
| Whisper base | 209 MB | quick English; poor in Hindi and Arabic |
| Whisper small | 589 MB | better, still weak in Hindi |
| Whisper large v3 turbo | 762 MB | **default**: the only size whose Hindi and Arabic are usable |

**Licence check.** Whisper's code and weights: MIT (openai/whisper). The ONNX conversions carry
the same licence. Transformers.js: Apache-2.0; its dependencies @huggingface/tokenizers
(Apache-2.0), @huggingface/jinja (MIT), onnxruntime-web and onnxruntime-common (MIT), flatbuffers
(Apache-2.0), long (Apache-2.0), protobufjs (BSD-3-Clause), guid-typescript (ISC), platform (MIT).
Transformers.js also depends on `sharp` (its prebuilt libvips is LGPL-3.0) and `onnxruntime-node`
for Node only; both are removed in `pnpm-workspace.yaml` (`overrides: "-"`), so neither is
installed or shipped. The ONNX Runtime WebAssembly binary includes components listed in ONNX
Runtime's ThirdPartyNotices.txt (among them Eigen, MPL-2.0: file-level copyleft, source public;
for the owner to confirm). NOTICE lists what ships.

**Lazy loading.** Transformers.js and ONNX Runtime load only when something is transcribed (a
dynamic import in the worker). The WebAssembly runtime (`ort-wasm-simd-threaded.asyncify.wasm`,
about 27 MB) is served from the app's own assets, never a CDN, and is left out of the offline
precache (the service worker keeps it once fetched). Transformers.js otherwise fetches its
runtime and models from public CDNs; every such address is replaced: the worker's `fetch` serves
model files from OPFS and refuses anything else.

**Where models come from.** One setting, the base URL (default `https://huggingface.co/`, the
publisher, changeable in the speech models window and kept in this browser). Each file is
fetched at a pinned revision and its size and SHA-256 checked against `packages/ai/models.json`
as it streams in; a file that does not match is refused and nothing is kept. **For the owner:**
the default source is a third-party host (Hugging Face); moving it to the project's own CDN when
there is one (open question 2) means copying the files at the same paths and changing one
string.

**Model store.** OPFS `ai-models/<id>/<model hash>/` with a `complete.json` written last; a
folder without it is a half download and is removed on the next look. The model hash is
SHA-256 over every file's path, size and SHA-256. A model in use cannot be removed.

**Audio.** `openSpeech` (packages/ai/src/speech-audio.ts) decodes the chosen stream with
mediabunny from a `BlobSource` (byte ranges of the file, never the whole file), averages its
channels and resamples to 16 kHz with the app's own resampler (`@renderly/audio/resample`), only
as far as the current window needs; samples behind the window are dropped. Media time starts
where the app's waveform peaks start (the first video frame, or the sound's own start without
encoder priming), so words line up with the timeline.

**Chunking and stitching.** Windows of 30 s. Words that end in a window's last 5 s are dropped
and the next window starts at the end of the last word kept, so a word cut by the window edge is
heard whole in the next one; a window with no kept word moves on by 25 s. Windows quieter than
-60 dBFS are skipped. The language, when "auto", is detected once from the first window with
sound (Whisper's language token) and used for every window.

**Repetition loops.** Whisper can fall into a loop on hard audio. Decoding stops when the tokens
end in one n-gram repeated (8 times for 1-2 tokens, 4 for 3-4, 3 for longer), and that window is
decoded again with repeats discouraged (`no_repeat_ngram_size` 4, `repetition_penalty` 1.15);
runs of more than three identical words or phrases are collapsed (`src/repetition.ts`).

**Confidence.** The geometric mean of the probabilities of a word's tokens, read from the final
logits of each decoding step.

**Analysis cache.** In the project folder, `cache/analysis/speech/<size>-<modified>-<head>-<stream>/
<model id>@<model hash>/<language>-<range or all>.json`: keyed by the media item's fingerprint
(size, modified time, SHA-256 of the first 64 KiB), its audio stream, the model (id and hash) and
the language asked for. A range is answered from the whole-file transcript when there is one.
Written atomically (`createWritable`) only when a job finished; a cancelled or failed job writes
nothing. It is cache, not project data: no schema change.

**API.** `SpeechService.transcribe({ media, fingerprint, stream?, range?, language, model?,
project?, device? })` returns a job (core `jobs.ts`) whose value is `{ language, words: [{ text,
start, end, confidence }], model: { id, hash }, device, cached }`, times in flicks of media
time. `download`, `remove`, `models`, `refresh`, `subscribe`. See `packages/ai/README.md`.

## Consequences

Measured in headless Edge on this machine (RTX 5060, Windows 11), models served from
`test-media/models` by the dev server, the test recordings from `scripts/make-speech-media.mjs`:
English read by the system's speech voice (a 654.6 s talk and a 59.8 s extract of the same
text), and the first twelve FLEURS dev recordings in Hindi (142.8 s) and Egyptian Arabic
(141.6 s), CC-BY-4.0. Word error rate is over words lower-cased with punctuation removed (any
script); Hindi and Arabic references keep FLEURS's own spelling, so numerals and spelling
variants count as errors. Times include loading the model from OPFS.

| Model | Recording | Device | Time | × real time | Word error rate |
|---|---|---|---|---|---|
| base | English talk, 654.6 s | WebGPU | 113.9 s | 5.75× | 4.3% |
| base | English talk, 654.6 s | WebAssembly | 139.8 s | 4.68× | 4.3% |
| base | English, 59.8 s | WebGPU | 10.7 s | 5.6× | 4.6% |
| base | English, 59.8 s | WebAssembly | 14.6 s | 4.1× | 4.6% |
| base | Hindi, 142.8 s | WebGPU | 39.8 s | 3.6× | 99.0% (Urdu script) |
| base | Arabic, 141.6 s | WebGPU | 30.1 s | 4.7× | 50.0% |
| small | English, 59.8 s | WebGPU | 21.2 s | 2.8× | 2.3% |
| small | Hindi, 142.8 s | WebGPU | 155.2 s | 0.92× | 60.1% |
| small | Arabic, 141.6 s | WebGPU | 47.9 s | 3.0× | 26.1% |
| large v3 turbo | English talk, 654.6 s | WebGPU | 139.5 s | 4.69× | 2.8% |
| large v3 turbo | English, 59.8 s | WebGPU | 15.2 s | 3.9× | 2.9% |
| large v3 turbo | English, 59.8 s | WebAssembly | 120.8 s | 0.49× | 2.9% |
| large v3 turbo | Hindi, 142.8 s | WebGPU | 87.8 s | 1.6× | 34.1% |
| large v3 turbo | Arabic, 141.6 s | WebGPU | 36.9 s | 3.8× | 16.5% |

Downloading from the local source: base 1.6-1.8 s, turbo about 6 s (the network sets the real
time: 209 MB and 762 MB).

- **Faster than real time.** The 10-minute talk: 4.69× real time with turbo on WebGPU (2.8% WER), 5.75× with base on WebGPU and 4.68× with base on WebAssembly (both 4.3%). Turbo on WebAssembly is about half real time, so without WebGPU base or small is the practical choice: the transcription window lets the person choose, and an API caller can pass `model`.
- **Cache hit.** 1.0-1.9 ms for a transcript read back from the project folder.
- **Cancel.** A transcription cancelled half way writes nothing to the cache; the model is free
  again and the next transcription works (`pnpm test:ai`).
- **Where time goes.** The decoder dominates: about 24 ms per token on WebGPU for base and turbo
  alike, plus 0.6-0.7 s per window for the word-time alignment. Moving turbo's decoder to
  WebAssembly doubled its time.
- **Hindi.** Whisper base and small often write Hindi in Urdu script (the same spoken language);
  large v3 turbo writes Devanagari. Turbo is therefore the default, at a 762 MB download.

## Generating captions (S4.7, second wave)

Added 2026-12-05 while the owner was away; proposed with the rest of this record.

- **A core command, with recognition before it.** `captions.generate` (`packages/core/src/
  caption-generate.ts`) takes the words heard per source clip, in media time, with the new ids
  (caption clips, link groups, caption tracks) in its payload, and makes one caption clip per
  source clip (its `start`, `in`, `speed` and speed curve, linked to it, paginated) in one undo
  step. Recognition runs before it, so the command is deterministic and unit tested, and an
  agent or a later import can dispatch it with words from elsewhere. Chosen over an editor flow
  dispatching several `captions.add` in a transaction: one command is one replayable record of
  the whole generation.
- **What is heard** (`captionSources`, a pure query): video and audio clips that play sound,
  in scope (the selected clips, or a media item's clips from the bin; the in/out range; the
  whole sequence). Left out, with the reason shown: disabled clips, clips on muted or locked
  tracks, clips without sound (no audio in the media, or the clip's sound turned off as after a
  detach), freeze frames, offline media and clips that already have captions (a caption clip in
  their link group overlapping them). Solo is ignored: it is a listening choice, not content.
  Only the source a clip plays is transcribed: `in` to `in + span` (speed and curves included),
  cut to the marks when the range is the scope. A range is answered from the cache when that
  range, or the whole file, was heard before by the same model in the same language.
- **One job, nothing until the end.** Every clip in scope is transcribed in turn as one job
  (progress in seconds of sound over all clips, naming the clip: "Clip 1/2"; one cancel). Only
  when all finished is the command dispatched, so a cancel or a failure leaves the project
  bytes and the undo history unchanged; the cache keeps the clips that were heard completely.
- **Caption tracks: one per speaker track.** The clips of each source track go together onto
  the first unlocked caption track where none of them overlaps a clip already there (existing
  caption tracks first, in track order, then new ones); otherwise a new caption track is made
  on top. One speaker track gives one caption track; two tracks talking at once give two.
  Pagination uses the paging of a caption clip already on that track, else the default.
- **Words.** A recognised word with spaces is split (its time shared by length), words are
  sorted and never overlap, and words outside the clip's source window are dropped.
- **Entry points**: the action `ai.generateCaptions` (no default key) in the Captions tab, a bin
  item's menu (that item's clips in the sequence) and the palette. The timeline has no clip menu
  yet, so the palette is its way in. After it finishes, the Captions tab shows the new pages.

Measured (headless Edge, RTX 5060; `pnpm test:ai --only "generate captions"` and `pnpm bench
--only speech`):

- **A 10-minute talk end to end**: the 654.6 s talk as one clip, "Generate captions" with
  Whisper base on WebGPU, from the click to the caption clip in the project (a fresh worker
  loading the model, recognition, the command): 148.5 s, 4.41× real time, 1,809 words on 184
  pages. Again after undo, from the analysis cache: 116 ms, the same words.
- **Two clips** (a trimmed one, and one at 1.5×) in one undo step; every caption word compared
  with the same word in a transcript of the whole file at speed 1, at the timeline time each
  clip gives it: median error 0 ms, 90% within 20 ms (the check allows 0.1 s and 0.3 s: a
  range is heard in other 30-second windows than the whole file, which moves Whisper's word
  times by a few 20 ms frames). Cancels during the first clip, as the second starts and in the
  second's last window left the project bytes and the undo history unchanged.

## A model too big for the browser (2026-12-05)

The runtime makes a model's sessions in WebAssembly memory. A 32-bit browser gives one
WebAssembly memory 1,024 MB at most (measured in a 32-bit Chrome), whatever the machine has:
whisper-small fails there with "Can't create a session ... std::bad_alloc" or "... failed to
allocate a buffer of size N", and large-v3 turbo can take the whole browser down. Base loads.

- **Need**: twice a model's weights (`modelMemoryMb` in `packages/ai/src/memory.ts`): base
  about 412 MB, small about 1,119 MB, turbo about 1,449 MB. It matches what was measured.
- **Measured once**, the first time a speech window opens: a short-lived worker grows a
  WebAssembly memory 64 MB at a time up to a little more than the largest model needs and is
  terminated, so the address space comes back at once (a probe in the page held it until garbage
  collection and made even base fail).
- **The windows** (transcribe, generate captions) start on the default when it fits, else on the
  largest downloaded model that fits; a model that does not fit is not run, and the window says
  so in plain words with the models that fit ("Use Whisper base instead, or a 64-bit browser").
  The download consent says the same before a model this browser cannot hold is fetched (the
  download stays allowed). A failure that is the runtime running out of memory
  (`isOutOfMemory`) is shown in the same words, never the runtime's message.

Revisit: a smaller multilingual model if one appears with a permissive licence; hosting the
models on the project's CDN; voice activity detection to skip non-speech more finely than the
-60 dBFS window test; batching windows on WebGPU.

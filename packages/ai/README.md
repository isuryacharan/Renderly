# @renderly/ai

On-device speech recognition (S4.7): words with their start and end in media time, a confidence
and the language, from any media file the app can decode. Nothing is uploaded. Decisions and
measurements: `docs/decisions/0016-speech-recognition.md`.

It also finds people in pictures (S11.1, S11.2): `InputService` gives one mask per source frame to
the preview, export and effects, through the analysis cache. See
`docs/decisions/0059-person-masks-and-ai-inputs.md`.

## Use

```ts
import { SpeechService } from "@renderly/ai";

const speech = new SpeechService(); // models from https://huggingface.co/ at pinned revisions
await speech.refresh(); // which models this browser has

// Ask the person first (size, licence, source), then:
const download = speech.download("whisper-large-v3-turbo"); // a JobStart (core jobs.ts)
const { done, cancel } = download((p) => console.log(p.done, "of", p.total, "bytes"));

const job = speech.transcribe({
  media: file, // a File or Blob: read by byte range, never whole
  fingerprint: item.fingerprint, // { size, modified, head } of the media item
  language: "auto", // or a Whisper code: "en", "hi", "ar", …
  range: { start, end }, // optional, flicks of media time
  project: session.dir, // optional: where the analysis cache lives
});
const result = await job((p) => console.log(p.done, "of", p.total, "seconds")).done;
if (result.ok) result.value.words; // [{ text, start, end, confidence }], times in flicks
```

Every long operation is a job (`packages/core/src/jobs.ts`): progress, `cancel()`, and a `done`
that resolves to `{ ok: true, value }`, `{ ok: false, reason: "cancelled" }` or
`{ ok: false, reason: "failed", message }` and never rejects. The editor runs them through its
`Jobs` list.

| Member | What it does |
|---|---|
| `models()` | The catalogue with each model's state (`absent`, `downloading`, `installed`) and how many transcriptions use it. |
| `subscribe(listener)` | Called when a model's state changes. |
| `refresh()` | Reads which models are in browser storage (and tidies half-written ones). |
| `download(id)` | Downloads a model into OPFS, checking every file's size and SHA-256 against the catalogue. A failure or cancel keeps nothing. |
| `remove(id)` | Deletes a model; refused while it is downloading or in use. |
| `transcribe(options)` | A transcript: from the analysis cache when it has one (`cached: true`), otherwise recognised in a worker and kept only when it finished. |
| `source` | The base URL models are downloaded from (one setting). |
| `dispose()` | Stops the worker. |

Lower-level pieces are exported too: the catalogue (`SPEECH_MODELS`, `modelHash`, `fileUrl`), the
analysis cache (`transcriptPath`, `readTranscript`, `writeTranscript`) and `Sha256`.

## Files

| File | Contents |
|---|---|
| `models.json` | The catalogue: each model's repository, pinned revision, licence and files with size and SHA-256 (written by `node scripts/fetch-ai-models.mjs --pin`). |
| `src/catalogue.ts` | Catalogue types, the model hash, download URLs. |
| `src/model-store.ts` | The OPFS model store (`ai-models/<id>/<hash>/`), streamed download and integrity check. |
| `src/speech-audio.ts` | Streaming 16 kHz mono audio from a file (mediabunny, the app's resampler). |
| `src/stitch.ts` | 30-second windows with a 5-second overlap, stitched at word level. |
| `src/repetition.ts` | Catching and collapsing the recogniser's repetition loops. |
| `src/recognise.ts` | Whisper through Transformers.js and ONNX Runtime Web (WebGPU, else WebAssembly). |
| `src/memory.ts`, `src/memory-probe-worker.ts` | Whether a model fits in this browser's WebAssembly memory (a 32-bit browser gives about 1 GB: only base fits), measured once in a throwaway worker; telling an out-of-memory failure apart. |
| `src/ai-worker.ts`, `src/protocol.ts` | The worker that downloads and recognises, and its messages. |
| `src/analysis-cache.ts` | Transcripts in the project's analysis cache (`@renderly/storage`, decision 0049). |
| `src/speech.ts` | `SpeechService`, the public API. |
| `src/inputs.ts` | `InputService`: shares person masks among their readers, most urgent first, one model run per source frame. |
| `src/vision-worker.ts`, `src/vision-protocol.ts` | The worker that reads the source's frames and runs the model, and its messages. |
| `src/person-model.ts`, `src/person-smoothing.ts`, `src/person-reader.ts` | The model's session, the fixed smoothing window, and reading one chunk of masks from a file. |

## Development

- `node scripts/fetch-ai-models.mjs` puts the catalogue's models in `test-media/models/` (served by
  the dev server, so the tests and the benchmark need no network after it).
- `node scripts/make-speech-media.mjs` writes the test recordings and their text to
  `test-media/speech/` (English made with the system's speech voice, Hindi and Arabic from FLEURS,
  CC-BY-4.0).
- `apps/editor/ai-lab.html` (dev only) exposes `window.aiLab` to drive the service.
- `pnpm test:ai` runs the browser scenarios; `pnpm bench --only speech` the speed and accuracy runs.

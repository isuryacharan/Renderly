// @renderly/ai: on-device models. The runtime and the models load only when used; nothing here
// sends media or transcripts anywhere.

export {
  DEFAULT_MODEL_SOURCE,
  DEFAULT_SPEECH_MODEL,
  fileUrl,
  modelHash,
  modelSize,
  SPEECH_MODELS,
  speechModel,
  WHISPER_LANGUAGES,
  type ModelFile,
  type SpeechModel,
} from "./catalogue";
export {
  bestSpeech,
  keptSpeech,
  readTranscript,
  transcriptKey,
  writeTranscript,
  type HeardSpeech,
  type MediaFingerprint,
  type TranscriptKey,
} from "./analysis-cache";
export {
  SpeechService,
  type ModelInfo,
  type ModelState,
  type SpeechServiceOptions,
  type TranscribeOptions,
  type TranscribeResult,
} from "./speech";
export { isOutOfMemory, modelFits, modelMemoryMb, probeWasmMemoryMb } from "./memory";
export type { Device } from "./protocol";
export type { Transcript, TranscriptWord } from "./transcript";
export { Sha256 } from "./sha256";

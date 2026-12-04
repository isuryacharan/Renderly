// What speech recognition gives back: words with times in the media's own time, in flicks.

export interface TranscriptWord {
  /** The word as recognised, with its punctuation, without surrounding spaces. */
  text: string;
  /** Media time in flicks (time 0 is the media's first video frame, or its sound's start). */
  start: number;
  end: number;
  /** How sure the model was, 0 to 1: the geometric mean of its tokens' probabilities. */
  confidence: number;
}

export interface Transcript {
  /** The language heard (detected) or asked for, as Whisper's code ("en", "hi", "ar"…). */
  language: string;
  words: TranscriptWord[];
  /** The model that heard it. */
  model: { id: string; hash: string };
  /** Which runtime ran it, for the record. */
  device: "webgpu" | "wasm";
}

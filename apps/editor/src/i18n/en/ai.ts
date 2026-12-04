// English messages: ai (on-device speech recognition: models, consent, transcription, S4.7). Keys
// start with "ai.".

export const ai = {
  "ai.models.title": "Speech models",
  "ai.models.intro":
    "Speech models turn speech into words with their timings, for captions. They run on this device: your media and transcripts never leave it.",
  "ai.models.facts": "{languages} languages · {size} · {licence} licence",
  "ai.models.licence": "Licence",
  "ai.models.source": "Download models from",
  "ai.models.sourceNote":
    "Models are downloaded from here at a pinned version, and each file is checked against its published hash before it is used.",
  "ai.models.sourceReset": "Use the default",
  "ai.state.absent": "Not downloaded",
  "ai.state.downloading": "Downloading {percent}%",
  "ai.state.installed": "Downloaded",
  "ai.state.inUse": "In use",
  "ai.close": "Close",

  "ai.consent.title": "Download {name}?",
  "ai.consent.body":
    "This model is {size}. It is downloaded once from {host} and kept in this browser for every project.",
  "ai.consent.licence": "It is published under the {licence} licence.",
  "ai.consent.licenceLink": "Read the licence",
  "ai.consent.privacy":
    "Speech recognition runs entirely on this device. Nothing you transcribe is uploaded.",
  "ai.consent.notNow": "Not now",

  "ai.download.job": "Downloading {name}",
  "ai.download.done": "{name} is ready.",
  "ai.download.failed": "{name} could not be downloaded: {reason}",
  "ai.removed": "{name} was removed from this browser.",

  "ai.transcribe.title": "Transcribe speech",
  "ai.transcribe.media": "Media",
  "ai.transcribe.language": "Language",
  "ai.transcribe.auto": "Detect the language",
  "ai.transcribe.model": "Model",
  "ai.transcribe.noModel":
    "No speech model is downloaded yet. Download one from the speech models list first.",
  "ai.transcribe.run": "Transcribe",
  "ai.transcribe.cancel": "Cancel",
  "ai.transcribe.job": "Transcribing {name}",
  "ai.transcribe.progress": "{done} of {total} · {percent}%",
  "ai.transcribe.loading": "Loading the model…",
  "ai.transcribe.result": {
    one: "{count} word, in {language}",
    other: "{count} words, in {language}",
  },
  "ai.transcribe.fromCache": "From the analysis cache",
  "ai.transcribe.words": "Words heard",
  "ai.transcribe.confidence": "{percent}%",
  "ai.transcribe.unsure": "{word} (unsure)",
  "ai.transcribe.failed": "Transcription failed: {reason}",
  "ai.transcribe.cancelled": "Transcription cancelled. Nothing was kept.",
  "ai.transcribe.noFile": "This media item is offline, so its sound cannot be read.",
} as const;

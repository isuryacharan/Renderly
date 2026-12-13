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

  "ai.person.facts": "Finds people, for cut-outs and effects · {size} · {licence} licence",
  "ai.person.privacy":
    "People are found entirely on this device. No picture of your footage is uploaded, and who a person is is never worked out.",
  "ai.person.needed":
    "Finding people needs a model that is not downloaded yet. Until then clips are drawn unchanged.",
  "ai.person.downloading": "The model that finds people is downloading. Clips are drawn unchanged.",
  "ai.person.late":
    "Cut-outs are catching up and may trail the picture. Export waits for each frame.",
  "ai.person.unavailable":
    "People cannot be found in some footage, so it is drawn unchanged: {reason}",
  "ai.person.job": "Finding people in {name}",
  "ai.person.noClip": "Select a clip with a cut-out, or with an effect that finds people.",
  "ai.person.offline": "The footage of these clips is offline.",
  "ai.person.export":
    "Some clips cut people out, but the model that finds them is not downloaded: they are exported unchanged.",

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

  "ai.memory.tooBig":
    "{name} is too big for this browser: it needs about {need} MB of memory to load, and this browser gives it only {available} MB.",
  "ai.memory.ranOut": "This browser ran out of memory while loading {name}.",
  "ai.memory.tryOther": "Use {models} instead, or a 64-bit browser.",
  "ai.memory.tryBrowser": "A 64-bit browser can run it.",

  "ai.generate.title": "Generate captions",
  "ai.generate.scope": "Caption",
  "ai.generate.scope.selection": {
    one: "The selected clip",
    other: "The {count} selected clips",
  },
  "ai.generate.scope.media": "The clips of {name}",
  "ai.generate.scope.range": "From the in mark to the out mark",
  "ai.generate.scope.sequence": "The whole sequence",
  "ai.generate.summary": {
    one: "{count} clip to caption, {duration} of sound.",
    other: "{count} clips to caption, {duration} of sound.",
  },
  "ai.generate.nothing": "Nothing in this scope has sound to caption.",
  "ai.generate.skipped": "Left out: {list}.",
  "ai.generate.skip.disabled": { one: "{count} disabled clip", other: "{count} disabled clips" },
  "ai.generate.skip.muted": {
    one: "{count} clip on a muted track",
    other: "{count} clips on muted tracks",
  },
  "ai.generate.skip.locked": {
    one: "{count} clip on a locked track",
    other: "{count} clips on locked tracks",
  },
  "ai.generate.skip.silent": {
    one: "{count} clip without sound",
    other: "{count} clips without sound",
  },
  "ai.generate.skip.offline": { one: "{count} offline clip", other: "{count} offline clips" },
  "ai.generate.skip.captioned": {
    one: "{count} clip that already has captions",
    other: "{count} clips that already have captions",
  },
  "ai.generate.skip.freeze": { one: "{count} freeze frame", other: "{count} freeze frames" },
  "ai.generate.skip.reversed": {
    one: "{count} clip played backwards",
    other: "{count} clips played backwards",
  },
  "ai.generate.skip.remapped": {
    one: "{count} clip with a time remap",
    other: "{count} clips with a time remap",
  },
  "ai.generate.noModel": "No speech model is downloaded yet.",
  "ai.generate.downloadDefault": "Download {name}",
  "ai.generate.run": "Generate",
  "ai.generate.job": "Generating captions",
  "ai.generate.progress": "Clip {clip} · {done} of {total} · {percent}%",
  "ai.generate.cancelled": "Cancelled. No captions were added.",
  "ai.generate.failed": "Captions could not be generated: {reason}",
  "ai.generate.noSpeech": "No speech was heard, so no captions were added.",
  "ai.generate.done": {
    one: "Captions added for {count} clip.",
    other: "Captions added for {count} clips.",
  },
  "ai.generate.doneCached": {
    one: "Captions added for {count} clip, from the analysis cache.",
    other: "Captions added for {count} clips, from the analysis cache.",
  },
} as const;

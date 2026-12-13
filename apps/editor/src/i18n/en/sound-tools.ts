// English messages: noise reduction and ducking (S8.3). Keys start with "noise." and "ducking.".

export const noise = {
  "noise.name": "Noise reduction",
  "noise.nameShort": "Noise",
  "noise.reduction": "Reduction",
  "noise.sensitivity": "Sensitivity",
  "noise.learned": "It takes out the steady noise it learned from this sound.",
  "noise.notLearned": "It has not learned the noise yet, so it changes nothing.",
  "noise.learnAgain": "Learn the noise again",
  "noise.learn": "Learn the noise",
  "noise.job": "Learning the noise",
  "noise.done": "Noise reduction added.",
  "noise.done.again": "The noise was learned again.",
  "noise.done.some": {
    one: "Noise reduction added. {count} clip had too little sound to learn the noise from.",
    other: "Noise reduction added. {count} clips had too little sound to learn the noise from.",
  },
  "noise.error.silent": "There is no sound here to learn the noise from.",
  "noise.error.short":
    "There is too little sound to learn the noise from. It needs at least half a second.",
  "noise.error.failed": "The noise could not be learned: {reason}",
} as const;

export const ducking = {
  "ducking.title": "Ducking",
  "ducking.voice": "Voice",
  "ducking.voice.others": "All other tracks",
  "ducking.voice.clips": { one: "{count} chosen clip", other: "{count} chosen clips" },
  "ducking.amount": "Amount",
  "ducking.fadeDown": "Fade down",
  "ducking.fadeUp": "Fade up",
  "ducking.hold": "Hold",
  "ducking.run": "Duck under speech",
  "ducking.again": "Duck again",
  "ducking.remove": "Remove ducking",
  "ducking.useClips": "Use as the voice",
  "ducking.note": "Turns the selected clips down with volume keyframes while the voice speaks.",
  "ducking.ducked":
    "Ducked. Ducking again starts from the volume before it and replaces volume keyframes changed since.",
  "ducking.job": "Speech in {name}",
  "ducking.done": { one: "{count} clip ducked.", other: "{count} clips ducked." },
  "ducking.voiceSet": {
    one: "{count} clip is the voice now. Select the music and duck it.",
    other: "{count} clips are the voice now. Select the music and duck it.",
  },
  "ducking.error.noClips": "Select a clip with sound to duck.",
  "ducking.error.noVoice": "Nothing of the chosen voice sounds while the selected clips play.",
  "ducking.error.noSpeech": "No speech was found in the voice.",
  "ducking.error.offline": "The voice's file cannot be read right now.",
  "ducking.error.failed": "The speech could not be found: {reason}",
} as const;

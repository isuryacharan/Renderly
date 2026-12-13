// English messages: keyframes from a sound (S8.5). Keys start with "soundKeys.".

export const soundKeys = {
  "soundKeys.title": "Keyframes from a sound",
  "soundKeys.title.of": "Keyframes for {property} from a sound",
  "soundKeys.several": {
    one: "Applies to {count} selected clip.",
    other: "Applies to {count} selected clips.",
  },
  "soundKeys.sound": "Sound",
  "soundKeys.sound.option": "{name} at {start}",
  "soundKeys.property": "Property",
  "soundKeys.follow": "Follow",
  "soundKeys.follow.level": "How loud it is",
  "soundKeys.follow.beats": "Its beats",
  "soundKeys.level.low": "At its quietest",
  "soundKeys.level.high": "At its loudest",
  "soundKeys.beats.low": "Between beats",
  "soundKeys.beats.high": "On a beat",
  "soundKeys.smoothing": "Smoothing",
  "soundKeys.attack": "Rise",
  "soundKeys.decay": "Fall",
  "soundKeys.help":
    "Makes ordinary keyframes while the sound plays, in place of any there. The sound counts as it is in the file, whatever its volume, fades or mute. If you move or change it later, make them again.",
  "soundKeys.cancel": "Cancel",
  "soundKeys.apply": "Make keyframes",
  "soundKeys.working": "Listening…",
  "soundKeys.job": "Sound level of {name}",
  "soundKeys.step": "Keyframes from a sound",
  "soundKeys.done": {
    one: "{count} keyframe made from {name}",
    other: "{count} keyframes made from {name}",
  },
  "soundKeys.none.sounds": "Put a clip with sound on this timeline first.",
  "soundKeys.none.properties": "The selected clips have no number in common that can be keyed.",
  "soundKeys.error.gone": "The clips changed meanwhile: try again.",
  "soundKeys.error.silent":
    "There is nothing to follow there: the sound is silent or cannot be read.",
  "soundKeys.error.noBeats": "No beats were found where the clips are.",
  "soundKeys.error.offline": "The file of this sound cannot be read.",
  "soundKeys.error.driven":
    "This follows an expression, which keyframes would not change. Remove the expression first.",
  "soundKeys.error.overlap": "This sound does not play while the clips do.",
} as const;

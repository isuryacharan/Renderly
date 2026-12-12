// English messages: beat detection (S8.4). Keys start with "beats.".

export const beats = {
  "beats.job": "Beats of {name}",
  "beats.done": { one: "{count} beat marked.", other: "{count} beats marked." },
  "beats.done.tempo": {
    one: "{count} beat marked, at about {tempo} beats a minute.",
    other: "{count} beats marked, at about {tempo} beats a minute.",
  },
  "beats.none": "No steady beat was found in this sound.",
  "beats.error.noClips": "Select a clip with sound to mark its beats.",
  "beats.error.offline": "The sound's file cannot be read right now.",
  "beats.error.failed": "The beats could not be found: {reason}",
} as const;

// English messages: the transcript (editing by the words spoken, S11.5). Keys start with
// "transcript.".

export const transcript = {
  "transcript.tab": "Transcript",
  "transcript.words": "Words spoken",
  "transcript.empty": "Put a clip with speech on the timeline to read and edit it here.",
  "transcript.looking": "Looking for transcripts…",
  "transcript.hint":
    "Click a word to go to it; drag or Shift+click to select more. Deleting words cuts the picture and sound under them.",
  "transcript.missing": "{name} has no transcript yet.",
  "transcript.partial": "Only parts of {name} have been transcribed.",
  "transcript.transcribe": "Transcribe",
  "transcript.noWords": "No speech was heard in {name}.",
  "transcript.skip.remapped": {
    one: "{count} clip with a time remap is left out.",
    other: "{count} clips with a time remap are left out.",
  },
  "transcript.skip.reversed": {
    one: "{count} reversed clip is left out.",
    other: "{count} reversed clips are left out.",
  },
  "transcript.skip.compound": {
    one: "{count} compound clip is left out: open it to edit its words.",
    other: "{count} compound clips are left out: open one to edit its words.",
  },
  "transcript.removedWord": "{word}, removed",
  "transcript.removedRun": {
    one: "{count} removed word",
    other: "{count} removed words",
  },
  "transcript.paragraph": "{track} at {time}",
  "transcript.count": { one: "{count} word", other: "{count} words" },
  "transcript.selected": { one: "{count} word selected", other: "{count} words selected" },
  "transcript.also": {
    one: "{count} word spoken at the same time on another track went too.",
    other: "{count} words spoken at the same time on other tracks went too.",
  },
  "transcript.nothing": "These words are too short to cut on a frame.",
  "transcript.cleanUp": "Clean up",
  "transcript.review.title": "Filler words and silences",
  "transcript.review.fillers": "Filler words",
  "transcript.review.silences": "Silences",
  "transcript.review.none": "Nothing found.",
  "transcript.review.longer": "Silences longer than",
  "transcript.review.leave": "Pause to leave",
  "transcript.review.hint":
    "Only ticked ones are removed. Check the filler words: some of these may be meant.",
  "transcript.review.seconds": "{seconds} s",
  "transcript.review.tickFiller": "Remove {word} at {time}",
  "transcript.review.tickSilence": "Shorten the silence of {seconds} s at {time}",
  "transcript.review.goTo": "Go to {time}",
  "transcript.review.group": "{name} ({ticked} of {all})",
  "transcript.review.remove": { one: "Remove {count}", other: "Remove {count}" },
  "transcript.review.done": { one: "Removed {count}.", other: "Removed {count}." },
} as const;

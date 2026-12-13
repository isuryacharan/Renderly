// English messages: suggestions (S16.2). Keys start with "suggestion.".

export const suggestion = {
  "suggestion.working": "A script is preparing a suggestion",
  "suggestion.workingBody": "Your project does not change. You decide when it is ready.",
  "suggestion.proposed": "A script suggests",
  "suggestion.added": { one: "{count} clip added", other: "{count} clips added" },
  "suggestion.removed": { one: "{count} clip removed", other: "{count} clips removed" },
  "suggestion.changed": { one: "{count} clip changed", other: "{count} clips changed" },
  "suggestion.tracks": { one: "{count} track changed", other: "{count} tracks changed" },
  "suggestion.settings": "sequence settings changed",
  "suggestion.length": "{before} s becomes {after} s",
  "suggestion.viewing": "The suggestion, not your project",
} as const;

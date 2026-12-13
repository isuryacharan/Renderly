// English messages: the automation interface (S16.1). Keys start with "automation.".

export const automation = {
  "automation.title": "Let a script work on this project",
  "automation.what":
    "A script or agent on this computer can then read this project, look at its frames and suggest changes, which you accept or discard. You can also let it edit directly: each edit is one step you can undo. It stays on until you stop it or leave the project.",
  "automation.who":
    "It works through a folder you choose: Renderly makes “{name}” in it. Any program that can write to that folder can send requests, so pick one that is not shared or synced. Nothing is sent over the network.",
  "automation.access": "It may",
  "automation.access.suggest": "Look at the project and suggest changes",
  "automation.access.edit": "Look at and edit the project",
  "automation.access.read": "Only look at the project",
  "automation.cancel": "Cancel",
  "automation.start": "Choose a folder…",
  "automation.on": "Automation is on",
  "automation.onEdit": "Scripts can edit this project through the folder “{folder}”.",
  "automation.onSuggest":
    "Scripts can look at this project and suggest changes through the folder “{folder}”.",
  "automation.onRead": "Scripts can look at this project through the folder “{folder}”.",
  "automation.edits": { one: "{count} edit so far.", other: "{count} edits so far." },
  "automation.stopped": "Automation stopped",
  "automation.stoppedWhy": "The folder cannot be used: {reason}",
  "automation.dismiss": "Dismiss",
} as const;

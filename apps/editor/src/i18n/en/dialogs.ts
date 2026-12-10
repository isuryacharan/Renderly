// English messages: dialogs. Keys start with "dialogs.".

export const dialogs = {
  "dialogs.cancel": "Cancel",

  // Marker colours. "accent" is the app's amber.
  "dialogs.color.accent": "Amber",
  "dialogs.color.red": "Red",
  "dialogs.color.orange": "Orange",
  "dialogs.color.yellow": "Yellow",
  "dialogs.color.green": "Green",
  "dialogs.color.teal": "Teal",
  "dialogs.color.blue": "Blue",
  "dialogs.color.purple": "Purple",
  "dialogs.color.pink": "Pink",

  // Paste attributes: choose which settings of the copied clip to paste.
  "dialogs.paste.title": "Paste attributes",
  "dialogs.paste.confirm": "Paste",
  "dialogs.paste.hint":
    "Settings of the copied clip to paste onto the selected clips. Keyframes come too.",
  "dialogs.paste.legend": "Paste",

  "dialogs.marker.title": "Marker",
  "dialogs.marker.remove": "Remove",
  "dialogs.marker.save": "Save",
  "dialogs.marker.name": "Name",
  "dialogs.marker.note": "Note",
  "dialogs.marker.colour": "Colour: {colour}",

  // The undo history. "Opened" is the first step: the project as it was opened.
  "dialogs.history.opened": "Opened",
  "dialogs.history.label": "Undo history",
  "dialogs.history.title": "History",

  // Mouse wheel modifiers, in the keyboard shortcuts editor (spec §9.10). {mod} is Ctrl (Cmd on a
  // Mac), {alt} is Alt (Option on a Mac).
  "dialogs.wheel.title": "Mouse wheel on the timeline",
  "dialogs.wheel.zoom": "Zoom with",
  "dialogs.wheel.tracks": "Scroll the tracks with",
  "dialogs.wheel.hint":
    "The wheel alone scrolls time. A trackpad pinch always zooms, and a two-finger swipe scrolls both ways.",
  "dialogs.wheel.either": "{mod} or {alt}",
  "dialogs.wheel.key.mod": "Ctrl",
  "dialogs.wheel.key.modMac": "Cmd",
  "dialogs.wheel.key.alt": "Alt",
  "dialogs.wheel.key.altMac": "Option",
  "dialogs.wheel.key.shift": "Shift",
} as const;

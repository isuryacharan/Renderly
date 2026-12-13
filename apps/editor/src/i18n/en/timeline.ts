// English messages: timeline. Keys start with "timeline.".

export const timeline = {
  "timeline.title": "Timeline",
  "timeline.tool": "Tool",
  "timeline.label.menu": "Colour label for the selected clips",
  "timeline.label.tooltip": "Colour label",
  "timeline.tracks": "Tracks",

  // A track's short name when it has none of its own: a letter for its kind and its number among
  // tracks of that kind (V1, V2, A1, …).
  "timeline.trackName.video": "V{n}",
  "timeline.trackName.audio": "A{n}",
  "timeline.trackName.text": "T{n}",
  "timeline.trackName.effect": "E{n}",

  // Track header controls. {name} is the track's name.
  "timeline.track.filmed": "Seen through a camera on a track above",
  "timeline.track.resize": "Resize {name}",
  "timeline.track.level": "{name} level",
  "timeline.track.moreFor": "More actions for {name}",
  "timeline.track.more": "More actions",
  "timeline.track.lock": "Lock {name}",
  "timeline.track.unlock": "Unlock {name}",
  "timeline.track.hide": "Hide {name}",
  "timeline.track.show": "Show {name}",
  "timeline.track.mute": "Mute {name}",
  "timeline.track.unmute": "Unmute {name}",
  "timeline.track.magnetOff": "Stop {name} closing up (clips may have gaps)",
  "timeline.track.magnetOn": "Make {name} magnetic (clips close up, edits ripple)",
  "timeline.track.solo": "Solo {name}",
  "timeline.track.unsolo": "Stop soloing {name}",

  // After the name of a clip that plays backwards (S9.5).
  "timeline.reversed": "Reversed",
  "timeline.remapped": "Remapped",

  "timeline.empty.readOnly": "The timeline is empty.",
  "timeline.empty": "Drag media here from the library.",
} as const;

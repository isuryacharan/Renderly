// English messages: bin. Keys start with "bin.".

export const bin = {
  // Why a file is offline (shown as the tooltip of its Offline badge).
  "bin.offline.missing": "The file has moved or was deleted.",
  "bin.offline.permission": "Renderly needs your permission again to read it.",
  "bin.offline.changed": "The file at its place is a different file.",
  "bin.offline.unlinked": "This browser has no link to the file.",

  // The file type filter in the system's file picker.
  "bin.picker.types": "Video and audio",

  // {codec} is a codec's name, such as "H.264".
  "bin.cannotDecodeVideo": "This browser cannot decode {codec} video.",
  "bin.cannotDecodeAudio": "This browser cannot decode {codec} audio.",

  // Why a clip's sound cannot play (the "No sound" mark on the clip and its tooltip in the bin).
  "bin.sound.badge": "No sound",
  "bin.sound.codec": "This browser cannot decode {codec} audio, so the clip is silent.",
  "bin.sound.rate": "The sound is at {rate} Hz, which cannot be played, so the clip is silent.",
  "bin.sound.format": "The sound in this file cannot be read, so the clip is silent.",
  "bin.sound.failed": "The sound stopped decoding ({message}); the clip is silent from there.",

  "bin.toast.imported": { one: "Imported {count} file", other: "Imported {count} files" },
  "bin.toast.importFailed": "{name}: {reason}",
  "bin.toast.undo": "Undo",
  "bin.toast.relinked": "Relinked {done} of {total} files",
  "bin.toast.noneInFolder": "None of the offline files are in that folder",
  "bin.toast.notSameFile": "{picked} is not the same file as {name}",
  "bin.toast.removed": "Removed {name}",

  "bin.copyIntoProject": "Copy into project",
  "bin.showAs": "Show media as",
  "bin.progress.copying": "Copying {name}: {percent}%",
  "bin.progress.importing": "Importing {done} of {total}…",

  "bin.badge.offline": "Offline",
  "bin.offlineCount": { one: "{count} file is offline.", other: "{count} files are offline." },
  "bin.reconnect": "Reconnect",
  "bin.findInFolder": "Find in a folder…",
  "bin.relinkElsewhere": "To relink them, open this project in Chrome or Edge on a desktop.",

  "bin.empty.readOnly": "No media yet.",
  "bin.empty": "No media yet. Import files, or drop them here.",
  "bin.list": "Media",
  // The accessible name of a media item the person can add to the timeline.
  "bin.item.label": "{name}. Enter adds it to the timeline at the playhead",
  "bin.item.usedBy": { one: "Used by {count} clip", other: "Used by {count} clips" },
  "bin.badge.inTimeline": "In timeline",
  "bin.badge.cannotPlay": "Cannot play",
  "bin.item.moreFor": "More actions for {name}",
  "bin.item.more": "More actions",

  "bin.remove.title": "Remove from the project?",
  "bin.remove.cancel": "Cancel",
  "bin.remove.confirm": "Remove",
  "bin.remove.text": {
    one: "{name} is used by {count} clip on the timeline. They will be removed too. The file itself stays where it is.",
    other:
      "{name} is used by {count} clips on the timeline. They will be removed too. The file itself stays where it is.",
  },
} as const;

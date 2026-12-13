// English messages: home. Keys start with "home.".

export const home = {
  "home.store": "Pack store",
  "home.projects": "Projects",
  "home.quota": "Using {used} of {total} in browser storage.",

  // Where projects are kept: a switch between the browser's own storage and a folder on disk.
  "home.place.label": "Where projects are kept",
  "home.place.browser": "Browser storage",
  "home.place.disk": "Disk folder",
  "home.folder.change": "Change folder…",
  "home.folder.choose": "Choose folder…",
  "home.continue": "Continue {name}",
  "home.newProject": "New project",

  "home.note.noFolder":
    "Choose a folder on your disk to keep projects in. Renderly reads and writes only that folder.",
  "home.note.unsupported":
    "This browser cannot open folders on disk. Use browser storage, or Chrome or Edge.",
  "home.note.permission": "Renderly needs your permission again to open {folder}.",
  "home.reconnect": "Reconnect",
  "home.empty": "No projects here yet. Create one to start.",

  // Finding a project by its name (R.1).
  "home.search": "Find a project",
  "home.search.placeholder": "Find a project by name",
  "home.search.none": "No project is called anything like “{query}”.",
  "home.search.count": {
    one: "{count} project found",
    other: "{count} projects found",
  },

  // Restoring a project from one of its backups (R.1).
  "home.card.backups": "Restore from a backup…",
  "home.backups.title": "Restore {name} from a backup",
  "home.backups.text":
    "Backups are saved every five minutes while a project is edited. Restoring one makes it the current version; the current version is kept as a backup first, so you can go back to it.",
  "home.backups.list": "Backups",
  "home.backups.loading": "Reading the backups…",
  "home.backups.empty": "This project has no backups yet.",
  "home.backups.revision": "Revision {revision}",
  "home.backups.restore": "Restore",
  "home.backups.restoreLabel": "Restore the backup from {time}",
  "home.toast.backupRestored":
    "Restored {name} from the backup of {time}. The version before is kept as a backup.",
  "home.toast.backupOpenElsewhere":
    "This project is open in another tab. Close it there, then restore the backup.",

  // A project as one file, to take to another computer (S15.2).
  "home.card.archive": "Save as one file…",
  "home.archive.openButton": "Open a project file…",
  "home.archive.saveTitle": "Save {name} as one file",
  "home.archive.saveText":
    "The file holds the project with its media, fonts, packs, LUTs and pictures, so it opens the same on another computer. Backups are not in it.",
  "home.archive.looking": "Looking for the project’s files…",
  "home.archive.size": "About {size}",
  "home.archive.fileType": "Renderly project file",
  "home.archive.missing": "These cannot be read now and will not be in the file:",
  "home.archive.reconnect": "Give permission to read the media",
  "home.archive.save": "Save…",
  "home.archive.saving": "Saving the project file",
  "home.archive.starting": "Getting ready…",
  "home.archive.progress": "{done} of {total}",
  "home.archive.saved": "Saved {name} ({size})",
  "home.archive.saveFailed": "The file was not saved. {reason}.",
  "home.archive.invalid": "This project cannot be read. Open it to see why",
  "home.archive.openTitle": "Opening {name}",
  "home.archive.opening": "Opening the project file",
  "home.archive.opened": "{name} is here",
  "home.archive.openedText":
    "The project is now with your other projects. You can delete the file, or keep it as a copy.",
  "home.archive.openProject": "Open the project",
  "home.archive.close": "Close",
  "home.archive.missingInside":
    "These were not in the file. Media can be found again from the library:",
  "home.archive.openFailed": "The file was not opened, and nothing was added. {reason}.",
  "home.archive.kind.media": "Media",
  "home.archive.kind.font": "Font",
  "home.archive.kind.lut": "LUT",
  "home.archive.kind.picture": "Picture",
  "home.archive.kind.pack": "Pack",

  // A project card and its menu.
  "home.card.edited": "Edited {date}",
  "home.card.moreFor": "More actions for {name}",
  "home.card.more": "More actions",
  "home.card.open": "Open",
  "home.card.rename": "Rename…",
  "home.card.duplicate": "Duplicate",
  "home.card.delete": "Delete",
  // The name a duplicated project gets.
  "home.copyName": "{name} copy",
  "home.toast.duplicated": "Project duplicated",
  "home.toast.recycled": "Moved {name} to the recycle bin",
  "home.toast.undo": "Undo",
  "home.toast.renamed": "Project renamed",
  "home.toast.openElsewhere": "This project is open in another tab. Rename it there.",
  "home.toast.restored": "Restored {name}",
  "home.toast.deleted": "Project deleted",

  "home.recycleBin.button": "Recycle bin ({count})",
  "home.recycleBin.title": "Recycle bin",
  "home.recycleBin.empty": "The recycle bin is empty.",
  "home.recycleBin.list": "Deleted projects",
  "home.recycleBin.restore": "Restore",
  "home.recycleBin.purge": "Delete for good…",
  "home.done": "Done",
  "home.cancel": "Cancel",

  "home.purge.title": "Delete for good?",
  "home.purge.confirm": "Delete",
  // Stands in for {name} in home.purge.text when no project is chosen.
  "home.purge.theProject": "The project",
  "home.purge.text": "{name} and every file in its folder will be deleted. This cannot be undone.",

  // The name dialog, for a new project and for renaming one.
  "home.create.title": "New project",
  "home.create.confirm": "Create",
  "home.create.initial": "Untitled project",
  "home.rename.title": "Rename project",
  "home.rename.confirm": "Rename",
  "home.name": "Name",

  "home.scale": "Interface size",
  "home.theme": "Theme",
  "home.theme.dark": "Dark theme",
  "home.theme.light": "Light theme",
  "home.theme.system": "Match the system",
} as const;

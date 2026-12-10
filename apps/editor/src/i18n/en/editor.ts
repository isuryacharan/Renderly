// English messages: the editor's frame (toolbar, banners, save status), its panels' chrome and
// the viewer. Keys start with "editor.".

export const editor = {
  "editor.home": "Home",
  "editor.opening": "Opening the project…",
  "editor.folderUnavailable": "The project's folder is not available.",
  "editor.cannotOpen": "Cannot open the project.",
  "editor.needsPermission": "Renderly needs your permission again to open this folder.",
  "editor.reconnect": "Reconnect",
  "editor.recovered": "Recovered edits that were not saved when the page closed",
  "editor.documentTitle": "{name} · Renderly",
  "editor.appTitle": "Renderly",

  // Banners.
  "editor.readOnly": "Read-only",
  "editor.openElsewhere": "This project is open in another tab.",
  "editor.takeOver": "Take over editing",
  "editor.changedOutside": "Changed outside",
  "editor.changedOutsideBody":
    "Another program changed this project's file. Choose which version to keep.",
  "editor.keepMine": "Keep mine",
  "editor.loadDisk": "Load the version on disk",
  "editor.diskInvalid": "The version on disk is not a valid project. Keep yours.",

  // Save status.
  "editor.save.saved": "Saved",
  "editor.save.unsaved": "Unsaved",
  "editor.save.saving": "Saving…",
  "editor.save.retrying": "Not saved. Retrying",
  "editor.save.retryingIn": "Not saved. Retrying in {seconds} s",

  // Panels.
  "editor.panel.library": "Library",
  "editor.panel.inspector": "Inspector",
  "editor.panel.viewer": "Viewer",
  "editor.resize.library": "Resize the library",
  "editor.resize.inspector": "Resize the inspector",
  "editor.resize.timeline": "Resize the timeline",

  // The viewer.
  "editor.viewer.fit": "Fit",
  "editor.viewer.notReady": "The preview is not ready yet.",
  "editor.viewer.selectOneToPick": "Select one clip to pick its key colour.",
  "editor.viewer.pickKeyColour": "Pick key colour",
  "editor.viewer.keyColourFailed": "The key colour could not be set.",
  "editor.viewer.source": "Source: {name}",
  "editor.viewer.recording": "Recording keyframes",
  "editor.viewer.zoomIs": "Zoom: {zoom}",
  "editor.viewer.zoom": "Zoom",
  "editor.viewer.picture": "Picture",
  "editor.viewer.cannotStart": "The preview cannot start: {message}",
  "editor.viewer.transport": "Transport",
  "editor.viewer.playhead": "Playhead",
  "editor.viewer.masterLevel": "Master level, left and right",
  "editor.viewer.duration": "Duration",
  "editor.viewer.fullscreenUnavailable": "This browser does not allow this page to go full screen.",
  "editor.viewer.fullscreenRefused": "The browser refused to show the viewer full screen.",
} as const;

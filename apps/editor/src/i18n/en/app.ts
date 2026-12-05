// English messages: the app as a whole (S2.11): the unsupported-browser page, the error screen,
// the performance HUD, preview quality and the first-run tour. Keys start with "app.".

export const app = {
  // The page shown when the browser lacks something Renderly needs.
  "app.unsupported.title": "Renderly cannot run in this browser",
  "app.unsupported.missing": "It is missing:",
  "app.unsupported.advice":
    "Open Renderly in a current version of Chrome or Edge on a desktop computer.",

  // The error screen: something in the interface failed and the page cannot go on.
  "app.error.title": "Something went wrong",
  "app.error.body":
    "Part of Renderly stopped working. Your project is saved as you work. To be safe, save a copy of it as it is now, then reload.",
  "app.error.detail": "What failed: {message}",
  "app.error.saveCopy": "Save a copy and reload",
  "app.error.saving": "Saving a copy…",
  "app.error.reload": "Reload without a copy",
  "app.error.saved": "Saved a copy as {name}. Reloading…",
  "app.error.copyFailed": "The copy could not be saved: {message}",
  "app.error.noProject": "No project was open, so there is nothing to copy.",
  "app.error.copyName": "{name} (recovered)",

  // The performance HUD over the viewer.
  "app.hud.title": "Performance",
  "app.hud.waiting": "Waiting for the engine…",
  "app.hud.label.fps": "Frame rate",
  "app.hud.label.dropped": "Dropped",
  "app.hud.label.late": "Late",
  "app.hud.label.decode": "Decode",
  "app.hud.label.render": "Render",
  "app.hud.label.gpu": "GPU memory",
  "app.hud.label.heap": "JS heap",
  "app.hud.label.size": "Preview",
  "app.hud.label.text": "Text",
  "app.hud.fps": "{fps} fps",
  "app.hud.dropped": { one: "{count} dropped frame", other: "{count} dropped frames" },
  "app.hud.decode": "{ms} ms, {rate} a second",
  "app.hud.render": "{mean} ms (max {max})",
  "app.hud.gpu": "{used} of {ceiling} MB",
  "app.hud.mb": "{mb} MB",
  "app.hud.textNone": "None drawn",
  "app.hud.textLayers": { one: "{count} layer", other: "{count} layers" },
  "app.hud.textGlyphs": { one: "{count} glyph", other: "{count} glyphs" },
  "app.hud.textTime": "{ms} ms a frame",
  "app.hud.size": "{width} × {height}, {scale}",
  "app.hud.sizeAuto": "{width} × {height}, {scale} (auto)",

  // Preview quality.
  "app.quality.menu": "Preview quality",
  "app.quality.button": "Quality: {quality}",
  "app.quality.auto": "Auto",
  "app.quality.autoAt": "Auto ({scale})",
  "app.quality.full": "Full",
  "app.quality.half": "1/2",
  "app.quality.quarter": "1/4",

  // The first-run tour.
  "app.tour.title": "Welcome to Renderly",
  "app.tour.step": "Step {step} of {total}",
  "app.tour.import.title": "Import your media",
  "app.tour.import.body":
    "Press Import in the library, or drop files on it. Files stay where they are on your computer; nothing is uploaded.",
  "app.tour.drag.title": "Drag clips to the timeline",
  "app.tour.drag.body":
    "Drag an item from the library onto a track. Move, trim and split clips there; every change can be undone.",
  "app.tour.adjust.title": "Adjust a clip",
  "app.tour.adjust.body":
    "Select a clip to see its properties in the inspector: position and scale, colour, sound and speed.",
  "app.tour.export.title": "Export",
  "app.tour.export.body":
    "Press Export to make a video file. It renders on this computer at full quality and saves where you choose.",
  "app.tour.back": "Back",
  "app.tour.next": "Next",
  "app.tour.done": "Start editing",
  "app.tour.skip": "Skip the tour",
  "app.tour.reopen": "You can see the tour again from Help.",

  // The graphics processor (decision record 0021): lost, unstable, gone, or off from the start.
  "app.gpu.kind": "Graphics",
  "app.gpu.lost": "Graphics reset. Drawing the picture again…",
  "app.gpu.unstable":
    "The graphics processor was reset {count} times in the last two minutes, so the preview now runs at a lower quality. Your project is safe. If this keeps happening, restart the browser.",
  "app.gpu.gone":
    "The picture cannot be drawn: the browser has turned graphics off for this page. Your project is saved, and editing on the timeline still works.",
  "app.gpu.fixTitle": "To fix it:",
  "app.gpu.fixRestart": "Restart the browser fully: close every window, then open it again.",
  "app.gpu.fixAcceleration":
    "Turn on graphics acceleration (Settings, System, “Use graphics acceleration when available”).",
  "app.gpu.fixCheck":
    "Open chrome://gpu (edge://gpu in Edge) and check that WebGL 2 says “Hardware accelerated”. Updating the graphics driver can help.",
  "app.gpu.editorTitle": "The editor needs graphics, which this browser has turned off",
  "app.gpu.editorBody":
    "WebGL 2 is not available, so the picture cannot be drawn. This usually happens after the graphics processor crashed several times; the browser then turns graphics off until it is restarted.",
  "app.gpu.stillWorks":
    "Your projects are safe. On the home screen you can still create, rename, duplicate and delete projects and restore them from the recycle bin.",
  "app.gpu.home": "Back to the home screen",
  "app.gpu.homeBanner":
    "Graphics are turned off in this browser (WebGL 2 is not available), so projects cannot be edited until it is fixed. Restart the browser fully, or turn on graphics acceleration.",
} as const;

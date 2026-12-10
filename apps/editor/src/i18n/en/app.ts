// English messages: the app as a whole (S2.11): the unsupported-browser page, the error screen,
// the performance HUD, preview quality and the first-run tour. Keys start with "app.".

export const app = {
  // The page shown when the browser lacks something Renderly needs.
  "app.unsupported.title": "Renderly cannot run in this browser",
  "app.unsupported.missing": "It is missing:",
  "app.unsupported.advice":
    "Open Renderly in a current version of Chrome or Edge on a desktop computer.",
  // What is missing (start-up probe, probe.ts): a feature, then why Renderly needs it.
  "app.need.webcodecs": "WebCodecs video decoding",
  "app.need.webcodecs.why": "to decode video",
  "app.need.audioWorklet": "Audio worklets",
  "app.need.audioWorklet.why": "to play sound in time with the picture",
  "app.need.sharedMemory": "Shared memory",
  "app.need.sharedMemory.why": "to keep sound and picture in sync",
  "app.need.offscreenCanvas": "Drawing in workers (OffscreenCanvas)",
  "app.need.offscreenCanvas.why": "to draw the picture without holding up the interface",
  "app.need.opfs": "Browser file storage",
  "app.need.opfs.why": "to keep projects",
  "app.need.writableFiles": "Writable files",
  "app.need.writableFiles.why": "to save projects safely",
  "app.need.locks": "Web Locks",
  "app.need.locks.why": "so two tabs never edit one project at once",
  "app.need.broadcastChannel": "Tab messaging",
  "app.need.broadcastChannel.why": "so other tabs see your changes",

  // The user guide links (help actions): off when the build was given no guide address.
  "app.guide.unavailable": "This copy of Renderly has no address for the user guide.",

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

  // One panel failed (decision 0022): the rest of the app goes on.
  "app.panel.failed": "This panel stopped working. Your project is safe.",
  "app.panel.detail": "What failed: {message}",
  "app.panel.retry": "Show it again",

  // A worker died and was started again (decision 0022).
  "app.recover.viewer":
    "The preview stopped ({reason}) and was started again. Nothing in your project was lost.",
  "app.recover.viewerStopped":
    "The preview stopped several times in a short while ({reason}), so it was left off. Your project is safe; close other tabs or programs to free memory, then start it again.",
  "app.recover.viewerRestart": "Start the preview again",
  "app.recover.export":
    "The export stopped because its worker failed ({reason}), so the file holds nothing yet. Try again, perhaps at a smaller size.",
  "app.recover.reader": "The file reader stopped ({reason}) and was started again.",

  // Out of memory (decision 0022).
  "app.memory.low":
    "This computer is low on memory, so Renderly keeps smaller pictures in memory and the preview may play at a smaller size.",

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
  "app.hud.label.blur": "Motion blur",
  "app.hud.blur": "{shown} of {total} samples",
  "app.hud.label.device": "Device",
  "app.hud.tier.high": "Full budgets",
  "app.hud.tier.medium": "Reduced budgets",
  "app.hud.tier.low": "Low-spec budgets",
  "app.hud.tierWhy": "{tier}: {why}",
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
  "app.quality.blur": "blur {shown}/{total}",
  "app.quality.blurNote":
    "Motion blur takes {shown} of {total} samples at this quality; export takes all {total}.",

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
  // Opt-in diagnostics (docs/decisions/0024-diagnostics.md).
  "app.diagnostics.kind": "Diagnostics",
  "app.diagnostics.ask":
    "Help improve Renderly? Send anonymous crash reports and counts of the tools you use. Never your media, file names or projects.",
  "app.diagnostics.yes": "Send reports",
  "app.diagnostics.no": "No thanks",
  "app.diagnostics.what": "What is sent",
  "app.diagnostics.title": "Diagnostics",
  "app.diagnostics.switch": "Send anonymous crash reports and usage counts",
  "app.diagnostics.sends":
    "Sent: crashes and recoveries (with file names and paths taken out of the message), export results, how many times each tool was used, and the browser, system and class of computer.",
  "app.diagnostics.never":
    "Never sent: your media, projects, text, file names, or anything that links one visit to another. Reports go to the people who host this copy of Renderly.",
  "app.diagnostics.next": "The next report, as it would be sent",
  "app.diagnostics.empty": "Nothing new to send.",
  "app.diagnostics.lastSent": "A report was sent from this tab {time}.",
  "app.diagnostics.close": "Close",
  // A new version of the app (update/updates.ts, docs/decisions/0030-releases-and-updates.md).
  "app.update.kind": "Update",
  "app.update.ready": "A new version is ready.",
  "app.update.readyProject":
    "A new version is ready. Your project stays open on this version until you restart.",
  "app.update.restart": "Restart now",
  "app.update.blocked":
    "Another tab has a project open. Close that project first, then restart to update.",
  // Report a problem (diagnostics/problem.ts): a report the person reads before sharing it.
  "app.problem.title": "Report a problem",
  "app.problem.intro":
    "Describe what went wrong. Below it is everything the report holds: read it first. Nothing is sent by Renderly; you copy the report or open it as an issue on GitHub yourself.",
  "app.problem.describe": "What happened, and what did you expect?",
  "app.problem.report": "The report",
  "app.problem.copy": "Copy report",
  "app.problem.copied": "The report is copied.",
  "app.problem.copyFailed": "The report could not be copied. Select it and copy it yourself.",
  "app.problem.issue": "Open an issue on GitHub",
  "app.problem.issueCut":
    "The report is too long for the address: it is copied, paste it into the issue.",
  "app.problem.close": "Close",
  "app.problem.issueTitle": "Problem report",
  "app.problem.pasteNote":
    "(The report was too long for the address. Paste it here: it is on your clipboard.)",
  "app.problem.whatHappened": "What happened",
  "app.problem.notWritten": "(not written)",
  "app.problem.about": "Renderly",
  "app.problem.version": "Version",
  "app.problem.unknownVersion": "development build",
  "app.problem.browser": "Browser",
  "app.problem.computer": "Computer",
  "app.problem.features": "Browser features",
  "app.problem.yes": "yes",
  "app.problem.no": "no",
  "app.problem.unknown": "not known yet",
  "app.problem.events": "Recorded in this tab (file names and paths taken out)",
  "app.problem.noEvents": "Nothing went wrong in this tab that Renderly noticed.",
  "app.problem.dropped": {
    one: "{count} more event was not kept.",
    other: "{count} more events were not kept.",
  },
} as const;

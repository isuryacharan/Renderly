// English messages: what this browser can do (R.3, decision record 0026). Keys start with
// "browser.". Each feature has a name and, when the browser lacks it, what Renderly does instead.

export const browser = {
  "browser.title": "Browser features",
  "browser.intro":
    "Renderly asks the browser what it can do. Everything listed as available works here; for anything missing, this is what happens instead.",
  "browser.close": "Close",
  "browser.available": "Available",
  "browser.missing": "Not available",
  "browser.checking": "Checking…",
  "browser.features": "Features",
  "browser.codecs": "Codecs",
  "browser.codecs.checking": "Asking the browser which codecs it can decode and encode…",
  "browser.codec": "Codec",
  "browser.decode": "Decode",
  "browser.decode4k": "Decode 4K",
  "browser.encode": "Encode",
  "browser.yes": "Yes",
  "browser.no": "No",
  "browser.unknown": "Unknown",

  "browser.banner.kind": "Browser",
  "browser.banner.text":
    "Some features are not available in this browser. Renderly works without them, with the limits listed.",
  "browser.banner.what": "What is missing",

  "browser.feature.diskFolders": "Projects in a disk folder",
  "browser.feature.diskFolders.missing":
    "This browser cannot open folders on disk, so projects are kept in browser storage.",
  "browser.feature.linkFiles": "Linking media files where they are",
  "browser.feature.linkFiles.missing":
    "This browser cannot link to files on disk, so imported files are copied into the project.",
  "browser.feature.chooseSaveLocation": "Choosing where exports are saved",
  "browser.feature.chooseSaveLocation.missing":
    "This browser cannot ask where to save, so exported files go to your downloads folder.",
  "browser.feature.liveChanges": "Noticing outside changes at once",
  "browser.feature.liveChanges.missing":
    "Changes made to a project outside this tab are noticed when you come back to the tab.",
  "browser.feature.videoExport": "Video export",
  "browser.feature.videoExport.missing":
    "This browser cannot encode video (it has no WebCodecs video encoder). GIF, image and WAV sound exports still work.",
  "browser.feature.soundExport": "Compressed sound export (AAC, Opus)",
  "browser.feature.soundExport.missing":
    "This browser cannot encode compressed sound, so sound can be exported only as WAV, and videos cannot be exported with their sound.",
  "browser.feature.speechGpu": "Speech recognition on the graphics processor",
  "browser.feature.speechGpu.missing":
    "Speech recognition runs on the processor instead (WebGPU is not available), which is slower.",
  "browser.feature.interfaceScale": "Interface size",
  "browser.feature.interfaceScale.missing":
    "This browser cannot zoom the interface, so its size cannot be changed.",
  "browser.feature.fullscreen": "Full screen viewer",
  "browser.feature.fullscreen.missing": "This browser does not allow this page to go full screen.",

  // Exports without a save picker (the file is written in browser storage, then downloaded).
  "browser.download.note":
    "This browser cannot ask where to save. The file will be downloaded to your downloads folder when the export finishes.",
  "browser.download.started": "Downloading {file}.",
  "browser.download.failed": "{file} was exported but could not be downloaded: {reason}",

  // Importing without links to files on disk.
  "browser.copyOnly":
    "This browser cannot link to files on disk, so imported files are copied into the project.",
} as const;

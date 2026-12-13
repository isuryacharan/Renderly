// English messages: export. Keys start with "export.".

export const exports = {
  // Sound-only formats. Format and codec names themselves (MP4, H.264, …) are not translated.
  "export.audioFormat.wav": "WAV (uncompressed)",
  "export.audioFormat.m4a": "M4A (AAC)",
  "export.audioFormat.ogg": "Ogg (Opus)",

  "export.quality.low": "Low",
  "export.quality.medium": "Medium",
  "export.quality.high": "High",
  "export.quality.veryHigh": "Very high",
  "export.quality.bitrate": "Bitrate…",

  // Presets: a name in the list and a hint shown under it.
  "export.preset.hd": "Full HD 1080p (H.264)",
  "export.preset.hd.hint": "Plays almost everywhere: video sites, phones, televisions.",
  "export.preset.uhd": "4K UHD (H.264)",
  "export.preset.uhd.hint": "For video sites that accept 4K, and large screens.",
  "export.preset.vertical": "Vertical 1080×1920 (H.264)",
  "export.preset.vertical.hint": "Short-form video for phones. Set the canvas to 9:16 first.",
  "export.preset.square": "Square 1080×1080 (H.264)",
  "export.preset.square.hint": "Social feeds. Set the canvas to 1:1 first.",
  "export.preset.web": "Small web 720p (VP9, WebM)",
  "export.preset.web.hint": "A small file for a web page.",
  "export.preset.master": "Master (sequence size, very high quality)",
  "export.preset.master.hint": "A large file to keep or to work on elsewhere.",
  // Platform presets (R.1): named after the platforms, from their published upload advice.
  "export.preset.youtube": "YouTube 1080p",
  "export.preset.youtube.hint":
    "16:9 at 1920 × 1080, H.264 and AAC in MP4, at the sequence's frame rate.",
  "export.preset.youtube4k": "YouTube 4K",
  "export.preset.youtube4k.hint":
    "16:9 at 3840 × 2160, H.264 and AAC in MP4, at the sequence's frame rate. Takes longer to upload.",
  "export.preset.shorts": "YouTube Shorts",
  "export.preset.shorts.hint":
    "Vertical 9:16 at 1080 × 1920, H.264 and AAC. Set the canvas to 9:16.",
  "export.preset.tiktok": "TikTok",
  "export.preset.tiktok.hint":
    "Vertical 9:16 at 1080 × 1920, H.264 and AAC. Set the canvas to 9:16.",
  "export.preset.reels": "Instagram Reels",
  "export.preset.reels.hint":
    "Vertical 9:16 at 1080 × 1920, H.264 and AAC. Set the canvas to 9:16.",
  "export.preset.instagram": "Instagram feed",
  "export.preset.instagram.hint":
    "Portrait 4:5 at 1080 × 1350, or square at 1080 × 1080, H.264 and AAC. Set the canvas to 4:5 or 1:1.",

  // File types as the save picker shows them. {format} is a container's name, such as "MP4".
  "export.fileType.png": "PNG image",
  "export.fileType.gif": "Animated GIF",
  "export.fileType.wav": "WAV sound",
  "export.fileType.ogg": "Ogg sound",
  "export.fileType.m4a": "M4A sound",
  "export.fileType.video": "{format} video",
  // The file name when the project's name leaves nothing usable.
  "export.fileName.fallback": "Export",

  // The dialog's tabs.
  "export.kind.label": "What to export",
  "export.kind.video": "Video",
  "export.kind.audio": "Audio",
  "export.kind.gif": "GIF",
  "export.kind.frame": "Image",

  "export.title": "Export",
  "export.cancel": "Cancel",
  "export.start": "Export…",

  // Why the export cannot start.
  "export.problem.emptyRange": "The range is empty.",
  "export.problem.video": "This browser cannot encode {codec} video at {width} × {height}.",
  "export.problem.sound": "This browser cannot encode {codec} sound.",
  "export.problem.audioFormat": "This browser cannot encode {format}.",
  "export.problem.container":
    "This browser cannot encode a video with sound for {container}. These formats work here: {others}.",
  "export.problem.noVideo":
    "This browser cannot encode video with sound. GIF, image and WAV sound exports still work.",
  "export.error.saveThere": "Cannot save there: {reason}",

  // Codec options: a codec's name, and why it cannot be chosen.
  "export.codec.unavailable": "{codec} (not available here)",
  "export.codec.failed": "{codec} (failed last time)",

  "export.field.sequence": "Export",
  "export.sequence.main": "The whole project",
  "export.sequence.open": "Only {name}",
  "export.note.wholeProject":
    "A compound clip is open, but the export is of the whole project, with the compound in its place.",
  "export.note.onlyCompound":
    "The export is of the open compound clip by itself, not of the project around it.",
  "export.range": "Range",
  "export.range.all": "Whole sequence",
  "export.range.given": "In to out",
  "export.range.selection": "Selected clips",
  "export.range.custom": "Custom",
  "export.range.fromTo": "From, to",
  "export.range.start": "Range start in seconds",
  "export.range.end": "Range end in seconds",

  // The summary line under the form.
  "export.summary.frame": "{width} × {height} PNG of the frame at {timecode}",
  "export.summary.audio": "{duration} of stereo sound at 48 kHz",
  "export.summary.video": "{width} × {height} · {fps} fps · {duration} · {frames} frames",
  "export.summary": "Summary",

  "export.field.preset": "Preset",
  "export.preset.custom": "Custom",
  "export.field.format": "Format",
  "export.field.videoCodec": "Video codec",
  "export.field.resolution": "Resolution",
  "export.resolution.sequence": "Sequence size ({width} × {height})",
  "export.field.frameRate": "Frame rate",
  "export.frameRate.sequence": "Sequence ({fps} fps)",
  "export.field.quality": "Quality",
  "export.field.bitrate": "Bitrate",
  "export.videoBitrate": "Video bitrate in megabits a second",
  "export.field.audioCodec": "Audio codec",
  "export.field.audioBitrate": "Audio bitrate",
  "export.field.width": "Width",

  "export.note.aspect":
    "The sequence is {width} × {height}: the export keeps its shape. Change the canvas in the inspector first.",
  "export.note.longGif": "GIFs longer than {seconds} s are large. Choose a shorter range.",
  "export.checking": "Checking which encoders this browser has…",

  // How an export ended (a toast).
  "export.toast.exported": "Exported {file}",
  "export.toast.failed": "Export failed: {reason}",

  // The jobs list.
  "export.jobs.running": "{count} running",
  "export.jobs.title": "Jobs",
  "export.jobs.empty": "No exports yet.",
  "export.job.progressLabel": "{name} progress",
  "export.job.progress.frames": "{done} of {total} frames · {percent}%",
  "export.job.progress.seconds": "{done} of {total} seconds · {percent}%",
  "export.job.progress.parts": "{done} of {total} parts · {percent}%",
  "export.job.progress.other": "{done} of {total}  · {percent}%",
  "export.job.starting": "Starting…",
  "export.job.paused": "Paused at {percent}%",
  "export.job.done": "Done",
  "export.job.doneIn": "Done in {seconds} s",
  "export.job.cancelled": "Cancelled. Nothing was kept.",
  "export.job.failed": "Failed: {reason}",
  "export.error.gpuLost":
    "the graphics processor was reset during the export, so it stopped and the unfinished file was removed. Try again; if it keeps happening, restart the browser.",
} as const;

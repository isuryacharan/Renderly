# Export

**Export…** (<kbd>Ctrl+E</kbd>) opens the export dialog. An export draws every frame with the same
code as the preview, so the file looks like what you saw.

## What to export

- **Video:** MP4, MOV, WebM or MKV, with a choice of video and audio codec. The dialog offers only
  the codecs this browser can encode, and remembers one that failed.
- **Audio:** the sound alone, as WAV (uncompressed), M4A (AAC) or Ogg (Opus).
- **GIF:** an animated GIF. Keep it short; long GIFs are large.
- **Image:** the frame at the playhead as a PNG. **Export the frame at the playhead as an image…**
  (<kbd>Ctrl+Shift+E</kbd>) does this without the dialog.

While a [compound clip](timeline.md#compound-clips) is open, the export is still of the whole
project. The dialog says so, and its first field lets you choose **Only** the open compound instead.
**Export the frame at the playhead as an image…** saves the frame you see in the viewer.

## Settings

- **Preset:** Full HD 1080p, 4K UHD, Vertical 1080×1920, Square 1080×1080, Small web 720p, Master
  (the sequence's size at very high quality), and presets for YouTube, YouTube Shorts, TikTok,
  Instagram Reels and the Instagram feed. Each says what it is for. The export keeps the
  sequence's shape: for a vertical or square preset, set the canvas to that ratio first
  ([The canvas](timeline.md#the-canvas)).
- **Resolution**, **Frame rate** (the sequence's, or another), **Quality** (Low to Very high, or
  a bitrate) and the audio bitrate.
- **Range:** the **Whole sequence**, **In to out** (your in and out marks), the **Selected clips**,
  or a **Custom** span in seconds.

The **Summary** says what you will get: size, frame rate, length and number of frames.

## Captions

If the sequence has captions, choose **Drawn into the picture** (in their style) or **Not in the
picture**. You can also write a subtitle file (SRT or WebVTT) next to the video; leaving captions
out of the picture turns this on, so their words are not lost.

## Saving and the jobs list

**Export…** asks where to save the file, then the export runs in the background while you keep
editing; later edits do not change it. **Jobs** in the toolbar lists exports with their progress:
pause, resume or cancel one (a cancelled export leaves no file behind). If an export fails, its
reason is shown and **Try again** runs it again into the same file.

Exporting needs a browser that can save files directly (Chrome or Edge on a desktop); other
browsers are told so.

# 0047. Proxies

- Status: Accepted (owner, 2026-12-11)
- Date: 2026-12-11
- Slice: S9.1 (proxies)

## Context

S9.1 asks for a background transcode of large sources to a small, short-GOP copy in the
project cache, read by the preview and never by export. It comes with a per-project toggle, a
suggestion when playback lags or the footage is long-GOP, progress and cancel in the jobs
panel, and removal. It is done when scrubbing proxied 4K long-GOP footage is frame-exact at 60
updates a second, and an export is byte-identical with proxies on or off.

Two limits the owner accepted earlier wait for this slice: 4K at 2× and 4× speed drops frames
(the decoder cannot keep up: S2.5, 20 of 1,971 refreshes out of sync at 4×), and the first
~0.4 s of a 4K drag after the GPU idled shows slow UI frames (S0.7).

Today a scrub shows the keyframe at or before the playhead while the playhead moves (at most
40 a second, 25 ms apart, so 4K keyframe decodes do not stall the page), and the exact frame
only once it rests for 120 ms. On a 2 s GOP that is a picture up to 2 s off.

## What this machine can encode

Probed in Edge 158 (RTX 5060), 960×540, every frame a keyframe, 240 frames:

| Codec | Hardware | Software |
|---|---|---|
| H.264 (Main, High) | yes, ~830 fps | yes, ~850 fps |
| VP9 | no | yes, ~565 fps |
| AV1 | yes, ~730 fps | yes, ~335 fps |
| HEVC | no | no |

## Decision

**Codec and size.** A proxy is H.264 (High profile, `avc1.640028`, falling back to Main and
then Baseline when the encoder refuses it), with **every frame a keyframe** (all-intra). Every
browser that runs Renderly decodes H.264 in hardware, and all-intra makes any frame one decode
away, which is what makes a scrub frame-exact. It fits within **960×540** (540×960 for portrait
coded frames), keeping the source's aspect ratio, each side rounded to an even number of
pixels. That is the reduced scrub picture size (S0.7) and the working size of 1/2 preview
quality on a 1080p sequence. The bitrate is 0.3 bits per pixel per frame (9.3 Mbit/s at 60
fps), so a 4K60 file at 120 Mbit/s gets a proxy about 13 times smaller. There is no sound
track: sound always comes from the original (below).

**Which sources.** Only video sources larger than the proxy box: wider than 960 or taller than
540 on their longer and shorter sides. A 1080p, 1440p or 4K source qualifies; 720p does not.
Stills, stickers and sound-only items never have proxies.

**Where they live.** `cache/proxies/<key>.mp4` in the project folder, like `cache/thumbs/` and
`cache/peaks/`: safe to delete, made again on request. The key is the media fingerprint (size,
modified time, head hash, as `peaksKey`) plus the settings (`p540-avc-i1-v1`: box, codec,
all-intra, settings version), so the same file gives the same proxy whatever its media id, a
relinked file to a different file gets none, and changing the settings later leaves old proxies
unused rather than wrong. S9.2's analysis cache uses the same fingerprint keys, but proxies are
not analysis results and keep their own folder (no eviction by the analysis cache's size
limit; they are removed by the person or with the cache). The file is written through
`createWritable`, which only replaces the file when it is closed, so a cancelled or failed
transcode leaves nothing behind and a half-written proxy is never read.

**Mapping a proxy frame to its source frame.** The engine finds the frame for a time from the
time since the file's first frame (`sourceFlicks`). The proxy keeps that exactly:

- every source frame is encoded once, in presentation order, with timestamp
  `source timestamp − first source timestamp` and the source frame's duration, so variable
  frame rates and gaps carry over frame by frame;
- the proxy track's timescale is the source track's own time resolution
  (`getTimeResolution`), so the MP4 stores every timestamp as the same integer the source did
  (mediabunny takes it from the track's frame-rate metadata); the encoder's microsecond
  timestamps are not used for the file;
- the source's rotation is written as the proxy's rotation and the frames are not turned, so
  the engine turns the proxy exactly as it turns the original; the picture fills the same box
  because the aspect ratio is kept (to under one proxy pixel).

A unit test reads a proxy's timestamps back against the source's; the browser scenario checks
the frame shown for many times against the source frame due.

**How the engine chooses.** The engine does not know about proxies. The editor's engine link
decides per media item: with proxies on and a proxy present for the item's file, its picture
cuts name the proxy file; its sound (the mix) always names the original. Runs of a proxied item
then decode the proxy, everything else the original, with no second render path (rule 5):
the same decoders, compositor and frame graph, given a smaller file. Export takes its own
snapshot of the originals (`snapshot.ts`) and never sees the link's choice, so it is
byte-identical whatever the toggle says.

The engine does learn one thing about any file: whether it is **all-intra** (every packet a key
packet, checked on its first 60 packets when it is opened). A scrub on an all-intra source asks
for the keyframe at the playhead without the 25 ms spacing (the keyframe there is the exact
frame, and a 540p intra decode is cheap), one request in flight per layer, newest wins. That is
what gives frame-exact pictures at the display's rate. Long-GOP originals keep the S0.7 rules.

**The toggle is view state, kept per project in this browser** (`renderly:proxies:v1`,
`{ version: 1, on: { [projectId]: true } }`), not project data, so no schema change. Reasons:
it changes no frame of any export, so it does not belong in an undo step or in a saved
revision; a read-only tab (another tab is the writer) must be able to switch it, and it cannot
dispatch commands; it is a property of this machine (a fast machine may not want proxies for
the same project). The proxies themselves are in the project folder, so a project copied to
another machine brings them; the toggle starts off there. The alternative, a sequence or
project field (schema version 26), was weighed and not taken for these reasons; if the owner
wants the choice to travel with the project, it is a small change.

**Jobs.** "Make proxies" starts one job per source (kind `proxy`) in the session's jobs list
(the export centre's), run **one at a time** in a worker of its own, so a transcode never takes
the preview's decoders. Progress is frames done of the source's frames; cancel aborts the file;
the typed result is the proxy's key and size. A failure says why (the encoder or decoder
refused the file) and leaves no file. Leaving the project cancels running proxy jobs. A source
that already has a proxy for the current settings is skipped.

**Removal.** "Remove proxy" (one item) and "Remove all proxies" (the project) delete the files
from `cache/proxies/`; the preview goes back to the originals at once.

**Missing or offline proxies.** The link looks for proxies when the project opens, when the
toggle is switched, after each proxy job, and when the window regains focus. An item whose
proxy file is missing (deleted outside the app) plays its original. The original being offline
does not make a proxy usable: an offline item draws nothing, as before, since the proxy's
fingerprint names a file that is not there.

**Suggestion.** A one-line banner over the viewer, with "Make proxies" and "Not now":

- when Auto quality (S2.11) steps down, or the stats report dropped frames on two plays in a
  row, while a qualifying source without a proxy is on screen; or
- when a qualifying source is long-GOP (more than one second between keyframes, measured from
  packet metadata when it is first used in a session).

"Not now" hides it for the project in this session. It never starts a transcode by itself.

**Budgets (decision 0022), quality (S2.11) and scrubbing (S0.7).** The transcode worker has its
own decoder and encoder, outside the decoder pool; on the low tier proxy jobs pause while the
preview plays. A proxy is drawn by the same uploader at the preview's working size, so 1/2 and
1/4 quality still apply; at Full quality on a 1080p or larger sequence a proxied clip is
softer, which is the trade the person chose by switching proxies on. The renderer's accounting
is unchanged (a 540p frame on loan is accounted at its own size, so proxies use less of the
ceiling). Scrubbing on a proxied source follows the all-intra rule above; the resting exact
frame is the proxy's frame, as everything else in the preview is.

## Consequences

- 4K long-GOP footage scrubs frame-exact and plays at 2× and 4× from proxies; the original is
  never needed for preview once a proxy exists, which also hides the slow first 4K drag after
  the GPU idles.
- Preview against export: with proxies on, the preview is the proxy's picture, scaled. Golden
  frames and every preview-equals-export check run with proxies off (the default).
- Colour: the proxy goes through a canvas (YUV to RGB, scaled, back to YUV for the encoder).
  Small shifts against the original are expected and not measured as errors.
- A proxy is about 1/13 of a 4K60 120 Mbit/s original; a project with hours of 4K footage
  gains gigabytes in its cache folder. The bin shows each proxy's size.
- Not done: proxies for compound clips or prerendered ranges (S9.3), picking the proxy size or
  codec, switching to the original when paused.

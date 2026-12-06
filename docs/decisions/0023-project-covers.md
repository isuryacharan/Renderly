# 0023. Project covers: one export-path frame, kept in the cache, named in the meta file

- Status: Proposed
- Date: 2026-12-06
- Slice: home screen covers (spec §4.3 and the M1 feature table; S1.5's plan left them out)

## Context

The spec's project folder has `project.meta.json` holding "name, cover, duration, modified", and
the home screen is a "project grid with covers and durations" (milestone 1). S1.5 built the grid
from the meta file without covers, and no later slice picked them up, so every card showed an
empty `viewer` fill. The owner noticed on 2026-12-06.

A cover is a picture of the project: it must match what preview and export show (rule 5: no
separate render path), it must never slow or block saving, and the meta file is stored data
(rule 9).

## Options

- **How the picture is drawn.** A capture of the viewer's canvas (only exists while the viewer
  runs, holds the preview's quality and zoom, and is a second way of making a picture), or one
  frame from the export path's `renderFrame` at cover size (the same frame graph and compositor
  as export; it costs an export worker for a moment).
- **Which frame.** Always the first frame (often black or a fade-in); the middle of the sequence
  (arbitrary); the playhead (what the person was looking at), falling back to the first picture
  when the playhead is on a gap or past the end.
- **When.** On every save (would put a render in the save path), on leaving the project only (a
  tab closed without leaving keeps an old cover), or a few seconds after the last edit plus on
  leaving.
- **Where it lives.** A data URL inside the meta file (makes the file the home screen reads for
  every project large), or a small image file in the project folder that the meta file names.

## Decision

- The cover is one frame drawn by the export path (`Exports` → `renderFrame`) at the sequence's
  shape fitted inside 320 × 180 in even pixels, encoded as a JPEG (quality 0.82; every browser
  encodes JPEG, not every one WebP) and kept as `cache/cover.jpg`. Being in `cache/`, it is safe
  to delete, a duplicate copies it and the recycle bin keeps it.
- The frame is the playhead's (on the sequence's grid) when a picture is there, else the first
  frame of the first picture. Adjustment layers alone are not a picture. A sequence with no
  picture has no cover: the meta's `cover` is null, the file is removed and the card shows the
  plain `viewer` fill.
- It is drawn 4 s after the last edit while nothing plays (playback keeps the decoders and the
  GPU), and when the project is left, only when the project changed since the cover was drawn,
  and only by the writer tab. A project opened without a cover gets one 4 s after opening. Saves
  never draw it. Offline media leaves the existing cover as it is (a cover missing clips would
  replace a good one); a failure leaves it too, silently.
- `project.meta.json` goes to version 2 with `cover: string | null`, a path in the project
  folder. `upgradeMeta` (pure, unit-tested) turns version 1 into version 2 with `cover: null`,
  drops a cover path that would leave the folder, and reads a newer version's known fields so
  its project still shows. `writeCover` writes the picture first and names it after, so the meta
  never names a missing file; autosave keeps the named cover when it rewrites the meta.
- The home screen reads each cover into an `<img alt="">` (the card's name says what it is) from
  an object URL, keeps the old picture until the new one is read, and reads the list again when a
  cover is written after it is shown (the `renderly:cover` event). Over a picture the card's menu
  button keeps a `surface-raised` fill so it reads in both themes.

## Consequences

- The cover always matches export, effects, texts and stickers included.
- Drawing a cover starts an export worker with its own decoders and GPU context for about a
  second. It is kept off playback but not budgeted further on low-spec machines (decision 0022).
- A tab closed without leaving the project keeps the cover from its last quiet moment, at most a
  few seconds of edits old.
- Covers of projects made before this change appear after they are next opened.

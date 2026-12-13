# 0063. A project as one file

- Status: Accepted (on the owner's behalf while the owner was away, 2026-12-13)
- Date: 2026-12-13
- Slice: S15.2 (the archive only), post-1.0 plan

## Context

A project in browser storage cannot be copied by hand, and one in a disk folder usually links media
that lives elsewhere. Moving a project to another computer needs one file that holds everything it
uses, made and opened without a server, at sizes of many gigabytes.

## Decision

**An ordinary zip, `<name>.renderly.zip`.** Any system can open it and take the media out, with or
without Renderly. Considered and not taken: a format of our own (nothing else could read it) and
tar (no list at the end, so no look at what is inside without reading it all).

- **Stored, not compressed.** Media is compressed already. It keeps writing and reading plain
  copies, and it lets a compressed archive be refused, which closes the door on files that unpack
  to more than their size.
- **ZIP64 where it is needed**, so neither a file nor the whole has a 4 GB limit. This is a small
  module of its own (`packages/storage/src/big-zip.ts`); the pack zips stay as they are, with their
  limits and in memory. No dependency.
- **In pieces of 4 MiB** both ways: read from the file by range, checked, written to the disk. It
  runs in the page, not a worker: between pieces the page goes on (numbers below).
- **`renderly-archive.json`** lists every file with its size and digest, and what is missing. The
  digest is the SHA-256 of the pieces' SHA-256s: the browser has no SHA-256 that takes a file in
  parts, and a script can still work it out.

**What goes in**: the project, the media it lists, its fonts, LUTs, background pictures, packs and
cover. Linked media goes into `media/` and is the project's own afterwards. Backups, proxies,
waveforms and transcripts stay out: history is not for handing over, and the rest is made again.
Presets, favourites and settings belong to the browser, not the project.

**What cannot be read is said, not hidden**: media whose file is gone, or a font or pack that is
not in the folder, is listed by name before saving and again after opening. Media that only waits
for the browser's permission can be given it there. Missing media opens as a linked file, so it can
be found again.

**Opening one trusts nothing.** Refused, each with its reason:

| What | How |
|---|---|
| Unsafe names | Only `project.json`, the list, the cover and files under `media`, `fonts`, `packs`, `luts`, `images`; no `..`, absolute paths, drive letters, backslashes, control characters, hidden or reserved names; no two names that are one file on some systems |
| Cut short | The zip's end, its directory and every offset are checked against the file's size first |
| Damaged or changed | CRC-32 and digest of every file while it is written |
| A list that does not match | Every file listed and no other, with the same size |
| Unpacking to more than its size | Compressed or overlapping contents |
| A project from a newer version, or not a valid one | Before any media is written |
| Too big for the space left | Before anything is written, in browser storage, where that is known |

The digests show damage, not who made the file: anyone can make a valid one. A project opened this
way has the rights of any project: its packs are still checked against their pins and run in the
same sandboxes.

**Nothing half done.** A failure or a cancel removes the folder, or the file being saved. The file
the home screen looks for is written last, so a project shows only when it is whole. A folder left
by a closed tab is removed the next time the home screen opens, in browser storage only: a disk
folder may be shared with another computer that is opening a file right then, and a Web Lock does
not reach there. The same project opened twice gets a new id and "copy" in its name.

While one is being saved or opened, no tab restarts into a new version of the app.

## Measured (Edge, RTX 5060 machine, other sessions running)

- One 4.51 GB media file: saved in 32.1 s and opened in 30.6 s in browser storage (about
  145 MB/s); the page was never held longer than 17 ms; the JS heap stayed under 140 MB.
- The zip is read by Python's `zipfile`, classic and ZIP64.

## Consequences

- No schema change.
- A browser without a save window writes the file into browser storage first and then downloads it,
  so it needs the space twice for a moment.
- A disk folder's free space is not known to a page; running out there ends with "There is not
  enough space" and nothing left behind.
- Projects in a synced folder are covered by the guide, not by code: the sync program copies whole
  files, and the editor already notices a project file changed from outside.
- Review links and anything else that needs a server are not part of this.
- Not checked: the browser's own save window and a real disk folder (a headless browser cannot
  answer them); the same code ran against browser storage and a download.

# 0049. Analysis cache: one keyed store for model outputs and detections

- Status: Accepted (owner, 2026-12-13)
- Date: 2026-12-11
- Slice: S9.2 (analysis cache), post-1.0 plan, phase 2, M9 Acceleration

## Context

Two analyses already keep their results in the project folder, each its own way:

- waveform peaks (S2.4): `cache/peaks/<fingerprint>-<stream>.peaks`, a magic, the peaks per
  second, then one byte a peak;
- speech recognition (S4.7): `cache/analysis/speech/<fingerprint>-<stream>/<model>@<hash>/<language>-<range>.json`.

Neither has a size limit, neither can be told apart from a half-written file except by the
browser's atomic `createWritable`, and both write from any tab that asks. Phase 2 and 3 add
more: ducking (S8.3) and beat detection (S8.4) analyse sound, S11 runs segmentation, depth and
tracking models per frame, and S11.2 asks that two effects needing the same input cause one
model run. Each would otherwise grow a third and fourth layout.

## Decision

**One store, `AnalysisCache` in `packages/storage/src/analysis.ts`, per open project.**

### Key

An analysis is named by:

- the **media**: its fingerprint (size, modified time, SHA-256 of the first 64 KiB; S1.6) and the
  stream, so the same file gives the same result under any media id;
- the **kind**: a short name (`peaks`, `speech`, later `beats`, `person-mask`, …), lowercase
  letters, digits and dashes;
- the **model**: an id and a revision (for speech the model's content hash; for code-only
  analyses such as peaks a number raised when the algorithm's output changes), or none;
- the **parameters**: a JSON object (language, peaks per second, thresholds…);
- where in the media, optionally: one **frame** (an integer) or a **range** of media time in
  flicks.

Everything but the media is written as canonical JSON (keys sorted at every level, no
`undefined`, finite numbers only; anything else is refused) and hashed with SHA-256; the first
128 bits in hex name the entry. The canonical text is stored in the entry and compared on read,
so a hash collision is a miss, not a wrong answer.

### Layout

```
cache/analysis/index.json
cache/analysis/<kind>/<size>-<modified>-<head, letters and digits>-<stream>/<hash>.entry
```

Grouping by kind, then media, makes "forget every transcript" or "forget everything about this
file" a folder removal. The media folder name is the one peaks and speech already used.

### Entry format

`RAN1` (4 bytes), the header's length (32-bit little-endian), the header as UTF-8 JSON
(`{ media, key, payload: "json" | "bytes", bytes }`), then the payload. A read checks the magic,
that the header parses, that the media folder and canonical key are the ones asked for, and that
exactly `bytes` bytes follow. Anything else is a miss; the writer removes the file.

### Atomic writes

Only complete results are written: callers put a result once their job has finished, never
partial chunks (a cancelled or failed job writes nothing, as speech did). The file is written
through `createWritable`, which swaps it in on close, and the length check above catches a file
that is short anyway (a disk folder on a file system without atomic replace, a copy cut off). The
entry is written before the index, so a crash between them leaves a file the index does not know;
the next load adopts it.

### Index

`index.json` is `{ format: "renderly-analysis-index", version: 1, entries: { <path>: { bytes,
used } } }`: each entry's size and when it was last read or written (ms). It is a hint for
eviction, not the truth: when the writer first uses the cache, it walks the folders, adopts files
the index does not list (`used` = the file's modified time), drops entries whose file is gone and
removes stray files (`.crswap` left by an aborted write, anything not `.entry`). A missing index,
one that does not parse or one of another version is rebuilt the same way; that walk is the
upgrade from "no index" (`parseIndex` is pure and tested). Uses are recorded in memory and the
index is written at most every 2 s and when the project closes, atomically like any project file.

### Size limit and eviction

1 GiB per project by default (a constructor option). After a put takes the cache over the limit,
entries are removed, least recently used first, down to 90 % of it. Entries for media the open
project uses are pinned: every unpinned entry goes first, and a pinned one only when the rest is
not enough. The entry just written is never removed by its own put.

### Tabs

Only the project's writer tab (the Web Lock of `ProjectSession`, `role === "writer"`) writes:
entries, the index, eviction, migration. Followers read entries directly by their path and record
nothing; a result a follower computes is not kept (as peaks before). A follower's read that races
the writer's eviction is a miss.

### Running once

`remember(key, compute)` returns the cached result or runs `compute` and keeps what it returns.
Calls for the same key while one runs share it, so two consumers asking at once cause one run
(S11.2's rule).

### Migration of the old caches

On its first use in a writer tab the cache moves the old files in, then deletes them:
`cache/peaks/<media>.peaks` becomes kind `peaks` (model `peaks` revision 1, parameter
`peaksPerSecond` from the old header); each `cache/analysis/speech/<media>/<model>/<file>.json`
becomes kind `speech` (model id and hash, parameter `language`, the range) using the key stored
inside the old file. Files that do not parse are deleted. Old speech folders sit inside the new
`speech` kind folder; they are told apart by being folders, not `.entry` files.

### Consumers

- **Speech** (`packages/ai`): `TranscribeOptions.project` becomes `cache`; a range is still
  answered from a whole-file transcript when there is one.
- **Peaks** (timeline waveforms, the benchmark): `readPeaks` and `savePeaks` take the cache and
  the media fingerprint.
- **Loudness** is not moved: S8.1 measures a clip or the mix with its own range, speed, fades and
  gains, and stores the result as the gain it needs in the project, so there is nothing per media
  file to reuse. A media-level measurement (for ducking) would be a kind of its own.
- **Detections** (S11) and sound analyses (S8.3, S8.4) use `getJson`/`getBytes`,
  `putJson`/`putBytes` or `remember` with their own kind. Per-frame results should be grouped
  (one entry per range of frames a job covers) rather than one file per frame; `at: { frame }`
  is there for results that are truly asked one frame at a time.

## Consequences

- A second run of any analysis on the same file, model and parameters is a file read.
- Deleting `cache/` stays safe: everything in it is worked out again.
- The cache is per project. A file used in two projects is analysed twice; a shared cache in the
  origin's storage (like the pack cache) could come later if that proves costly, and the keys
  would not change.
- Results computed in a follower tab are lost.

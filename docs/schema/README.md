# The Renderly project format, version 1.0

A Renderly project is a folder. Its `project.json` is the project file this folder describes.
**Format 1.0 is schema version 18**: the JSON Schema of it is
[`project.v18.schema.json`](project.v18.schema.json), frozen at the SHA-256 in
[`format-1.0.json`](format-1.0.json). Decision record
[0031](../decisions/0031-project-format-1.0.md) explains why the number is 18 and not 1.

The files `project.v1.schema.json` to `project.v17.schema.json` are the development versions
before 1.0. Renderly 1.0 opens all of them and upgrades them to version 18 when it opens them.
Every schema file here is generated from the Zod schema in `packages/core/src/schema.ts`; never
edit one by hand (`pnpm test` fails when one is stale).

## The project folder

| Path | Holds |
|---|---|
| `project.json` | The project: its sequences, tracks, clips and their components (below). |
| `project.meta.json` | What the home screen shows without reading the project: name, dates, cover. |
| `media/` | Media files copied into the project ("Copy into project"). Linked files stay where they are. |
| `luts/<id>.cube` | LUTs the project uses. |
| `images/` | Pictures used as sequence backgrounds. |
| `fonts/` | Font files the project's texts and captions use, one file per subset. |
| `packs/<id>@<version>/` | Every pack the project pins, as the files it was pinned with. |
| `cache/` | Thumbnails, waveforms, analysis and the cover. Safe to delete; it is made again. |
| `backups/` | Earlier versions of `project.json`. |

A project that is copied as a folder (with `media/` copied in) opens on another computer with no
network: its fonts, packs and LUTs travel with it.

## `project.json`

```text
{ format: "renderly", version: 18, id, name, revision,
  packs: [ { id, version, hash } ],          every pack an effect, transition, sticker,
                                             text animation or caption style names
  media: [ { id, name, kind, … } ],          what each media item is; never the bytes
  luts:  [ { id, name, size, file } ],
  fonts: [ { family, weight, italic, … } ],
  sequences: [ { id, name, width, height, fps, sampleRate, background,
                 range, markers,
                 tracks: [ { id, kind, name, locked, hidden, muted, solo,
                             magnetic, captions,
                             clips: [ { id, start, duration, in, speed, enabled,
                                        label, media | sequence | sticker,
                                        components: [ … ] } ] } ] } ] }
```

- **Time is an integer** number of flicks (1/705,600,000 s): `start`, `duration`, `in`, key times,
  fades, marker times. Frame rates are exact `[numerator, denominator]` pairs.
- **Ids** are 16 Crockford base-32 characters.
- **Tracks** are `video`, `audio`, `text` (with `captions: true` for caption tracks) or `effect`
  (adjustment layers).
- **Components** give a clip what it does. Each has a `type`: `transform`, `blend`, `audio`,
  `audioFade`, `link`, `crop`, `adjust`, `lut`, `speed`, `mask`, `chromaKey`, `cutout`, `effect`,
  `transitionOut`, `text`, `textAnimation`, `captions`, `captionStyle`, `captionLook`, `retime`,
  `generator`. Animated
  values keep their keys beside them (`keys`). `docs/architecture/components.md` describes each.
- **Packs are pinned** by id, version and a `sha256-` content hash. A project only ever runs the
  exact copy it pinned.
- Field order is the order of the schema, so a project written and read again is byte for byte
  the same.

## What 1.0 promises

1. **Every 1.0 project opens in every later 1.x and 2.x release.** A later release may add a
   schema version; it then upgrades a version 18 file when it opens it, with a small, pure,
   tested upgrade function (AGENTS.md rule 9). Nothing is ever read by guessing.
2. **Version 18 itself does not change.** `packages/core/src/format.test.ts` fails when
   `project.v18.schema.json` differs from the hash in `format-1.0.json`. A change to what a
   project can hold is a new schema version, never an edit of this one.
3. **Every earlier development version upgrades.** The same test finds a fixture for every
   version from 1 to 17 in `packages/core/fixtures/` and checks each upgrades to exactly the current
   fixture, without changing the document it was given.
4. **A newer project is refused, not misread.** A file from a later version than the running app
   is not opened: the app says it was saved by a newer Renderly.

## Changing the format after 1.0

Follow "Give it a schema version" in `docs/architecture/components.md`: a new schema version,
an upgrade function, the previous fixture kept. The new version's schema file is generated next
to this one; `format-1.0.json` and `project.v18.schema.json` stay as they are.

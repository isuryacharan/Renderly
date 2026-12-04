# 0011. Pack Studio: a session-only developer mode on the real compositor

- Status: Proposed
- Date: 2026-12-04
- Slice: S3.6 (authoring tools), the in-app half

## Context

Spec §7.6 asks for a developer mode inside the app: point it at a pack folder, hot reload on
save, a parameter panel generated from the manifest, sample footage, live determinism and
transition 0/1 checks and a frame-time read-out. Three rules constrain it: preview equals export
(no render path of its own), the project changes only through commands, and a shipped pack
version is never changed. A pack being written changes on every save while keeping its id and
version.

## Options

1. **Install each saved version through the effect library** (`EffectLibrary.add`): it would be
   kept in the pack cache, a project could pin it, and every save would be another copy of the
   same id and version, the thing S3.5 refuses.
2. **Apply it to a clip as a real effect**: every save and every slider move would be a command
   and an undo step, and the pack would be pinned into the project.
3. **Session only**: the items run under a development version, drawn by the compositor that
   golden frames and thumbnails use (on the sample pictures) or through the viewer's existing
   override channel (on the selected clip); nothing is installed, pinned or saved.

## Decision

Option 3.

- Items in development get the version `<version>+studio` (key `pack/item@1.0.0+studio`), so
  they can never replace an installed copy in a renderer and are never pinned, cached or copied
  into a project. Packs in the reserved `builtin.` namespace open too: they are never pinned.
- The sample view is a worker (`packages/engine/src/studio-worker.ts`) running `StillRenderer`
  over the library's sample picture (and its dusk twin for transitions) at 640 × 360, 30 frames
  a second. The selected clip uses `EngineLink.studioPreview`, the hover preview's override
  with the item and Studio's values: no command, no revision.
- A new version is first rendered on a fresh compositor. If it does not compile, the runtime's
  message is shown with file and line and the version on screen stays (the last good one). If it
  compiles, that render is the cold half of the determinism check, which runs at once: frame 12
  (a transition: frame 16 of a 30-frame window) cold against the same frame after 0 to N, byte
  for byte; for transitions, progress 0 and 1 against the plain pictures, within one step.
- The folder is watched with `FileSystemObserver` when the browser has it, else polled every
  500 ms (size and modification time of each file), only while the panel is open. Its handle is
  kept in IndexedDB like a disk-folder project's; after a restart one click reconnects it.
- The panel takes the inspector's place while open (the viewer stays visible for the clip view)
  and reuses the inspector's generated parameter controls without keyframes.

## Consequences

- A determinism failure is found the moment it is saved. The example used to test it is a
  shader that discards fragments after frame 0: the working picture keeps the previous frame
  there, so frame 12 after playing differs from frame 12 cold.
- The frame time on the sample is measured at 640 × 360 by the runtime (GPU timer queries when
  the browser offers them, else CPU time), so it is lower than at the sequence size; on the
  selected clip it is the viewer's own measurement.
- Transitions show on the samples only; trying one between two real clips means installing it.
- To use an item in a project, the pack is installed (later: built and sideloaded, S3.8).

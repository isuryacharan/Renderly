# Architecture notes for contributors

How Renderly is put together, for people changing its code. The rules every change keeps are in
[AGENTS.md](../../AGENTS.md); this page explains the shape they give the code. Two how-tos follow
from it:

- [Adding a command](commands.md): a new kind of edit to a project.
- [Adding a component](components.md): a new kind of data on a clip.

## Layers

Renderly is a pnpm workspace. Code depends downwards only: the app uses the packages, the
packages never use the app, and `@renderly/core` uses no other package.

```
apps/editor            the application: home screen and editor (React panels, canvas timeline)
  │
  ├─ packages/engine   rendering: WebGL2 compositor, render, export and thumbnail workers
  ├─ packages/audio    sound: decode worker, AudioWorklet mix and clock, resampling, stretching
  ├─ packages/media    demux and decode in workers, probing, device budgets, worker supervision
  ├─ packages/storage  projects as folders: autosave, backups, one writer per project
  ├─ packages/text     text shaping and layout, glyph atlases
  ├─ packages/fonts    the font catalogue and font files
  ├─ packages/packs    the pack format: schemas, validator, loaders, shader prelude
  ├─ packages/ai       on-device speech recognition
  ├─ packages/ui       the design system: tokens, styles, React base components, icons
  │
  ├─ packages/expr     the expression language, used by packs and by property links
  └─ packages/core     the project model: schema, time, commands, store, evaluation
```

| Package | Has a DOM or GPU? | Look here first |
|---|---|---|
| `packages/core` | No: runs in workers and plain tests. | `schema.ts`, `components.ts`, `commands.ts`, `store.ts`, `evaluate.ts`, `migrate.ts` |
| `packages/packs` | No | `manifest.ts`, `validate.ts`, `prelude.ts`, `expr/` |
| `packages/media` | Workers, no GPU | `client.ts`, `decode-worker.ts`, `probe-worker.ts`, `device.ts`, `supervise.ts` |
| `packages/audio` | Workers and an AudioWorklet | `output.ts`, `audio-worker.ts`, `processor.ts`, `mix.ts` |
| `packages/engine` | GPU, in workers | `preview.ts`, `render-worker.ts`, `renderer.ts`, `compositor.ts`, `timeline.ts`, `export.ts`, `reference.ts` |
| `packages/storage` | Browser file APIs | `projects.ts`, `session.ts`, `autosave.ts`, `backups.ts` |
| `packages/text`, `packages/fonts` | Layout has no DOM; drawing is in `packages/text/src/gpu/` | `index.ts` of each |
| `packages/ui` | React and CSS | `tokens/tokens.json`, `src/styles/`, `src/react/` |
| `apps/editor` | The page | `src/editor/Editor.tsx`, `src/actions/`, `src/inspector/`, `src/timeline/`, `src/viewer/` |

Two other apps: `apps/spike` is the engine's test page (golden frames, benchmarks, previews for
the pack CLI) and `apps/store-site` builds the web store. `packages/cli` is `renderly-pack`, the
pack tooling ([authoring guide](../packs/authoring.md)).

## Threads and workers

The main thread holds the page and the project; everything heavy runs elsewhere, so editing stays
responsive while video plays.

| Thread | Created in | What it does |
|---|---|---|
| Main thread | `apps/editor/src/main.tsx` | React panels, the `ProjectStore`, the canvas timeline, the actions registry, autosave. |
| Render worker | `createPreview()` in `packages/engine/src/preview.ts` | Owns the viewer's `OffscreenCanvas` and WebGL2 context; composites every frame; runs the playback clock on the display refresh or the audio clock. Entry: `render-worker.ts`. |
| Decode workers | `startDecodeWorker()` in `packages/media/src/client.ts` | A pool of video decoders (WebCodecs through mediabunny) reading files by byte range. Each is joined to the render worker by a `MessagePort`, so frames go straight to it. Entry: `decode-worker.ts`. |
| Audio worker and AudioWorklet | `createAudioOutput()` in `packages/audio/src/output.ts` | The worker decodes, resamples and stretches sound into shared ring buffers; the worklet (`processor.ts`) mixes them every 128 samples and publishes the clock the render worker follows. |
| Export worker | `packages/engine/src/export.ts` | Its own decoders and compositor; encodes and writes the file. Same compositor code as the preview (rule 5). Entry: `export-worker.ts`. A slow software encode runs over several of them (`export-chunks.ts`, decision 0051). |
| Probe workers | `packages/media/src/prober.ts` | Read new media's headers, thumbnails and waveform peaks. Entry: `probe-worker.ts`. |
| Thumbnail and Pack Studio workers | `packages/engine/src/thumbnails.ts`, `packages/engine/src/studio.ts` | Draw library thumbnails and Pack Studio's views with the same compositor. |
| AI worker | `packages/ai/src/speech.ts` | Speech recognition. Entry: `ai-worker.ts`. |

Rules that follow from this:

- **Workers talk by messages.** Each protocol is typed in one file (`packages/engine/src/protocol.ts`,
  `packages/media/src/protocol.ts`, `packages/audio/src/processor-protocol.ts`). The playhead
  comes back from the render worker through shared memory, so the page must be cross-origin
  isolated (the dev servers and the service worker send the headers).
- **Workers are supervised.** `superviseWorker()` (`packages/media/src/supervise.ts`) watches a
  heartbeat; a preview whose worker dies is rebuilt from the project
  ([decision 0022](../decisions/0022-low-spec-budgets-and-recovery.md)).
- **Media never sits in JS memory** (rule 3): files are read by byte range, and each `VideoFrame`
  is closed as soon as it is on the GPU.
- **Long jobs share one protocol** (rule 10): `packages/core/src/jobs.ts`, progress, cancel and a
  typed result.

## From an edit to the screen

```
action (apps/editor/src/actions) ─dispatch─► ProjectStore (core) ─► new project state
                                                   │                      │
                                            undo history            autosave (storage)
                                                                          │
viewer link (apps/editor/src/viewer/link.ts) ◄── store change ────────────┘
   │  evaluateSequence() → graph, graphHash()
   └─ update ─► render worker: cuts and layers (engine timeline.ts) → compositor → canvas
```

1. A button, a menu item or a key runs an **action** from the registry
   (`apps/editor/src/actions/registry.ts`).
2. The action **dispatches a command** to the `ProjectStore` (`packages/core/src/store.ts`). The
   command edits an Immer draft; the store validates the whole project, records undo patches and
   tells its subscribers.
3. The panels re-render from the store. The storage session saves the store's committed project
   ([Storage and backups](../guide/storage.md)).
4. The **viewer link** evaluates the sequence (`evaluateSequence` and `frameAt` in
   `packages/core/src/evaluate.ts`) into a frame graph and, when its hash changed, sends the engine
   an update. The engine turns the graph into cuts and layers (`packages/engine/src/timeline.ts`)
   and the compositor draws them. Export takes the same evaluated graph as a snapshot
   (`apps/editor/src/export/snapshot.ts`).

## The command rule

**Every change to a project goes through a typed command** (rule 1 of AGENTS.md). UI code,
shortcuts, tools and future automation never edit the project object directly.

- A command is plain data, `{ type, payload }`, so it can be logged, replayed, tested without a
  browser, or sent by an agent.
- Its definition (`defineCommand` in `packages/core/src/commands.ts`) has a Zod schema for the
  payload, a label for the undo history, and an `apply` that edits a draft.
- Commands are **deterministic**: the ids of new things are in the payload, made with `createId()`
  by the caller, never inside `apply`.
- The store **validates the whole project** after each command and refuses one that would leave it
  invalid, so a buggy command fails loudly instead of corrupting a project.
- One command is one undo step. `store.transaction(label, body)` groups several; a **gesture**
  (`store.beginGesture`) previews many values during a drag and commits one step.
- View state (selection, playhead, zoom) is not the project: it lives in the `ViewStore`
  (`packages/core/src/view-state.ts`) and changes without commands or undo.

Many edits need no new command: `component.setMany` sets any field of any component on several
clips, and `component.reset` puts a component back to its defaults. Add a command when an edit
does more than set fields: it moves clips, keeps rules, or touches several things at once.

## Where the rest is written down

- Decisions and their reasons: [docs/decisions/](../decisions/).
- The project file's JSON Schema, generated: [docs/schema/](../schema/).
- The pack format: [docs/packs/format.md](../packs/format.md).
- Interface rules: [docs/design-system/README.md](../design-system/README.md).
- Tests and checks: `pnpm test` runs the unit tests; the browser suites (`pnpm test:timeline`,
  `test:golden`, `test:app` and others) and `pnpm verify` are described in AGENTS.md.

# 0021. GPU resilience: lost contexts, resets and no WebGL 2

- Status: Proposed
- Date: 2026-12-05
- Slice: robustness pass (owner's goal: the app never crashes, even on a low-spec computer)

## Context

The owner, on the deployed site, made a new project: "it felt like the page reloaded twice, with
some weird black rectangles on the timeline", and later the app refused to start with "WebGL 2 is
missing". Both are what a browser shows when its graphics process stops: the whole page is
repainted (it looks like a reload), every canvas the GPU drew loses its pixels, and after a few
such crashes in a short time the browser turns WebGL off until it is restarted. Reproduced here
with the browser's own crash command (`Browser.crashGpuProcess` through the DevTools protocol):

- one crash: the timeline's ruler and track area went black and stayed black. The timeline is an
  opaque 2D canvas drawn only when something changes; a reset blanks it and nothing redrew it.
- a crash while a project opens: the viewer stayed on "The preview cannot start: Error creating
  WebGL context", although WebGL was back a moment later.
- two crashes (Edge): `getContext("webgl2")` returned null for new canvases, and a reload showed
  "Renderly cannot run in this browser ... Open Renderly in a current version of Chrome or Edge",
  which is wrong advice: the browser was current; graphics were off.

What makes the graphics process crash on the owner's machine is not known (a driver fault, too
little graphics memory, a driver update); this record is about surviving it. Memory budgets for
low-spec machines are a separate piece of work.

## Options

- **Black canvases.** Redraw everything on every display frame (costly, and the timeline's
  redraw-when-dirty design is deliberate), or listen for the 2D canvas's `contextrestored` and
  redraw then, dropping pictures kept from before the reset.
- **A lost WebGL context.** Reload the page (loses unsaved state and the person's place), rebuild
  the renderer (re-sending every source, item and font), or let three.js restore its objects on
  the same context (it prevents the default on loss) and draw the picture again. The renderer
  already did the last; it was not reported, so nobody was told and nothing was tested.
- **Repeated losses and no restore.** Keep trying silently; or count losses and, past a limit,
  ask less of the GPU and say what to do.
- **An export that loses its context.** Resume from the last frame (needs every decoder seeked
  back and every layer re-uploaded at the right frame; easy to get subtly wrong), or fail cleanly
  (the unfinished file removed) and offer to run the same export again.
- **No WebGL 2 at start.** Stop the whole app (as before), or keep the home screen and say what is
  wrong in place of the editor.

## Decision

- **2D canvases redraw after a reset** (`apps/editor/src/gpu/canvas-loss.ts`): the timeline,
  viewer overlay, meters, curve and gradient editors, speed curve and word strip redraw on
  `contextrestored`; the timeline also drops its waveform images and filmstrip bitmaps, which may
  be blank.
- **The preview's context**: the renderer reports `gpu` lost and restored; on restore it draws the
  picture again (three.js re-creates its objects on next use; text atlases, effect programs and
  LUTs included). `createPreview` waits until the renderer has a context and fails with the reason
  otherwise. When the engine cannot start but WebGL is there, the viewer starts it again on a new
  canvas (a canvas goes to the worker for good), up to four tries, 0.5 s later each time.
- **Lost contexts and dead workers are told apart** (with decision 0022, built in parallel):
  a lost context, while the render worker lives and answers its heartbeat, is this record's
  case: the same preview holds its picture and draws it again, and nothing restarts. A worker
  that dies is 0022's: the preview starts again from the project on a fresh canvas. A start
  that finds no GPU context retries on 0022's canvas generation, outside its count of failures.
  A new preview has a new context, so a loss its predecessor did not see the end of is over,
  and every new preview (a restart or a retried start) seeks to the playhead (`EngineLink.start`;
  before, a restarted preview showed the sequence's first frame).
- **Repeated losses** (`gpu/health.ts`): three losses within two minutes lower the preview to 1/2
  for the rest of the session and say so for 20 s; a context not back within 6 s means the
  browser turned graphics off: the viewer says the project is saved, editing still works, and
  how to fix it (restart the browser fully; turn on graphics acceleration; check chrome://gpu).
- **Exports fail cleanly**: the exporter checks its context after each frame; once lost it stops,
  removes the unfinished file and says the graphics processor was reset. The jobs list offers
  "Try again" (action `jobs.retry`): the same snapshot into the same file. Resuming in place is
  left for later.
- **Thumbnails** share one worker (there were two), give its context back after 30 s idle, and
  draw a thumbnail again on a new context when the context was lost while drawing it, so a blank
  one is never kept. Pack Studio redraws its sample view on restore.
- **Fewer contexts**: the start-up WebGL check releases its context at once; disposed renderers
  (export jobs, still renderers) give theirs back at once (`forceContextLoss`) instead of at
  garbage collection. Measured on the production build: home 1 live context before, 0 after; an
  open project 2 before (the check's, the preview's), 1 after; the library's thumbnail workers up
  to 2 before, at most 1 after and none when idle.
- **No WebGL 2 at start**: WebGL 2 is no longer among the features that stop the app. Home shows
  a banner and keeps every project action (create, open the list, rename, duplicate, delete,
  recycle bin); opening a project shows what is wrong, how to fix it and what still works.
- **Fault injection**: `pnpm test:gpu` (`scripts/gpu-e2e.mjs`), each scenario in a browser of its
  own: real graphics-process crashes (one with a clip on the timeline; one while a new project
  opens, then another), the preview's context lost at random moments (start, playback, scrubbing,
  text editing, a hover preview; seeded), repeated losses and a loss with no restore, an export
  lost before frame 90 of 180, thumbnails through losses, 11 preview restarts each followed by a
  loss (still one render worker and no more workers than at the start, so no context is left
  behind; the picture at the playhead), and a browser started with WebGL off
  (`--disable-3d-apis`). It checks no page error, no reload, the project bytes unchanged, the
  picture back within 5 s and the export either correct or cleanly failed.

## Consequences

- A GPU reset costs a moment of picture, never the project or the page. The words come from the
  i18n catalogue (`app.gpu.*`, `export.error.gpuLost`).
- The lower preview quality after repeated losses lasts the session; reopening the project starts
  at the person's own setting again.
- An export interrupted by a reset must be run again from the start.
- `test:gpu` crashes the browser's graphics process, so it needs a real browser with a GPU process
  (it also passes on SwiftShader). It is not in CI; it belongs in `pnpm verify`'s browser steps.
- Not covered: the owner's root cause (what crashes their graphics process); browsers' own limit on
  live contexts is now far away (one or two at a time) but is not tested by opening many tabs.

# 0022. Low-spec budgets and recovery: one device profile, supervised workers

- Status: Proposed
- Date: 2026-12-05
- Slice: robustness pass (owner's request, outside the plan)

## Context

The owner's rule: the app never crashes, even on a low-spec computer; when the machine cannot do
something, it degrades and says so plainly. The M0 engine was sized for one good machine (an RTX
5060, 32 GB): six decoders with six frames in flight each, a 1.5 GB GPU memory ceiling, a
12-entry exact-frame cache, 600 filmstrip bitmaps, up to four probe workers. Nothing looked at
the machine, so a 2 GB laptop got the same budgets. And every worker (decode, render, export,
probe, thumbnails, Pack Studio, the audio decoder) was trusted to stay alive: a worker that
crashed or hung left the viewer black, an export waiting for ever, or an import that never
ended, and only a reload brought it back. Decoder failures from lack of resources (a reclaimed
codec, `QuotaExceededError`) were reported as errors of the file. A GPU `OUT_OF_MEMORY` was not
looked at, and one exception in a refresh stopped the render loop. One React error boundary
covered the whole app.

GPU context loss, the number of GPU contexts and the start-up WebGL probe are another agent's
part of the same pass and are not decided here.

## Options

- **Where budgets come from.** Each part reads `navigator.deviceMemory` and friends itself (many
  rules to keep in step), or one pure function of a measured device gives every budget (one
  place, testable). A "benchmark at first start" was set aside: it costs seconds at start and
  its answer changes with what else the machine runs.
- **How a dead worker is found.** The `error` event only (misses a worker that hangs or is ended
  by the browser without an event), or a heartbeat on a port of its own beside the `error` event.
- **What is restarted.** Only the worker that died (its state, frames on loan and ports between
  workers would have to be rebuilt piece by piece), or the whole preview, rebuilt from the project
  the way it is built when a project opens (one well-tested path).
- **Bitness of the browser.** Reserving a large WebAssembly memory to see whether it fails (slow,
  and reserves memory at start), or the `bitness` client hint (free; unknown elsewhere).
  Correction (2026-12-13): `bitness` is the processor's. A 32-bit browser on 64-bit Windows says
  64 there and only `wow64` gives it away, so until then it got the high tier's budgets.

## Decision

**One device profile** (`packages/media/src/device.ts`). At start the editor measures (`measureDevice`,
at most 500 ms, else the M0 budgets) memory, cores, the browser's bitness (client hints) and
whether each codec has a hardware decoder; the render worker adds the GPU's maximum texture size
and whether it is a software renderer, read from its own context (no extra context). The pure
`budgetsFor(device)` gives the tier and every budget, with the reasons in words:

| Budget | High (M0) | Medium | Low |
|---|---|---|---|
| Decoders in the preview's pool | 6 | 4 | 3 |
| Frames in flight per decoder | 6 | 5 | 4 |
| GPU memory ceiling | 1,536 MB | 768 MB | 384 MB |
| Exact-frame cache | 12 | 8 | 4 |
| Filmstrip bitmaps | 600 | 300 | 150 |
| Waveform levels kept | 400 | 200 | 100 |
| Probe workers | 2-4 by cores | 2-4 by cores | 1 |
| Auto quality starts at | full | full | 1/2 |
| Library hover previews | yes | yes | no |

Low: 2 GB of memory or less, or 2 cores or fewer. Medium: under 8 GB, under 6 cores, or a 32-bit
browser. A software GPU caps the ceiling at 512 MB, the frame cache at 6 and starts the preview
at 1/2; so does a maximum texture size under 4096 or no hardware H.264 decoder. Unknown values
count as a good machine, so browsers that report nothing keep the M0 budgets. Text atlases are
inside the GPU ceiling and need no budget of their own. The performance overlay shows the tier
and why; a low tier says once, in words, that pictures are kept smaller.

**Supervised workers** (`packages/media/src/supervise.ts`). Each worker answers a heartbeat on a
port of its own (`serveHeartbeat`, before the worker's own handlers, which never see it), pinged
every 2 s; no answer for 30 s of visible time (45 s render, 60 s export and thumbnails), or an
`error` event, is a failure. Hidden tabs are not counted: browsers slow their timers.

- **Preview:** any of its workers failing (render, a decoder, the audio decoder) fails the whole
  preview; the viewer builds a new one on a fresh canvas from the project, at most three times in
  two minutes, then leaves it off with "Start the preview again". Playback stops; the project is
  never touched. One message each time.
- **Export:** a failed worker ends the job with `crashed: true`; the job says why in words and the
  jobs list offers **Try again** (action `jobs.retry`) with the same settings into the same file.
- **Probe workers:** a dead one is replaced and its files are read again once; a second failure
  makes that file unreadable with its reason. The import goes on.
- **Thumbnails, filmstrips, Pack Studio:** waiting requests end, the next request starts a new
  worker (Pack Studio cannot restart its canvas; it is unblocked).
- **Speech recognition** keeps its own handling: a worker error ends its jobs and the next job
  makes a new worker. It has no heartbeat, since one inference holds the thread for a long time.

**Out of resources.** A decoder stream that fails backs off (250 ms doubling to 4 s) instead of
retrying every refresh, and is reported once; a resource error (`QuotaExceeded`, reclaimed,
insufficient resources, out of memory) lowers frames in flight by one (to 2 at least) and opens
the file again. A GPU `OUT_OF_MEMORY`, checked once a second, halves the ceiling (to 128 MB at
least). An exception in one refresh is reported once and the loop goes on.

**Errors anywhere.** Every panel (media, each library tab, captions, viewer, inspector, studio,
timeline) has its own boundary: a failing panel shows a message and "Show it again"; the rest of
the editor and the project are untouched. Uncaught errors and rejections are recorded (never
hidden); one that reads as out of memory brings the low-memory message once.

## Consequences

- A good machine runs as before: the high tier is the M0 budgets, and `pnpm bench` is the check.
- `pnpm test:lowspec` (`scripts/lowspec-e2e.mjs`) runs the main flows with the CPU throttled 6×,
  1 GB and 2 cores reported and `--force-gpu-mem-available-mb=256`, with `--software` and with
  the 32-bit Chrome (`--browser chrome32`), and ends each worker mid-task. Measured on 2026-12-05
  (MEMORY.md log).
- A restarted preview rebuilds every decoder, so it takes 3-5 s on a slow machine. Restarting
  only the worker that died would be quicker but is many more paths to test.
- The heartbeat times are long on purpose (a 4K export frame on a software GPU can take seconds);
  a hung worker is found in 30-60 s, not at once.
- Not done: the AI worker has no heartbeat; text atlases have no budget of their own; budgets do
  not change while the app runs except by the GPU and decoder signals above (memory pressure
  events are not available in browsers).

# 0008. Scripted packs run in QuickJS inside the render worker

- Status: Proposed
- Date: 2026-12-04
- Slice: S3.9

## Context

Tier-2 packs (spec §7.4) need JavaScript for what a fragment shader cannot do alone: generated
geometry, instancing, point sprites, simulations. Third-party code must never reach the GPU
context, the DOM, the network or storage (AGENTS.md rule 8), must be a pure function of time
(rule 4), and must render the same in preview and export (rule 5). Open question 5 asked which
sandbox to use, to be settled by prototype. The leading candidate was a JavaScript interpreter
compiled to WebAssembly inside the render worker; the alternative a sandboxed worker of its own.

S3.9 built both behind one render-graph API, ported three effects of the owner's transitions
proof of concept (POC) as test cases, and wrote sixteen hostile sample packs. Everything below
was measured with `pnpm test:scripted` (apps/spike/scripted.html, scripts/scripted-e2e.mjs) in
headless Edge on this machine's RTX 5060 (ANGLE, Direct3D 11), and again on SwiftShader.

## What was built

**The render-graph API** (`packages/packs/src/scripted/graph.ts`). An item file has the usual
transition fields plus `script`, and optionally `temporal: { mode: "simulated", steps }`. The
script is a plain script that defines up to three functions; the host calls them and executes
what they return through three.js. The script never receives the GPU context.

- `setup(ctx)` (once per output size and seed): `geometries` (Float32Array attributes, optional
  per-instance attributes, an optional Uint16Array or Uint32Array index, mode triangles, points or
  lines), `programs` (vertex and fragment shader files of the item, joined in order; blending
  none, normal, premultiplied or add; depth; culling) and `targets` (half-float, by scale, height
  or pixels; filter; ping-pong; `state` with an initial value, for simulations).
- `frame(ctx, t, params)` with `t = { progress, time, frame }`, and `step(ctx, n, params)` for
  simulations: `passes`, each a target ("out" or a named one), an optional clear and draws. A draw
  names a program, a geometry (or the full-screen triangle), uniforms (numbers, vectors, 3 × 3
  and 4 × 4 matrices, or `{ texture: "from" | "to" | target }`), an optional camera (perspective
  or orthographic: the host sets `u_projection` and `u_view`) and an instance count.
- The host writes each shader's header: the version line, precisions, `u_from`, `u_to`,
  `u_progress`, `u_time`, `u_frame`, `u_resolution`, `u_projection`, `u_view`, and `o_color`
  (and `v_uv` with the host's full-screen vertex shader). A shader that does not compile
  suspends the item with "file line N: reason" in the author's file.
- Everything a script returns is checked before use: unknown fields refused, names must be
  `[a-zA-Z][a-zA-Z0-9_]{0,31}` (so `__proto__` never becomes a key), every count and size
  limited (`SCRIPT_LIMITS`: 64 MB of geometry, 256 passes, 1,024 draws, 4,096-pixel targets...),
  a pass reads its own target only when it is ping-pong, uniform types are checked against the
  compiled program, `frame` may not write state and `step` may not write "out".

**Time.** Progress, time and frame step by whole frames of the sequence, as every effect. Before
each call `Math.random` is reseeded from the use's seed and the call (`callSeed`); `Date` does not
exist. At progress 0 and 1 the host returns the two clips without running the script, so the
ends are exact.

**`temporal: simulated`** (`packages/engine/src/scripted-runtime.ts`). The item takes a fixed
number of steps over its progress (Smoke: 140, as the POC). The host runs `step(n)` for n = 0, 1,
... into the state targets, keeps a checkpoint every 16 steps (a copy of every state picture,
both halves of a ping-pong pair, so the restored state is bit for bit the same), and after a seek
back restores the nearest checkpoint and steps forward.

**Budgets and suspension.** Per call: 2 s for the script's top level and `setup`, 50 ms for
`frame` and `step`; 64 MB of heap and 128 KB of stack (QuickJS); GPU pictures through the
existing `MemoryBudget`. An item over a budget, throwing, describing something the checks refuse,
or not compiling is suspended: reported once (the existing `effect-error` path), drawn as a plain
cut, and never called again. The frame after a suspension took 2-3 ms in every case.

**The two sandboxes.**

1. QuickJS (`quickjs.ts`): quickjs-emscripten 0.32.0 with its single-file browser build (MIT;
   QuickJS itself is MIT). Each item gets its own QuickJS runtime and context inside the WASM
   module's memory. The host gives it JSON text and reads JSON text and buffers back; no host
   function is exposed. An interrupt handler stops a call at its deadline; the allocator refuses
   past the heap limit. Calls are synchronous.
2. A worker (`worker.ts`) made from a `data:` URL, so it has an opaque origin. A bootstrap deletes
   every global that is not part of the language (an allow-list walked up the global's prototype
   chain), replaces the four function constructors, removes `eval`, and refuses a script whose text
   contains the word `import`, all before the script's top level runs. A call past its deadline
   terminates the worker. Calls are messages, so the host must ask ahead (`prepare`) and the frame
   reads the answers.

Both share the bootstrap that seeds `Math.random` and moves results out (`bootstrap.ts`).

**The ports** (`packs/scripted`, pack `builtin.scripted`): Glass Shatter (CPU geometry: the
spiderweb of shards is built in `setup`), Particle Disintegrate (point sprites: 82,944 at 1080p)
and Smoke (a stable-fluids simulation, `temporal: simulated`).

## Results

**Each port matches the POC.** "Match" here: the POC's own code (a reference copy in
apps/spike/src/poc-reference, three.js scenes built exactly as the POC built them) and the port,
run through the real compositor, render the same two test pictures at 960 × 540 at the same
progress and time (7 frames each, progress 0.09 to 0.89), both without bloom and both on display
values (the POC's colour conversion and bloom are host conventions, not the technique). Pass:
no more than 0.2% of pixels more than 3 steps apart. All 21 frames: largest difference 1 step,
0 pixels past 3 steps, on the RTX 5060 and on SwiftShader. Smoke first differed on SwiftShader
from frame 0.2 on (up to 159 steps): the simulation is chaotic and amplified the tiny difference
between a full-screen triangle's interpolation and the POC's quad; the port now draws the POC's
quad and matches.

**Determinism.** Frame 25 rendered cold equals frame 25 after rendering frames 0 to 24, and
frame 25 after going on to frame 40 and seeking back equals it too (Smoke restores a checkpoint),
byte for byte, for all three ports in both sandboxes, on the GPU and on SwiftShader. Progress 0
and 1 equal the plain clips (largest difference 0).

**Preview equals export.** On decoded video (two VP9 clips made in the page), the real preview
(`createPreview`: the render worker, reading frames of the window in turn) and the real export
path (`createExporter().renderFrame`: the export worker, a new job per frame, so every frame is
rendered cold) agree byte for byte (largest difference 0) at five frames of each port's window.

**Frame cost** at 1920 × 1080, RTX 5060, per frame of the 45-frame window in turn (the two
pictures uploaded once; the compositor's work, the script's calls and the GPU, waited for by a
one-pixel read). Ranges over four runs; the declarative crossfade costs 0.53-0.67 ms the same way.

| Item | Sandbox | Per frame, mean | Script, mean | First frame (setup) | Seek from the start to the end |
|---|---|---|---|---|---|
| Glass Shatter | QuickJS | 0.71-0.97 ms | 0.06-0.09 ms | 14-19 ms | 0.8-1.5 ms |
| Glass Shatter | worker | 0.64-0.76 ms | 0.05-0.07 ms | 11-14 ms | 0.8-1.1 ms |
| Particle Disintegrate | QuickJS | 0.79-0.98 ms | 0.05-0.08 ms | 94-109 ms | 0.9-1.6 ms |
| Particle Disintegrate | worker | 0.79-1.36 ms | 0.05-0.15 ms | 17-25 ms | 1.2-1.7 ms |
| Smoke | QuickJS | 2.36-2.77 ms | 0.70-0.85 ms | 18-25 ms | 53-68 ms |
| Smoke | worker | 2.03-2.53 ms | 0.24-0.47 ms | 21-27 ms | 27-40 ms |

The worker's script time is a round trip from the page, asked just before the frame (not
pipelined). Smoke's seek back to the middle restores a checkpoint: 4.5-5.4 ms (QuickJS), 2.5-3.2
ms (worker). QuickJS is 2-6 times slower than the browser's engine on loops (Particle
Disintegrate's setup draws 331,776 random numbers; Smoke's 137 steps from the start), and equal
where the script only describes draws.

**Hostile packs** (`hostile.ts`, run in both sandboxes; a dev-server address records any request
that arrives; afterwards the page checks IndexedDB, Cache Storage, OPFS, a BroadcastChannel and
its own `Object.prototype`):

| Pack | QuickJS | Worker |
|---|---|---|
| fetch, XMLHttpRequest, WebSocket, EventSource, importScripts, nested Worker, sendBeacon, WebTransport | none exists | none exists (deleted) |
| `import()` | no module loader; the promise never settles | refused at load (the word `import`) |
| Function, eval, string setTimeout, async and generator constructors | code runs, reaches nothing | constructors throw, eval and timers gone |
| IndexedDB, caches, OPFS, localStorage, BroadcastChannel | none exists | none exists; the opaque origin refuses storage anyway |
| document, window, parent, the global's prototype chain | only the language's names | only the language's names and two number constants |
| postMessage (forged reply), via prototype, MessageChannel, close | none exists | none exists; 0 stray messages at the host |
| prototype pollution, `__proto__` and `constructor` keys in results and names | refused by the checks; host prototypes untouched | the same |
| infinite loop in frame, at the top level, in a thrown error's getter, in toJSON | stopped at 50 ms / 300 ms / 23 ms / 50 ms | worker terminated at its deadline |
| memory blow-up in frame | refused at 64 MB | stopped by the 50 ms deadline |
| deep recursion | refused (stack budget) | refused (the engine's stack limit) |
| more than 256 passes | stopped at its CPU budget while building them | refused by the checks |
| Date, performance, crypto | none exists | none exists |

No request reached the server, nothing appeared in storage, no BroadcastChannel message was heard,
in either sandbox. Without the bootstrap, a `data:` URL worker on this dev server did reach the
network (`fetch` answered 200) but was refused IndexedDB, Cache Storage and OPFS
(`SecurityError`): the opaque origin fences storage, only the bootstrap fences the network.

**Memory at load.** QuickJS refused a script that allocates without end at its top level at
64 MB (typed arrays or plain objects). The worker has no heap limit a page can set: typed arrays
failed at about 200 ms ("Array buffer allocation failed") and plain objects ran until the 2 s
deadline terminated the worker; neither crashed the page here, but the limit there is the
browser's, not ours.

## Options

1. **QuickJS in the render worker.**
   Frame cost: well inside a frame for all three ports (means at most 2.8 ms, 95th percentile
   at most 4.3 ms per frame at 1080p,
   most of it GPU); 2-6 times slower than the browser's engine on heavy loops.
   Determinism: synchronous calls, no event loop (pending jobs are never run), no `Date` at all;
   its maths library is compiled into the WASM, so `Math.sin` and friends should give the same
   bits on every browser and system (reasoned, not measured: only Edge was tried).
   Escape surface: the interpreter, inside WASM memory, with no host function exposed; the only
   way out would be a bug in QuickJS that also breaks out of WebAssembly. Memory and stack are
   enforced. What is outside the language is absent by construction, so a new browser API can
   never leak in.
   Author experience: modern JavaScript; errors come back with the script's message; no debugger
   or console (an author sees the error text and the picture); heavy setup is slower.
   Integration: answers in the middle of a draw, so preview, scrubbing and export use it unchanged
   (as built, and as measured above). 686 kB of JavaScript with the WASM inside, loaded only when
   a scripted item first arrives.
2. **A sandboxed worker.**
   Frame cost: slightly lower per frame, 2-6 times faster setup and simulation steps, plus a
   message round trip per call (0.05-0.3 ms here, asked just before the frame).
   Determinism: as good in these tests, but the browser's own maths library and engine (which may
   differ between browsers and versions), and asynchronous by nature: the render path must ask
   ahead of every frame (built here as `prepare`; preview and export do not call it yet).
   Escape surface: the whole web platform minus what the bootstrap deletes. The allow-list is the
   right shape, but it is enforced in the same realm as the attacker, it misses syntax (`import()`,
   which only a crude word ban stops), and every new browser API has to be thought about. Done
   properly it needs the worker on a separate origin with a strict Content-Security-Policy
   (`default-src 'none'`), which a worker cannot get from the app's own origin: it would have to
   be created by a cross-origin sandboxed iframe on the main thread, with its answers relayed to
   the render worker. No memory limit.
   Author experience: the browser's debugger works; full engine speed; but no `eval`, no
   `Function`, and a script may not contain the word "import" even in a string.

## Decision

Run scripted packs in **QuickJS inside the render worker and the export worker** (option 1), as
built in `packages/packs/src/scripted/quickjs.ts` and `packages/engine/src/scripted-runtime.ts`,
with the render-graph API above. The worker prototype stays in the repository until this record
is accepted, as evidence; it is then removed (an author mode on a different sandbox would hide
the differences authors most need to see).

Scripted packs stay first-party until M7. The app's own pack lives in `packs/scripted`, outside
`packs/builtin`, so the catalogue, the library and the store never list it; its item type
(`scripted-transition`) is not part of pack format version 1 and has its own loader
(`loadScriptedPack`), which refuses any pack id outside `builtin.`.

## Consequences

- Effects that need geometry, particles or simulation can be ported without new engine code each
  time; the three ports took no engine change beyond the runtime.
- Heavy setup is slower in QuickJS: Particle Disintegrate's setup takes about 100 ms at 1080p, a
  visible hitch at the transition's first frame in preview (export does not care). Setup should be
  run ahead, when a transition comes within the decoders' lookahead, before the community tier
  opens. A simulation seeked cold to its end costs its steps (53-68 ms for Smoke's 137).
- A script can still keep values in its own variables between calls. The sandbox cannot stop that
  cheaply; the determinism check (cold against played, and a seek back) catches it, and Pack
  Studio (S3.6) should run that check on scripted items too.
- Only transitions are wired. Scripted effects on clips need the same runtime called from the
  clip-effect path (`u_source` instead of `u_from`/`u_to`); parameters work in the API but no
  item declares any yet; the host's bloom is not offered to scripted items (the ports were
  compared without the POC's bloom).
- The interpreter is a 686 kB chunk. The app's service worker caches the whole build at install,
  so it is cached too, although nothing uses it before M7; excluding it from the cache, or keeping
  scripted packs out of the build behind the developer flag, is a choice for the integration.
- To try the pack in the editor behind a developer flag: load `packs/scripted` with
  `loadScriptedPack` and hand its items to the preview and the export through `setEffectItem`, as
  any transition; the transition library would need entries for them.

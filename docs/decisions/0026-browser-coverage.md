# 0026. Browser coverage: probe each feature, gate it with what happens instead

- Status: Accepted (owner, 2026-12-10)
- Date: 2026-12-10
- Slice: R.3 Browser coverage

## Context

Chrome and Edge get every feature; Safari and Firefox are best-effort with graceful fallbacks
(spec §2.5). Until now the app had one probe at start-up (`apps/editor/src/probe.ts`): a browser
missing any of its list got a page saying Renderly cannot run. That list asked for the WebCodecs
video *encoder*, so a browser that could edit but not encode video could not start at all, and
several features failed only when used: an export in a browser without `showSaveFilePicker` said
"This browser cannot save files directly", and outside changes to a project were noticed only
before the next autosave when `FileSystemObserver` was missing.

The matrix could be measured only where browsers can be started. On this machine (Windows 11,
RTX 5060) Playwright drives the installed Chrome 158 and Edge 158, and, with the owner's
agreement, Playwright's own Firefox 159.0 and WebKit 27.2 builds (installed with
`playwright-core install firefox webkit`; Playwright's own Chromium build is not installed).
Safari runs only on macOS and iOS and was not measured; Playwright's WebKit on Windows is WebKit's
Windows port, not Safari. The published matrix (`docs/release/browser-matrix.md`) has measured
columns for Chrome, Edge, Firefox and WebKit, and says which are which; nothing in it is filled
in from documentation.

## Options

1. **Keep the start-up wall.** Simple, honest, and leaves Safari and Firefox with nothing.
2. **Read the browser's name** and switch features by it. Wrong as soon as a browser ships or
   drops an API, and against the project rule (probe, never sniff).
3. **Probe each feature where it is used, and say what happens instead.** A small set of hard
   requirements stays (without them editing cannot work); everything else is gated one by one.

## Decision

Option 3.

- **Hard requirements** (the unsupported page, each named with why it is needed, words in the
  catalogue): WebCodecs `VideoDecoder`, `AudioWorkletNode`, cross-origin isolation with
  `SharedArrayBuffer`, `OffscreenCanvas` (the preview and export draw in workers; added after
  WebKit, which lacks it, reached the media code), OPFS with `createWritable`, Web Locks,
  `BroadcastChannel`; WebGL 2 for the editor (decision 0021). The video encoder is no longer one.
- **Gated features**, each probed from the API, never the browser's name
  (`apps/editor/src/capabilities/features.ts`, unit-tested with made-up browsers), each with one
  sentence of what happens instead (`browser.*` in the i18n catalogue):
  - disk-folder projects (`showDirectoryPicker`): projects stay in browser storage (the home
    screen already said so);
  - linking media where it is (`showOpenFilePicker` or handles from drops): every import is
    copied into the project; the bin's "Copy into project" is on and locked, with a note;
  - choosing where exports go (`showSaveFilePicker`): the export is written into OPFS
    `downloads/` by the same streaming path, then handed to the browser as a download (a blob of
    the OPFS file, read from disk, never into JS memory); subtitle and frame exports too. The
    dialog says so before it starts, the toast says "Downloading …". Files left in `downloads/`
    are cleared the next time a page starts a download export;
  - outside changes (`FileSystemObserver`): the writer checks `project.json` when the window gets
    the focus or the tab becomes visible (spec §2.5 "On focus"); it also falls back to this when
    the observer refuses the folder;
  - video export (`VideoEncoder`) and compressed sound (`AudioEncoder`): the export dialog says
    which formats work here (`workingContainers`: a container with an encodable video and sound
    codec) or that only GIF, image and WAV exports work, and keeps Export off;
  - speech on the GPU (WebGPU), interface size (`currentCSSZoom`), full screen
    (`document.fullscreenEnabled`): already gated in their own places (decisions 0016, 0025,
    R.1); listed for completeness.
- **One place to see it all**: a "Browser features" dialog (action `help.browserFeatures`, in the
  palette; and a neutral banner on home when a feature is missing) lists every feature as
  Available or Not available (an icon and a word) with what happens instead, and the codecs the
  browser says it can decode (1080p, 2160p) and encode.
- **The matrix is generated**: `pnpm matrix` (`scripts/browser-matrix.mjs`) asks every browser it
  can start the same questions (`apps/editor/src/capabilities/measure.ts`, through the dev hook
  `renderlyCapabilities`), and writes `docs/release/browser-matrix.md` and `.json`. Browsers it
  cannot start are listed as not measured, with the reason.

## Consequences

- A browser lacking only pickers, the observer or the encoders now opens projects, edits and
  exports what it can, with the reason shown where the feature would be.
- The degraded path is checked by removing the APIs before the app runs
  (`pnpm test:app --only "degraded browser"`): the banner, the features list, the disk-folder
  note, copied imports, focus-based change detection, a video exported as a download and decoded
  back (150 frames, 640 × 360, sound 5.013 s), and without encoders the dialog's message with a
  WAV still downloaded. Both pass in Chrome, Edge and Playwright's Firefox (which lacks the pickers
  and the observer itself).
- Measured (headless, 2026-12-10), `docs/release/browser-matrix.md`:
  - Chrome 158 and Edge 158: yes to everything asked except HEVC encode in Edge and a WebGPU
    adapter in Chrome (this machine's Chrome is a 32-bit build, decision log 2026-12-05).
  - Firefox 159.0 (Playwright's build): WebCodecs decode for H.264, VP8, VP9 and AV1 at 1080p and
    2160p and encode for the same four, Opus encode, AAC/Opus/MP3 decode, WebGL 2 with half-float
    targets in the page and in workers, AudioWorklet, isolation, OPFS with `createWritable` and
    sync access handles, locks, `currentCSSZoom`, Fullscreen. No: HEVC, AAC encode,
    `EXT_color_buffer_half_float`, `EXT_disjoint_timer_query_webgl2`, WebGPU, the three pickers,
    drop handles, `FileSystemObserver`, client hints, `deviceMemory`. The M2 exit passes in it
    (165 frames, 5.500 s; the dialog fell back to Opus sound in MP4 since AAC cannot be encoded).
  - WebKit 27.2 (Playwright's Windows port, not Safari): no WebCodecs classes at all, no
    AudioWorklet, no OffscreenCanvas, no pickers or observer, no `currentCSSZoom`, no
    `EXT_disjoint_timer_query_webgl2`; WebGL 2 with half-float targets, isolation, OPFS with
    `createWritable`, locks yes; the OPFS write-and-read question threw. The app shows the
    unsupported page naming WebCodecs video decoding, Audio worklets and OffscreenCanvas with why
    each is needed (`--only "unsupported browser"`, which also passes in Chrome, Edge and Firefox
    with decoding and worklets removed). The M2 exit and the degraded scenarios cannot run in it:
    the test media are made with WebCodecs.
- To revisit: Safari on a Mac with its own driver, and the release builds of Firefox; and what a
  browser without `createWritable` in the page would need (project writes through a worker's sync
  access handle).

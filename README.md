# Renderly

An open source video editor that runs entirely in the browser. The aim is native-class editing
(multi-GB 4K60 sources, long timelines, frame-exact export) with no server: your media and
projects stay on your device. Effects, transitions, caption styles and templates will be
community-made packs, distributed through a free store.

**Try it:** https://renderly-web.netlify.app (the editor is at
[/app/](https://renderly-web.netlify.app/app/)). Chrome or Edge on a desktop computer get every
feature. The pack store is at https://isuryacharan.github.io/renderly-packs/.

> **Status: in development.** The editor is usable: timeline, keyframes, colour, masks, audio
> mixing, speed, text and on-device captions, effects and transitions from packs, and export.
> Milestones M0 to M4 are built; the table below is the engine's first milestone (M0).

## The engine (milestone M0)

| Slice | What it does | Measured (Chrome, RTX 5060) |
|---|---|---|
| S0.1 Scaffold | pnpm workspace, cross-origin-isolated dev server, CI | CI green |
| S0.2 Decode worker | Opens files by byte range, streams frames, exact seek | 6.3 GB file opens in 26 ms; 4K long-GOP exact seek median 86 ms |
| S0.3 Render worker | One clip on a worker-owned WebGL2 canvas | 4K60 for 2 minutes: 0 dropped frames, main thread idle |
| S0.4 Audio clock | Sound plays from an AudioWorklet; the picture follows it | 10 minutes: 0 of 99,167 refreshes out of sync, no clicks on pause or resume |
| S0.5 Cuts across files | An edit list over several files, decoders prepared ahead | 400 cuts over H.264 and HEVC 4K60: 0 dropped frames, every cut on its exact frame |
| S0.6 Multiple layers | Layers with position, scale and opacity, composited on the GPU | Three 1080p60 layers and two 4K60 layers at 60 fps |
| S0.7 Scrubbing | Keyframe pictures while dragging, exact frames at rest, a frame cache | 40 updates a second, UI frames under 13 ms with the GPU awake |
| S0.8 Streaming export | The same compositor into an MP4 streamed to disk | 30 minutes of 1080p30 in 133 s; preview and export frames byte-identical |
| S0.9 Benchmarks | A headless benchmark of every engine target, an on-page HUD | See `docs/decisions/0001-engine.md` |

## Run it

You need Node.js 22 or later and pnpm 10 (`corepack enable` installs the pinned version), and
Chrome or Edge on a desktop. Safari and Firefox are not supported yet.

```sh
pnpm install
pnpm dev
```

Then open the engine test pages:

- http://localhost:5173/ for a check of the browser features the engine needs
- http://localhost:5173/preview.html to play a clip through the render worker
- http://localhost:5173/decode.html for the decoder measurements
- http://localhost:5173/storage.html to create and edit projects in browser storage or a disk folder

The application itself (home screen and editor frame) runs separately:

```sh
pnpm dev:editor
```

and opens at http://localhost:5180/.

Choose a video file with the file picker, or generate synthetic test media with timecode
burned in (needs ffmpeg) and pick it from the list:

```sh
node scripts/make-test-media.mjs
```

Other commands: `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm build`, and `pnpm bench`, which
runs the engine benchmark headless in Edge on this machine's GPU and writes JSON to
`bench-results/` (needs the test media). `pnpm test:storage`, `pnpm test:editor` and `pnpm test:media` run the
project-storage scenarios, the app-shell checks and the media-bin scenarios headless in Edge
(`--browser chrome` for Chrome); `pnpm test:media --big` also times a 13 GB import of the test
media.

## Repository layout

```
apps/editor/         the application: home screen and editor
apps/spike/          test pages for the engine spike
packages/media/      decode worker: demux, decode, exact seek; probing for import
packages/engine/     render worker: WebGL2 upload, presentation, playback clock
packages/audio/      audio decode worker, AudioWorklet playback, the audio clock
packages/ui/         design system: tokens, component styles, React base components
packages/core/       the project model: time, schema, commands, undo, timeline edits
packages/storage/    projects as folders: autosave, backups, one writer per project, media files
docs/design-system/  interface rules and a live preview page
docs/decisions/      decision records
scripts/             test media generation, benchmark, storage scenarios
```

## Built with

TypeScript, Vite, [mediabunny](https://github.com/Vanilagy/mediabunny) over WebCodecs, and
[three.js](https://threejs.org) on WebGL2.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) first. Commits are signed off
under the Developer Certificate of Origin.

## Licence

[Apache License 2.0](LICENSE).

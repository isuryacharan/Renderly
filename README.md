<p align="center">
  <img src="docs/images/renderly-icon.svg" alt="" width="88" height="88">
</p>

<h1 align="center">Renderly</h1>

<p align="center">
  A free, open-source video editor that runs entirely in your browser.<br>
  No install, no account, no uploads: your media and projects stay on your device.
</p>

<p align="center">
  <a href="https://renderly-web.netlify.app/app/"><strong>Open the editor</strong></a> ·
  <a href="https://renderly-web.netlify.app">Website</a> ·
  <a href="https://isuryacharan.github.io/renderly-packs/">Pack store</a> ·
  <a href="docs/guide/README.md">User guide</a> ·
  <a href="docs/packs/authoring.md">Make a pack</a>
</p>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/editor-light.webp">
  <img src="docs/images/editor-dark.webp" alt="The Renderly editor: a media library on the left, a viewer showing a title over a colourful gradient, the inspector with the title's font settings, and a timeline with four clips joined by crossfades, two titles and a music track with its waveform.">
</picture>

Renderly aims for native-class editing in a browser tab: multi-GB 4K60 sources, long timelines
and frame-exact export, with no server. Effects, transitions, caption styles and text animations
are **packs**, made by the community and shared through a free store.

Chrome and Edge on a desktop computer get every feature. Safari and Firefox are best-effort:
Renderly checks what the browser can do and falls back where it can.

## What it does

- **Timeline**: a magnetic main track, free tracks above and below, ripple and insert edits,
  trims, splits, markers, in and out marks, copy and paste, colour labels, and a full undo
  history. Video clips always show thumbnails and audio clips always show waveforms.
- **Playback**: 4K60 on the GPU, on an audio clock, with smooth scrubbing. The preview lowers its
  own quality on slower machines; exports stay at full quality.
- **Motion and compositing**: keyframes with easing curves on every property, transform, crop,
  blend modes, masks, chroma key, speed ramps and freeze frames.
- **Colour**: exposure, white balance, tone and saturation controls, `.cube` LUTs and adjustment
  layers.
- **Audio**: mixing with volume and pan keys, fades and crossfades, meters, solo, and
  pitch-preserving speed changes. Any sample rate from 8 to 192 kHz.
- **Text**: titles in 1,900+ font families with strokes, shadows, glows and boxes, animated by
  character, word or line; right-to-left and complex scripts shaped properly.
- **Captions**: generated on your device by an open speech model, edited word by word, styled
  with animated caption looks, and exported as SRT or WebVTT.
- **Effects and transitions**: a library with live previews on your own clip, from the built-in
  packs and the store.
- **Export**: MP4, MOV, WebM, MKV, GIF, WAV and Ogg, streamed straight to disk; the export draws
  exactly the frames the preview shows.
- **Projects**: kept in the browser or in a folder on your disk, saved as you work, with
  backups. It installs as an app and works offline.

## Packs and the store

A pack is a folder: a `pack.json`, one file per item (effect, transition, LUT, caption style,
text animation, sticker, preset), GLSL shaders and assets. Every effect is a pure function of
time, so preview and export always agree and any frame can be rendered on its own. Third-party
code never gets the GPU context, the page, the network or storage.

- [Authoring guide](docs/packs/authoring.md): start from a template with the `renderly-pack`
  command-line tool, watch it change as you save in Pack Studio inside the editor, then validate
  and build it.
- [Pack format](docs/packs/format.md) and [parameter expressions](docs/packs/expressions.md).
- [The pack registry](https://github.com/isuryacharan/renderly-packs): submit a pack by pull
  request. Automated checks compile it, test that it is deterministic, time it on a GPU and
  render previews, and the store's index is signed.

## Privacy

Media, projects and transcripts never leave your device. The network is used only for the app
itself, the pack store, fonts you choose and, if you agree, a speech model. The editor sends
anonymous crash reports and counts of the tools you use only if you turn on diagnostics; it asks
once, and lets you read the next report exactly as it would be sent
([decision record](docs/decisions/0024-diagnostics.md)).

## Run it locally

You need Node.js 22 or later, pnpm 10 (`corepack enable` installs the pinned version), and Chrome
or Edge on a desktop.

```sh
pnpm install
pnpm dev:editor
```

The editor opens at http://localhost:5180/. `pnpm dev` starts the engine's test pages from
milestone 0 at http://localhost:5173/.

### Checks

| Command | What it runs |
|---|---|
| `pnpm typecheck`, `pnpm lint`, `pnpm test` | Types, lint and unit tests (Vitest) |
| `pnpm test:app`, `test:editor`, `test:timeline`, `test:export`, `test:media`, `test:storage` | Browser scenarios, headless in Edge (`--browser chrome` for Chrome) |
| `pnpm test:golden` | Golden frames: the GPU compositor against a CPU reference renderer |
| `pnpm test:text`, `test:ai`, `test:scripted`, `test:gpu`, `test:lowspec` | Text, speech, scripted packs, GPU loss and low-spec machines |
| `pnpm bench` | The engine benchmark on this machine's GPU (needs `node scripts/make-test-media.mjs` and ffmpeg) |
| `pnpm verify` | Everything CI runs and the browser suites it leaves out; `--changed` for the suites a branch can affect |
| `pnpm pack:cli` | The `renderly-pack` tool: `new`, `validate`, `preview`, `build`, `check` |

## Repository layout

```
apps/editor/         the application: home screen, editor, pack store
apps/store-site/     the web store, generated from a store's index
apps/spike/          the engine's test pages from milestone 0
packages/core/       the project model: time in flicks, schema, typed commands, undo
packages/engine/     render worker: WebGL2 compositor, playback clock, export
packages/media/      decode workers: byte-range reads, exact seek, import probing
packages/audio/      audio decode, the AudioWorklet mix, resampling and time stretching
packages/storage/    projects as folders: autosave, backups, one writer across tabs
packages/text/       text engine: HarfBuzz shaping, bidi, line breaking, glyph atlases
packages/fonts/      the font catalogue and font files loaded on demand
packages/ai/         on-device speech recognition with word timings
packages/packs/      the pack format, its validator and the expression language
packages/cli/        renderly-pack, the pack tool for authors and the registry
packages/ui/         the design system: tokens, component styles, React components
packs/builtin/       the app's own packs: effects, transitions, text, captions, stickers
registry/            the pack registry, laid out as its own repository
docs/                the user guide, architecture notes, decision records, the design
                     system, the pack format, the schema
```

Read [AGENTS.md](AGENTS.md) for the rules every change follows, such as one typed command API
for every edit and a core with no UI.

## Status

Renderly is in active development. Milestones M0 (engine) to M4 (text and captions) are built,
and the 1.0 release is next. After it: deeper colour and audio, acceleration (proxies), on-device
AI tools and scripted packs, and an optional hosted service. Project files may still change format between versions; every change comes with an
upgrade.

The engine's measurements (4K60 with no dropped frames, exact seek, preview and export
byte-identical, and more) are in [decision record 0001](docs/decisions/0001-engine.md).

## Built with

TypeScript, React and Vite; [mediabunny](https://github.com/Vanilagy/mediabunny) over WebCodecs;
[three.js](https://threejs.org) on WebGL2; [HarfBuzz](https://harfbuzz.github.io) for text;
[Whisper](https://github.com/openai/whisper) through
[Transformers.js](https://github.com/huggingface/transformers.js) for captions;
[QuickJS](https://github.com/justjake/quickjs-emscripten) for scripted packs; Zod and Immer for
the project model; Geist fonts and Tabler icons. See [NOTICE](NOTICE) for credits.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) first. Commits are signed off
under the Developer Certificate of Origin.
[docs/architecture/](docs/architecture/README.md) explains how the code is put together, with
step-by-step guides to adding a command and a component.

## Licence

[Apache License 2.0](LICENSE).

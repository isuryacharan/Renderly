# Decision records

One file per decision that settles a design question: what was decided, why, and what it costs.
Records are numbered in order (`0001-engine.md`, `0002-…`) and never renumbered.

To add one, copy [template.md](template.md) to the next number and fill it in. Add a one-line
summary to the Decisions table in [MEMORY.md](../../MEMORY.md) in the same change.

A record that is replaced is not deleted. Set its status to "Superseded by NNNN" and link the new
record.

| # | Decision | Status |
|---|---|---|
| [0001](0001-engine.md) | The WebCodecs engine: go | Accepted |
| [0002](0002-speed.md) | Speed: an exact time map and our own time-stretch | Accepted |
| [0003](0003-pack-runtime.md) | The declarative pack runtime: where effects run, and `builtin.color` | Proposed |
| [0004](0004-resampling.md) | Resampling: our own band-limited interpolator in the decode worker | Proposed |
| [0005](0005-packs-on-demand.md) | Packs on demand: a catalogue index, archives fetched when used, animated previews | Proposed |
| [0006](0006-pack-cli.md) | The pack CLI runs the workspace's TypeScript through Node, with no build step | Proposed |
| [0007](0007-stores.md) | Stores: one index for the app and the web, a configurable store, offline from a kept copy | Proposed |
| [0008](0008-scripted-sandbox.md) | Scripted packs run in QuickJS inside the render worker | Proposed |
| [0009](0009-item-types.md) | More item types: sticker clips, a Lottie subset drawn by our own code, presets as plain data | Proposed |
| [0010](0010-registry.md) | The pack registry: checks run by `renderly-pack`, an additive publish, an Ed25519-signed index | Proposed |
| [0011](0011-pack-studio.md) | Pack Studio: a session-only developer mode on the real compositor | Proposed |
| [0012](0012-text-engine.md) | Text engine: HarfBuzz shaping, our own layout, bitmap and distance-field glyph atlases | Proposed |
| [0013](0013-fonts.md) | Fonts: a catalogue snapshot, WOFF2 decoded to sfnt per script, saved in the project | Proposed |
| [0014](0014-text-model.md) | The text model: style runs, keyed styles that win over runs, staggered animators | Proposed |
| [0015](0015-captions.md) | Captions: word-timed caption clips that follow their source | Proposed |
| [0016](0016-speech-recognition.md) | Speech recognition: Whisper through Transformers.js on device, models downloaded on consent | Proposed |
| [0017](0017-text-editing.md) | Text editing on the viewer: a gesture per session, visual arrow keys, a hidden field | Proposed |
| [0018](0018-text-rendering.md) | Text rendering: distance-field passes placed in the frame, drawn the same on the CPU | Proposed |
| [0019](0019-text-items.md) | Text items from packs: delivered by item key, a starter pack, colour emoji from the browser | Proposed |
| [0020](0020-caption-styles.md) | Caption styles: text items by key, pages drawn as text layers | Proposed |
| [0021](0021-gpu-resilience.md) | GPU resilience: canvases redrawn after a reset, losses reported, exports fail cleanly, home without WebGL 2 | Proposed |
| [0022](0022-low-spec-budgets-and-recovery.md) | Low-spec budgets and recovery: one device profile, supervised workers | Proposed |
| [0023](0023-project-covers.md) | Project covers: one export-path frame, kept in the cache, named in the meta file | Proposed |
| [0024](0024-diagnostics.md) | Opt-in diagnostics: anonymous crash reports and action counts, sent only when turned on | Accepted |
| [0025](0025-interface-scale.md) | Interface scale: CSS zoom on the root, canvases sized and hit through their zoom | Accepted |
| [0026](0026-browser-coverage.md) | Browser coverage: probe each feature, gate it with what happens instead | Accepted |
| [0027](0027-user-guide.md) | User guide: Markdown in the repository, linked on GitHub by default | Accepted |
| [0028](0028-performance-and-stability.md) | Performance and stability checks: benchmark alerts, soak, leak and crash-recovery tests | Accepted |
| [0029](0029-hosting-headers.md) | Hosting headers: a strict content security policy written by the build | Accepted |
| [0030](0030-releases-and-updates.md) | Releases and updates: SemVer tags, a release workflow with rollback, updates that wait | Accepted |
| [0031](0031-project-format-1.0.md) | Project format 1.0 is schema version 18 | Accepted |
| [0032](0032-launch-content.md) | Launch content: generated filters, the remaining POC transitions, built-in items never changed in place | Accepted |
| [0033](0033-matrix-layer-transform.md) | Matrix layer transform: one 3 × 3 matrix places every layer | Accepted |
| [0034](0034-key-behaviours-and-record-mode.md) | Key behaviours and record mode | Accepted |
| [0035](0035-layout-tools.md) | Layout tools: boxes people see, guides as fractions, snapping in screen pixels, clip markers on source time | Accepted |
| [0036](0036-colour-depth.md) | Colour depth: curves, HSL bands and colour wheels, their place in the grade order | Accepted |
| [0037](0037-graph-editor.md) | Graph editor: a view of the stored curves, and pairs keyed per axis | Accepted |
| [0038](0038-motion-paths.md) | Motion paths: spatial tangents on pair keys, auto-orient | Accepted |
| [0039](0039-motion-blur.md) | Motion blur on transforms: sample counts and where samples are averaged | Accepted |
| [0040](0040-scopes.md) | Scopes on the GPU in the render worker | Accepted |
| [0041](0041-compound-clips.md) | Compound clips: inlined layers, footprint intermediates, one decoder budget | Accepted |
| [0042](0042-clip-references.md) | Clip references: parents, nulls and track mattes over clip lifetimes | Accepted |
| [0043](0043-camera-layer.md) | Camera layer: a view matrix folded into the layers below | Accepted |
| [0044](0044-property-links.md) | Property links: expressions over bound variables, evaluated in core | Accepted |
| [0045](0045-many-layer-compositor.md) | Many layers: drawing only what a layer covers | Accepted |
| [0046](0046-loudness.md) | Loudness: measurement, normalisation as stored gain, the live readout | Accepted |
| [0047](0047-audio-effect-chains.md) | Audio effect chains: equaliser, compressor and limiter on clips, tracks and the master | Accepted |
| [0048](0048-proxies.md) | Proxies: all-intra H.264 copies the preview plays, never export | Accepted |
| [0049](0049-analysis-cache.md) | Analysis cache: one keyed store for model outputs and detections | Accepted |
| [0050](0050-voice-over-and-beats.md) | Voice-over recording and beat detection | Accepted |
| [0051](0051-parallel-export.md) | Parallel export: chunks on several workers when the encoder is slow, one pass otherwise | Accepted (for the owner) |
| [0052](0052-reverse-and-optical-flow.md) | Reverse, smooth slow motion and footage motion blur | Accepted (for the owner) |
| [0054](0054-keyframes-from-a-sound.md) | Keyframes from a sound: its level or its beats, baked once | Accepted (for the owner) |
| [0056](0056-time-remap.md) | Time remap: keyed source time, evaluated as stretches that run one way | Accepted (for the owner) |
| [0055](0055-prerender.md) | Prerendered ranges: parts too heavy to play live, rendered ahead for playback only | Accepted (for the owner) |
| [0060](0060-transcript-editing.md) | Transcript editing: derived from the kept words, deletes time from the whole sequence, cuts where it is quiet | Accepted (for the owner) |
| [0062](0062-automation-and-shadow-sequences.md) | Automation interface through a folder, its threat model, and shadow sequences | Accepted (for the owner) |
| [0063](0063-project-archive.md) | A project as one file: a streamed zip with a checked list | Accepted (for the owner) |
| [0064](0064-images-as-media.md) | Images as media: stills and animations, one drawing path, decoded once within the GPU budget | Accepted (for the owner) |
| [0053](0053-noise-reduction-and-ducking.md) | Noise reduction with a learned, stored profile; ducking under detected speech | Accepted (for the owner) |
| [0059](0059-person-masks-and-ai-inputs.md) | Person masks, cut-outs and the AI inputs of effects | Accepted (for the owner) |
| [0061](0061-generators.md) | Generators | Accepted (for the owner) |
| [0057](0057-shape-rasterisation.md) | Shape rasterisation: signed-area coverage on the GPU | Accepted (for the owner) |
| [0058](0058-shape-model.md) | Shape clips and their model | Accepted (for the owner) |

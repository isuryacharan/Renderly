# Tier-1 checklist (release slice R.1)

Every tier-1 row of the feature list (spec §9.1-§9.10), with what covers it. Status:
**done** (built and tested), **partial** (part of the row is missing; the missing part is named),
**missing**. Row names are shortened; the spec has the full wording.

Made 2026-12-10 from `main` at 06465be. Covering slices and tests are named as in `MEMORY.md`.

## 9.1 Editing and timeline

| Row | Status | Covered by |
|---|---|---|
| Unlimited tracks; lock, hide, mute, solo; adjustable height | done | S1.7, S2.4 (solo), S2.9 (heights); `test:timeline` |
| Move, trim, split, delete, ripple; overwrite and insert; snapping | done | S1.3, S1.7, S2.9; timeline fuzz test |
| Magnetic main track, toggleable | done | Main track (2026-11-29); `test:timeline` |
| Selection and blade tools; box select with auto-scroll; **select forward/backward** | partial | S1.7, S1.9. Missing: select forward / backward from the playhead |
| Delete left/right of playhead; close gap; rejoin | done | S2.9 (`clip.deleteSide`, `clip.join`), S1.3 (`track.closeGap`) |
| Linked audio and video, link toggle, detach audio | done | S2.4 |
| Copy, cut, paste; duplicate; paste attributes | done | S2.9 |
| Markers with colours and notes; clip colour labels | done | S2.9 |
| Undo and redo with a visible history list | done | S1.2, S2.9 (history panel) |
| Freeze frame; mirror, rotate, crop | done | S2.3, S2.1 |

## 9.2 Viewer, transform and compositing

| Row | Status | Covered by |
|---|---|---|
| Play, pause, frame step, J/K/L, loop, jump between cuts and markers | done | S1.8, S1.9, S2.9 |
| Viewer zoom and pan, fit, **full screen**, safe areas, grid, snapping guides | partial | S1.8, S2.1 (`viewer/overlay.ts`). Missing: full screen |
| On-canvas transform: move, scale, rotate, anchor, flip, crop | done | S2.1, S2.3 |
| Opacity; blend modes | done | S2.3; golden frames |
| Canvas: aspect ratio, background colour, blur fill **or image** | partial | S2.3. Missing: image background |
| Preview quality (full, 1/2, 1/4) | done | S2.11. The proxy toggle moved to tier 2 (owner, 2026-12-10) |
| Export current frame as an image | done | S2.8 (`export.frame`) |
| Keyframes on every numeric property; linear, auto, Bézier, hold | done | S2.2; property tests |
| Ease presets from the keyframe menu; group keyframes | done | S2.2, S3.10 (curve presets) |
| Masks: rectangle, ellipse, linear, mirror, **shape, text**; feather, expand, invert; **stroke and shadow** | partial | S2.7, circle (2026-11-30). Missing: shape and text masks, mask stroke and shadow |
| Chroma key with eyedropper, spill, matte smoothing | done | S2.7 |

## 9.3 Speed

| Row | Status | Covered by |
|---|---|---|
| Constant speed with pitch-preserved audio | done | S2.5 |
| Speed curves with presets and a point editor | done | S2.5 |

## 9.4 Colour

| Row | Status | Covered by |
|---|---|---|
| Basic adjust in one pass (fourteen controls) | done | S2.6; golden frames |
| LUT filters with intensity; import `.cube` | done | S2.6, library LUTs tab (2026-11-30) |
| Adjustment layers on effect tracks | done | S2.6, S3.2 |
| Save and apply adjustment presets; apply to all | done | S2.6 |

## 9.5 Text and captions

| Row | Status | Covered by |
|---|---|---|
| Text layers with the Google Fonts catalogue; search, preview, favourites, recents | done | S4.2 (`fonts/FontPicker.tsx`) |
| Shaping for all scripts, right-to-left, emoji, fallback fonts | done | S4.1; `test:text` |
| Fill, gradient, strokes, shadow, glow, box, spacing, alignment | done | S4.3 |
| Rich text (styled ranges) | done | S4.3, S4.4 |
| Editing text on the viewer with a cursor and selection | done | S4.4 |
| In, out and loop text animations from packs | done | S4.5 (`builtin.text`) |
| Word-timed captions (word, line, page) | done | S4.6 |
| Auto-captions on device; language selection | done | S4.7; M4 exit |
| Animated caption styles by selector | done | S4.8 (`builtin.captions`) |
| Caption editor: fix, retime, split, merge, re-paginate | done | S4.6 (`captions/CaptionEditor.tsx`) |
| Import and export SRT, VTT, ASS; **burn in or sidecar** | partial | S4.6, S4.8. Missing: an export choice to leave captions out of the picture (they are always burned in; a sidecar can be added) |

## 9.6 Effects, transitions, stickers

| Row | Status | Covered by |
|---|---|---|
| Effect library on clips and adjustment layers; stackable; keyframable | done | S3.2, S3.4 |
| Transition library; default duration; overlap or at-cut; apply to all | done | S3.3 |
| Hover preview on your own footage | done | S3.4 |
| Launch content: 12 POC effects and **16 POC transitions**, starter filters, caption styles, text animations | partial | S3.4 (15 effects), S3.3 (8 POC transitions ported plus 4 basics), S4.5, S4.8. Missing: cube, feathers, mosaic, page curl and pixel sort; shatter, particles and smoke exist as scripted items (S3.9) but are not in the library. Overlaps R.5 |
| Stickers: images, animated images, Lottie | done | S3.10. Alpha-video stickers moved to tier 2 (owner, 2026-12-10) |
| Clip animation presets (in, out, combo) | done | S3.10 (`builtin.presets`, `inspector/AnimationSection.tsx`) |

## 9.7 Audio

| Row | Status | Covered by |
|---|---|---|
| Mixing, clip gain, volume keys, fades with curves, crossfades | done | S2.4 |
| Waveforms; meters; mute and solo | done | S2.4 |
| Pan and channel mapping; stream choice | done | S2.4 (`inspector/AudioSection.tsx`) |

## 9.8 On-device AI

| Row | Status | Covered by |
|---|---|---|
| Auto-captions with word timestamps | done | S4.7 |

## 9.9 Export

| Row | Status | Covered by |
|---|---|---|
| MP4 and WebM; H.264, HEVC, VP9, AV1 as available; AAC and Opus | done | S2.8 (HEVC and AV1 offered by probing; only H.264 exported in the checks) |
| Up to 4K (8K where allowed); 23.976-60 fps with NTSC; bitrate or quality | done | S2.8 |
| **Presets per platform** (YouTube, TikTok, Instagram, Shorts) | missing | S2.8 has shape presets (1080p, 4K, vertical, square, web, master), none named for a platform |
| Export a range; export in the background | done | S2.8, S2.9 (in/out) |
| Audio-only (WAV, AAC, Opus); still frame; GIF | done | S2.8 |
| Captions burned in or as a sidecar file | partial | See 9.5: no way to leave them out of the picture |

## 9.10 Application

| Row | Status | Covered by |
|---|---|---|
| Home: covers and durations, **search**, duplicate, delete, recycle bin, **restore from backup** | partial | S1.5, covers (2026-12-06). Missing: search; restoring a backup from the interface (`packages/storage/src/backups.ts` lists and reads them, nothing in the editor uses it) |
| Resizable panels; layout presets (Edit, Colour, Vertical, **Captions**); saved layouts | partial | S1.5, S2.10. Missing: a Captions preset. Docking moved to tier 2 (owner, 2026-12-10) |
| Inspector property row; section reset; apply to all | done | S2.1, S2.6 |
| Multi-selection inspector with mixed values | done | S2.1 onward |
| Remappable shortcuts with conflicts; preset keymaps | done | S2.10 (presets Default, Left hand, Compact) |
| Command palette | done | S2.10 |
| Trackpad and wheel told apart; pinch zoom; **configurable modifiers** | partial | S1.7. Missing: a setting for the zoom and scroll modifiers |
| Light and dark themes; **interface scale** | partial | S1.5. Missing: interface scale |
| Installable PWA; offline | done | S2.11 |
| First-run tour; generated cheat sheet | done | S2.11, S2.10 |
| Performance HUD | done | S2.11 |
| Localisation framework | done | S2.11 |
| Accessibility: keyboard reach, labels, reduced motion | done | S2.11; `test:app` accessibility (reduced motion in `base.css` and `app.css`) |

## Gaps to build or re-tier

| # | Gap | Size | Proposal |
|---|---|---|---|
| G1 | Select forward / backward from the playhead | S | Build |
| G2 | Viewer full screen | S | Build |
| G3 | Image background for the canvas | S-M | Build (needs a still image as media or a picked file) |
| G4 | Proxy toggle | L | Re-tiered to 2 (owner, 2026-12-10) |
| G5 | Shape and text masks; mask stroke and shadow | M-L | Build shape and text masks; stroke and shadow with them |
| G6 | Export: leave captions out of the picture (sidecar only) | S | Build |
| G7 | Five POC transitions; three scripted ones in the library | M | Move to R.5 (launch content) |
| G8 | Alpha-video stickers | M | Re-tiered to 2 (owner, 2026-12-10) |
| G9 | Platform export presets | S | Build |
| G10 | Home search; restore from backup | S | Build |
| G11 | Captions layout preset | S | Build (docking re-tiered to 2, owner, 2026-12-10) |
| G12 | Configurable wheel modifiers | S | Build |
| G13 | Interface scale | M | Build |

The owner accepted the three re-tiers on 2026-12-10 and the spec's feature list was changed to match.

## Build split

| Agent | Gaps |
|---|---|
| Timeline and viewer | G1, G2, G12 |
| Export and home | G6, G9, G10, G11 |
| Rendering | G3, G5, G13 |

## Manual checks for the owner

- G2: press F with the viewer focused, then Escape: the viewer leaves full screen and the layout
  is as before. Headless browsers never pass Escape to their own full-screen handling, so the
  browser scenario leaves with the "Leave full screen" button instead. **Passed** (owner,
  2026-12-10, on `main` after pull request #53).

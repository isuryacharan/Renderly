# 0005. Packs on demand: a catalogue index, archives fetched when used, animated previews

- Status: Proposed
- Date: 2026-11-30
- Slice: owner's change requests of 2026-11-30, items 2 and 11

## Context

Until now every built-in and example pack was bundled into the page (`import.meta.glob` with
`eager: true` in the effect and transition libraries), so the page grew with every pack, and the
library's thumbnails were rendered in the browser on a procedural picture. The owner asked that
page load stay the same however big the catalogue grows, that a pack's files be fetched only when
it is used and then kept in the browser's pack cache (S3.5), and that library previews be
animated and made on licence-free footage when an item is created. Content-hash pinning must stay
intact: a fetched copy that does not hash to its pin is refused.

## Decision

1. **One index, one archive per pack.** A Vite plugin (`apps/editor/packs/plugin.ts`) builds
   `packs/index.json` with `buildCatalogue` (`packages/packs/src/catalogue.ts`): every pack (id,
   version, content hash, archive name and size) and every item (kind, name, category, tags, and
   for transitions the default length, placement and easing), plus a still and an animated
   preview when there are files for them. Each pack's files are one zip (`<id>@<version>.zip`,
   written by our own `writeZip`, read by the existing zip reader). The dev server builds them on
   request; production builds emit them. One archive per pack instead of one request per file
   (`builtin.effects` has 31 files): the pack is the unit that is hashed and pinned anyway.
2. **The app's server is a pack shelf.** `Catalogue` (`apps/editor/src/effects/catalogue.ts`)
   loads a pack through `resolvePack` with the index's hash as the pin, trying this browser's
   pack cache and then the server; a copy that does not hash to the pin is refused from either
   (and a refused cache copy is replaced by the server's). A pack is fetched once however many
   ask; a failure is not remembered, so asking again tries again. `ProjectPacks` also tries the
   app's shelf for pinned packs (between the cache and the store), so a project pinning an
   example pack opens in a browser that never had it.
3. **What triggers a fetch.** The open project using an item (its effects and transitions name
   `builtin.*` packs, which are never pinned; `ProjectPacks` asks for them), and hovering a tile
   (the live preview on the clip needs the item). Applying needs only the index: `effect.add` and
   `transition.add` are dispatched from the index entry, and the project using the item is what
   fetches its pack. Opening the library fetches stills only (`loading="lazy"`).
4. **Offline.** The service worker installs the index but no archive or preview, and keeps those
   it serves once fetched. The page also keeps the last index it read in Cache Storage
   (`renderly-pack-index`), so without a worker (or with an old one) the library still lists
   items and packs already in the pack cache load.
5. **Previews are VP9 WebM, stills WebP.** `scripts/make-pack-previews.mjs` drives
   `apps/spike/previews.html`, which renders each item with `StillRenderer` (the compositor and
   pack runtime of golden frames and export) over the footage in `packs/previews/footage/`:
   2.5 s at 320 × 180 and 24 fps (effects over one clip, transitions 0.5 s + 1.5 s + 0.5 s
   between two), encoded with mediabunny at its low quality target (re-encoded at 180 kbit/s past
   100 KB), and a 192 × 108 WebP still. Measured on three items, the WebM is 5 to 9 times smaller
   than an animated WebP of the same frames and 45 to 70 times smaller than a GIF (noir: 14.6 KB
   WebM, 124 KB WebP, 853 KB GIF). A tile fetches its preview when hovered or focused, once, and
   keeps it in Cache Storage (`renderly-pack-previews`); it plays over the still, never in its
   place, so a click that starts on the still ends on it. Previews and stills live outside the
   packs (`packs/previews/items/<id>@<version>/`), so a shipped pack version never changes.
6. **Footage.** Five 4-second clips from Pixabay under the Pixabay Content License (the owner's
   narrow exception in AGENTS.md), cut and scaled with ffmpeg once, credited in
   `packs/previews/CREDITS.md` and NOTICE.

## Consequences

- The main bundle no longer carries pack text: 1,080,923 → 993,477 bytes (325,302 → 300,362
  gzipped); the page fetches the 14.8 KB index (3.2 KB gzipped) instead. Each new pack adds about
  0.5 KB per item to the index and nothing to the bundle.
- The first use of a pack in a browser waits for one small request (18 KB for `builtin.effects`).
  Until it arrives the clip draws without the effect (as a missing one does) and the inspector
  lists the item by name only.
- Hovering an item fetches its pack, so hovering through a store-sized catalogue would fetch
  many packs; the store (S3.8) should keep live hover previews to installed packs.
- Filters (LUT packs) are listed in the LUTs tab from the index, with a still and preview of the
  LUT over the footage (.cube filters; a PNG filter keeps the engine thumbnail). Applying one
  fetches its pack first, then writes the table into the project and applies it in one undo step.
  Once a project has LUTs, the catalogue's filter packs are fetched so a project LUT applied from
  one is listed as that filter.
- Transitions use the index stills and hover previews too; engine thumbnails remain for items
  without a still (packs added by hand, project LUTs).
- Without a service worker (the dev server), stills are not available offline.

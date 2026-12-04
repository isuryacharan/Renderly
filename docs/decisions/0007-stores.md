# 0007. Stores: one index for the app and the web, a configurable store, offline from a kept copy

- Status: Proposed
- Date: 2026-12-04
- Slice: S3.8 (stores), built before S3.7 (registry and pipeline)

## Context

S3.8 needs an in-app store (browse, search, a pack page, install, update, uninstall, the installed
list, "used in this project"), store items in the library, sideloading marked as unreviewed, an
attributions panel and a static web store with an "Open in Renderly" link. The registry that
publishes packs (S3.7) is not built, its hosting is not decided (open question 2) and its
governance is open (question 7). The app already has a pack index of its own (decision 0005), a
pack cache in OPFS shared by every project, content-hash pins, and shelves that refuse any copy
whose files do not hash to its pin (S3.5). The owner was away; these choices were made for them.

## Options

- **Index format.** A new store format, or the app's `renderly-pack-index` with optional fields.
  A new format would duplicate the reader, the archive layout and the hash checks; optional
  fields keep one reader and let an older index still read.
- **Where the store is.** A fixed URL (not decided), a setting in the app's interface (an open
  door to any server), or one build-time setting.
- **Offline.** Rely on the service worker (same origin only, and the store is another origin), or
  keep the last index in the page's Cache Storage, as the app's own index already is.
- **Update.** Keep every installed version side by side, or replace the older ones.

## Decision

1. **One index format, extended additively.** A store publishes `index.json` in the existing
   `renderly-pack-index` format (version 1). Pack entries gain optional `description`, `author`
   (`name`, `url`), `license`, `attribution`, `homepage`, `categories`, `tags`, `published` (ISO
   date) and `yanked` with `yankedReason`; item entries gain optional `license` and
   `attribution`. Unknown fields are dropped when read, never refused, so S3.7 can add more.
   `buildCatalogue(sources, media, { fields: true, extra })` fills the store fields from each
   pack's `pack.json` and items (the app's own index leaves them out and is unchanged). Several
   versions of a pack are several entries with the same id; the app groups them
   (`storePacks`) and offers the newest one not yanked.
2. **Verification hook for S3.7.** The app reads the index bytes through
   `verifyIndex(bytes, signature)` (`packages/packs/src/store.ts`), which accepts every index
   until the registry signs them; S3.7 publishes the detached signature as `index.json.sig`
   (`STORE_SIGNATURE`) and implements the check there. Archives are checked as every copy is:
   installing goes through `resolvePack` with the index's content hash as the pin, so a copy that
   does not hash to it is refused and nothing is kept.
3. **One setting for the store's address.** `VITE_RENDERLY_STORE_URL` at build time (the folder
   holding `index.json`); none by default, and then the store says it is not available and the
   app asks the network nothing (privacy: network use is the app and the store only).
   Development builds also take `?store=<url>` on the page, so browser checks can point the app at
   a store they serve; production builds ignore it, so a link cannot send the app elsewhere.
4. **Offline from a kept index.** The last index read is kept in Cache Storage
   (`renderly-store-index`, by URL). When the store cannot be reached, the store lists that copy
   with a banner saying so, installed packs (in the OPFS cache) keep working, and installing waits
   for the network. The service worker is not involved: the store is another origin.
5. **Install, update, uninstall.** Installing keeps the pack in the OPFS pack cache (S3.5's
   layout) and adds its effects, transitions and LUTs to the libraries; it changes no clip.
   Updating installs the newer version and removes older ones from the cache: a project pinning
   an older version has its own copy in its folder (S3.5 copies every pack a project uses), so it
   keeps rendering, and "Update this clip" stays the explicit step. Uninstalling removes every
   version from the cache and the effect library; the open project keeps the copy it resolved
   and, after a reload, finds it in its folder. The project's pinned packs also resolve from the
   store when missing everywhere else (shelf order: project, cache, the app, the store).
6. **Unreviewed.** A pack is unreviewed when neither the app's index nor the store's lists that
   exact copy (id, version and content hash): sideloaded packs (a folder through
   `showDirectoryPicker`, or a zip), and anything added by hand. The mark is derived, not stored,
   so a sideloaded copy identical to a store copy counts as reviewed. It shows as **Unreviewed**
   (icon and word) on library tiles and in the store's installed list.
7. **Deep link.** `<app url>#/store/<pack id>` opens the store screen on the pack's page; `#/store`
   opens the list. The web store's "Open in Renderly" uses it with the app URL from
   `RENDERLY_APP_URL` (default a local dev server until hosting is decided).
8. **The web store is generated from the same index.** `apps/store-site` (Vite, no framework: the
   pages are generated HTML using the design system's styles, fonts and icons) writes a home page
   with search, a page per pack, and the store's own files (`index.json`, one archive per version,
   stills and previews), so one static folder is both the web store and the store the app reads.
   It builds from pack folders (`STORE_PACKS`) or from a published store (`STORE_INDEX_DIR`, the
   shape S3.7's publish job will produce). A store host must send CORS and
   `Cross-Origin-Resource-Policy: cross-origin`: the app is cross-origin isolated.
9. **Attributions.** The panel lists what the project's pinned packs ask credit for (CC-BY-4.0, or
   any pack or item with a credit line), from their own files, else the index; then other
   installed packs that ask for credit. "Copy as text" copies the project's lines. The built-in
   preview footage is not listed: it never reaches a person's video (it is credited in NOTICE and
   `packs/previews/CREDITS.md`).

## Consequences

- S3.7 plugs in without changing the app's reader: implement `verifyIndex`, publish
  `index.json` (with the store fields), `index.json.sig`, `<id>@<version>.zip` and
  `previews/<id>@<version>/<item>.webp|.webm`, and set `yanked` to withdraw a version.
- A yanked version is never offered for install or update; projects that pin it still open from
  their folders. Warning those projects is not built yet.
- Uninstalling leaves an uninstalled pack's transitions and LUTs listed until the page reloads
  (effects go at once); the open project is unaffected either way.
- Hover previews on clips need the pack: store items not installed play their animated preview
  only, and become live previews once installed (decision 0005's note).
- Without a store setting, the store screen still sideloads; nothing else changes for builds that
  have no store.

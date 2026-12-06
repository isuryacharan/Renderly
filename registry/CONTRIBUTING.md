# Submitting a pack

> **Draft for the owner's approval.**

## Before you open a pull request

1. Make the pack with `renderly-pack new` and the guide in Renderly's `docs/packs/authoring.md`.
   Try it in the editor's Pack Studio.
2. Run `renderly-pack validate <folder>` until it reports no errors.
3. Choose a pack id you own: reverse-dotted, lowercase, such as `yourname.film-looks`. Ids
   starting with `builtin.` belong to the app.

## The pull request

- Add the pack as `packs/<id>/` (the folder is named after the id). One pack per pull request.
- To publish a new version, change the files in `packs/<id>/` and raise `version` in `pack.json`.
  A published version never changes: a fix is always a new version, and the checks refuse a
  changed pack whose version was already published.
- Sign off your commits (Developer Certificate of Origin): `git commit -s`.

## What the checks do

Every pull request runs these on each pack it changes; a bot comment lists the results and
points to the run's `pack-checks` artifact, which holds the previews.

| Check | Passes when |
|---|---|
| Schema | Renderly's own validator finds no error. |
| Folder | The folder is named after the pack id. |
| Licence | The pack's (and every item's) licence is on the allow-list (`LICENCES.md`). |
| Size limits | The pack is at most 8 MB, each file at most 4 MB, at most 256 files (`registry.json`). |
| No external URLs | No URL anywhere in the pack: shaders, JSON, other files. Packs never reach the network. Only `homepage`, `author.url` and `attribution` in `pack.json` may hold links, for people to read. |
| Version | A new pack, or a version newer than every published one. |
| Shaders compile | Every shader compiles and links in the real renderer. |
| Determinism | Frame N rendered on its own equals frame N after playing from frame 0, byte for byte. |
| Transition endpoints | A transition at 0 shows the outgoing clip and at 1 the incoming one. |
| Frame time | Each item adds at most 4 ms to a 1920×1080 frame on the reference GPU (a separate job on a GPU machine; it says "skipped" elsewhere). |
| Previews | A still and a short animated preview render for every item. |

## After the checks

A maintainer reviews the pack (`REVIEWERS.md`) against the content guidelines. When it is merged,
the publish job puts it on the CDN within minutes; the app's store shows it at its next refresh.

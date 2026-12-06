# 0010. The pack registry: checks, publishing, a signed index

- Status: Proposed (built while the owner was away; hosting and governance are still open
  questions 2 and 7)
- Date: 2026-12-04
- Slice: S3.7 (registry and pipeline)

## Context

Community packs reach people through the store (spec §8.1): a pull request to a registry
repository, automated checks, a maintainer's review, and a publish job that puts the pack on a
CDN, where the app's store (S3.8) and the web store read it. The checks must reject what the
review cannot see (a shader that is not a pure function of time, a pack that reaches the network);
the published files must be impossible to swap without the app noticing; a published version must
never change (AGENTS rule 7).

Nothing could be made public: there is no registry repository, no host and no signing key yet.

## Options

**Where the tooling lives.**
1. Scripts in the registry repository. They would copy, or drift from, the app's validator.
2. Commands of `renderly-pack` (`packages/cli`), which the registry's workflows run from a pinned
   Renderly commit. One validator, one renderer, tests next to the code they test.

**Who knows what is published.**
1. A ledger committed by the publish job into the registry. A bot writing to `main` needs a
   write token and can race with merges.
2. The published index on the CDN, signed. The checks and the publish job read it; nothing is
   written back to the repository.

**Signing.** Ed25519 or ECDSA P-256 through WebCrypto; an embedded signature (needs a canonical
JSON form) or a detached one over the exact bytes.

## Decision

- **Layout.** `registry/` in this repository is laid out as the registry repository will be:
  `packs/<id>/` (the current source of each pack), `registry.json` (CDN address, public keys,
  size limits, frame-time budget), `yanked.json`, README, CONTRIBUTING, CONTENT-GUIDELINES,
  LICENCES, REVIEWERS (drafts for the owner), and its workflows under `registry/.github/workflows/`
  so they do not run here.
- **Tooling** is option 2: `renderly-pack check`, `publish` and `keygen`
  (`packages/cli/src/registry.ts`). The workflows check out Renderly at a pinned commit and never
  run code from a pull request; the pack under review is only read.
- **Checks on a pull request**, for the pack folders changed since the base branch: schema (the
  app's validator), folder named after the id, licence on the allow-list, size limits (8 MB a
  pack, 4 MB a file, 256 files), no external URL in any file (only `homepage`, `author.url` and
  `attribution` in `pack.json` may hold links for people), version rules against the signed
  published index (an `id@version` already published with other files is refused; a new version
  must be newer than every published one), then in headless Edge or Chrome with the real
  compositor (`apps/spike/previews.html`): shaders compile, determinism (frame 13 of an effect, or
  the middle of a transition, rendered by a fresh renderer equals the same frame after rendering
  frames 0 to N with one renderer, byte for byte), transition endpoints (0 is the outgoing clip
  and 1 the incoming, within one 8-bit step), frame time, and previews. Results go to
  `report.json` and `comment.md`, which a separate `workflow_run` workflow posts (it has the
  write permission fork pull requests do not).
- **Frame time** is the median time of a 1920×1080 frame with the item less the median without
  it, read back each time so the GPU has finished, against a 4 ms budget (the same as the
  inspector's "slow" warning). It runs only on a real GPU: on a software renderer (SwiftShader,
  llvmpipe) the step says "skipped: no GPU", never "pass". In the registry it is its own workflow
  on the self-hosted `gpu` runner, started by a maintainer's `run-gpu` label
  (`pull_request_target`: self-hosted runners must not run strangers' workflow changes).
- **Publishing** is `publishCatalogue` (`packages/packs/src/publish.ts`), the one way an index is
  made: the editor's own catalogue (`apps/editor/packs/plugin.ts`, `builtin.*` and the examples),
  the web store's dev build and the registry's publish job all call it. It merges with the
  published index: versions already there are kept as they are, a source whose files differ from
  a published version is refused, only new versions produce archives, and nothing is ever
  deleted. Archives are `<id>@<version>.zip` (content-hashed by the index: `hash` over the files,
  `sha256` over the archive), previews `previews/<id>@<version>/<item>.webp|.webm`, plus
  `index.json`, `search.json` and `index.json.sig`. The publish refuses to overwrite an archive
  with other bytes, refuses to build on a published index whose signature fails, and writes the
  index last. `builtin.*` goes through the same command (`--builtin-packs packs/builtin`).
- **Index format**, extended only additively (S3.8 added the store fields): every version is its
  own `packs` entry; `items` lists the items of each pack's newest version that is not yanked;
  each pack entry gains `sha256` (the archive's own hash, checked before it is unzipped).
- **Search index**: `search.json`, `{ format: "renderly-pack-search", formatVersion: 1, items:
  [{ key, words }] }`, each offered item's lowercased words (name, description, category, tags,
  kind, pack name, author); `searchItems` matches every query word as a prefix.
- **Signing**: Ed25519, a detached signature over the exact bytes of `index.json`, in
  `index.json.sig` as `{ format: "renderly-index-signature", formatVersion: 1, algorithm:
  "Ed25519", keyId, signature }`. The key id is the first 16 hex digits of the SHA-256 of the
  32-byte public key, so keys can be rotated: the app trusts a list. Ed25519 because its
  signatures are deterministic, its keys tiny and it has no parameters to get wrong, and current
  Chrome, Edge, Firefox (129+), Safari (17+) and Node 22 all have it in WebCrypto; a browser
  without it refuses the index (fails closed), it never skips the check.
- **In the app**: `verifyIndex(bytes, signature, keys)` (`packages/packs/src/store.ts`, over
  `verifyIndexSignature` in `signature.ts`) is the store's hook. With any key configured
  (`REGISTRY_PUBLIC_KEYS` in `apps/editor/src/store/config.ts`, or `VITE_RENDERLY_STORE_KEYS` at
  build time; `?store-key=` in development builds), an unsigned index, a signature by another
  key and an index changed after signing are refused, and the store shows why instead of falling
  back to the copy kept from an earlier visit. With no key configured the index is not checked
  (only the archives are), as before the registry has a key. The store's shelf checks an
  archive's `sha256` before unzipping it, then `resolvePack` checks its files against the content
  hash. The app's own catalogue (`packs/index.json`) is not signed: it comes from the app's own
  server, like the app's code.
- **Yank**: a pull request adds `{ id, version, reason, date }` to `yanked.json`; the next publish
  marks that entry `yanked: true` with `yankedReason`. The archive stays on the CDN (projects that
  pin it keep working, and their folders have a copy anyway), the store stops offering it (an
  older version is offered again, its items read back from its archive), and the editor warns a
  project that pins it once per session. Removing the entry un-yanks.

## Consequences

- The checks, the app and the CLI cannot disagree about what a valid pack is: they run the same
  code. Raising the registry's pinned Renderly commit is how a new check reaches it.
- The CDN index is the ledger. Losing the CDN means losing the list of what was published; the
  CDN must keep versions (or backups) of `index.json`. A later hosted service (spec §8.2) can
  overlay data without changing packs or the index format.
- Determinism is checked by rendering, not proven: an item that is only non-deterministic on some
  frames or some GPUs can pass. The check found a real hole while it was built: a pass writing
  `out` is not cleared first, so a shader that `discard`s keeps the previous frame's pixels (the
  `ghost-trails` test pack). The checks reject it; the engine or the validator could close it
  (clear `out`, or refuse `discard`) — left to the lead.
- Writing `index.json` and `index.json.sig` is two uploads: a reader between them sees a signature
  that does not match and refuses the index until the next refresh. A CDN with atomic multi-file
  updates, or versioned index names, would remove that window.
- URLs are refused anywhere but three `pack.json` fields, including in comments: credits name
  their source in words, or go in `attribution`.

## Going live (for the owner)

1. **Repository.** Create the registry repository from `registry/` (move `registry/.github/` to
   its root), set `RENDERLY_REPOSITORY` and pin `RENDERLY_REF` to a commit in its workflows,
   protect `main` (required check "Pack checks", one review, CODEOWNERS for `registry.json` and
   `.github/`), name the reviewers in `REVIEWERS.md`.
2. **Hosting.** Decided by the owner on 2026-12-06: GitHub Pages, from the registry repository's
   `gh-pages` branch (https://isuryacharan.github.io/renderly-packs/), with no domain for now.
   The publish job works in a checkout of that branch and commits only additions (it refuses a
   commit that deletes a file or changes one other than `index.json`, `index.json.sig` and
   `search.json`); old indexes stay in the branch's history. GitHub Pages sends
   `Access-Control-Allow-Origin: *` but cannot send `Cross-Origin-Resource-Policy`, so the app
   reads everything from the store in CORS mode: fetches, and `crossorigin` on the store's
   pictures (the test store sends only the CORS header, so the store checks catch a picture
   loaded otherwise). Any later host must send at least that header. The address is in
   `registry.json` (`cdnBaseUrl`) and goes in the hosted app's `VITE_RENDERLY_STORE_URL`.
3. **Key.** On a trusted machine, from a Renderly checkout: `pnpm pack:cli keygen --out <dir>`.
   Store the private key (`index-signing.private.txt`, PKCS #8 base64) as the secret
   `RENDERLY_INDEX_SIGNING_KEY` of a protected `cdn` environment in the registry repository, keep
   an offline backup, and delete the file. Put the public key (`index-signing.public.txt`) in
   `registry.json` (`publicKeys`) and in `REGISTRY_PUBLIC_KEYS` (apps/editor/src/store/config.ts).
   To rotate: add the new public key to both lists, release the app, switch the secret, then drop
   the old key.
4. **GPU runner.** Register the self-hosted runner labelled `gpu` (the same one the nightly
   benchmark waits for).
5. **First publish.** Run the publish workflow once; with `--builtin-packs` from a Renderly
   release if the app's own packs should also come from the CDN.

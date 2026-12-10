# Security review before 1.0

Reviewed on 2026-12-10 (release slice R.6). Scope: the pack loader (zip reader, validator, the
sandbox boundaries of declarative and scripted packs), the store index's signature checks,
storage permissions, and what the hosted page may load and run. The threat is a file or server
the person did not write: a project folder someone shared, a pack archive, a store index, a link.

Ratings: **high** means a file or link from someone else can change what the app does or reach
the person's data; **medium** means it can deny service, or a weaker configuration removes a
protection; **low** means hardening with little reach today.

**Open high findings: none.**

## Summary

| # | Finding | Rating | State |
|---|---|---|---|
| H1 | A project file could pollute every object's prototype through a field path | High | Fixed, tested |
| M1 | A pack archive could unpack to any size (zip bomb) | Medium | Fixed, tested |
| M2 | A build that named a store but no key accepted any index | Medium | Fixed, tested |
| M3 | No content security policy; two libraries compiled code from text | Medium | Fixed, tested |
| M4 | A signed index can be replayed (an older signed index served again) | Medium | Open |
| L1 | Test-only page parameters work in production builds | Low | Open |
| L2 | Store downloads are read whole before they are checked | Low | Open |
| L3 | The scripted-pack worker prototype runs code from a `data:` URL | Low | Open |
| L4 | A model mirror set by the person is not in the policy | Low | Open (by design) |

## Findings

### H1. Prototype pollution through field paths (fixed)

Keyed values and style overrides are addressed by dotted paths (`style.strokes.0.width`):
`packages/core/src/paths.ts` walked them with `part in node` and wrote the last part. The paths
come from data: a component's `keys` is a record whose keys are any string, so a project file
could carry a key named `style.__proto__.polluted`. Reading such a text (`keyedStyle`,
`baseStyleAt`) wrote into `Object.prototype`, changing every object in the tab, the project store
and the renderer's state included. Measured before the fix: after laying out one crafted text,
`({}).polluted` was 5 and `hasPath({}, "__proto__.toString")` was true.

Fix: `safePath` refuses any path with a `__proto__`, `constructor` or `prototype` part, and paths
walk only an object's own fields (`Object.prototype.hasOwnProperty`). `packages/core/src/
paths.test.ts`: refused names in `setPath`, `getPath` and `hasPath`, inherited fields not walked,
and the crafted text laid out with `Object.prototype` untouched.

### M1. Unbounded unpacking (fixed)

The zip reader (`packages/packs/src/zip.ts`) checked names, methods, CRCs and that an entry does
not inflate past its declared size, but not how many entries there were or how much they add up
to. A 400 KB archive of zeros could ask a tab for gigabytes (the validator's limits apply only
after unpacking). Sideloaded packs and project `packs/` folders reach this reader, so this did not
depend on the store.

Fix: at most 4,096 entries and 128 MB declared in all (`ZIP_LIMITS`), checked from the central
directory before anything is inflated. Tests: a 40 × 4 MB archive of zeros under 400 KB is
refused, a declared size past the limit is refused, 4,097 entries are refused, normal packs pass.

### M2. A store without a trusted key (fixed)

With `VITE_RENDERLY_STORE_URL` set and no `VITE_RENDERLY_STORE_KEYS`, the app accepted the store's
index unsigned (by design for development stores). A production build missing the key would have
installed whatever the store's host served. Fix: the build refuses to run in that state
(`checkStoreKeys`, `apps/editor/pwa/plugin.ts`) unless `RENDERLY_ALLOW_UNSIGNED_STORE=1` says it
is a test store. Unit-tested in `apps/editor/src/hosting.test.ts`.

### M3. No content security policy (fixed)

The hosted app sent cross-origin isolation headers only. Any injected markup or script would have
run with the app's full reach (the person's project folders, their media). Fix: a strict policy
written by the build (decision 0029, `docs/release/hosting.md`): no inline script, no `eval`, only
the origins the build was told about, no plug-ins, no framing, no `<base>`. To pass it, Zod no
longer generates code (`z.config({ jitless: true })` before any schema is built) and the WOFF2
decoder's one `new Function` is rewritten as a closure at build time (`apps/editor/pwa/no-eval.ts`,
tested to decode the same bytes with the `Function` constructor taken away). `pnpm test:release`
uses the production build under the policy and fails on any violation; three forbidden actions are
refused and reported in the same run.

### M4. Index replay (open)

The store index is signed with Ed25519 over its exact bytes and checked against the build's keys
with no fallback (`packages/packs/src/signature.ts`, decision 0010). The signature does not cover
a sequence number or a date, so a host (or anyone able to answer for it) can serve an **older**
signed index. Packs cannot be tampered with this way (every archive is checked against the hash
the signed index gives, and projects pin their own hashes), but the store could be frozen at an
old state, hiding a yank or a fixed version.

Recommended: a `serial` in the index that only grows, refused when lower than the kept copy's,
and an expiry after which the app says the store is out of date. This changes the registry's index
format and its publish job, so it is left for a registry slice.

### L1. Test-only page parameters in production (open)

`?slow-start=`, `?slow-seek=` and `?heartbeat=` exist for the browser checks and are read in
production builds too (`apps/editor/src/viewer/Viewer.tsx`, `packages/engine/src/preview.ts`,
`packages/media/src/supervise.ts`). A crafted link can make a session sluggish or restart workers
often. It cannot reach data. Recommended: read them only when `import.meta.env.DEV` or
`navigator.webdriver` is true (left alone here: `packages/engine` is being changed by another
slice).

### L2. Store downloads read whole (open)

An archive from the store is read into memory with `arrayBuffer()` before its SHA-256 is checked
(`packages/packs/src/store.ts`, `apps/editor/src/store/pack-store.ts`). The index naming it is
signed, and the policy limits where it can come from, so only the store's own host can serve a
large file. Recommended: refuse a body larger than the archive size the index gives.

### L3. The `data:` URL worker prototype (open)

The scripted-pack sandbox has two backends; the default runs QuickJS in the render and export
workers. The other, a prototype kept for comparison (decision 0008, open question 5), starts a
worker from a `data:` URL. The policy (`worker-src 'self'`) now refuses that worker, so the
prototype cannot run in the hosted app. Recommended: remove it when the owner accepts 0008.
Scripted packs are first-party only until M7.

### L4. A person's own model mirror (open, by design)

A person can set another address for speech models. The policy allows only the hosts the build
was told about (`RENDERLY_CSP_CONNECT`); another mirror is refused by the browser. This keeps the
policy strict; a deployment that offers a mirror lists it at build time.

## Reviewed without findings

- **Zip reader** (`zip.ts`): refuses encryption, ZIP64, unknown methods, names that are absolute,
  contain `..`, backslashes or drive letters, repeated names; checks every CRC and that inflation
  stops at the declared size. Pack files are never written outside the pack's own folder in the
  cache or the project (`packages/storage/src/packs.ts` builds paths from validated ids and
  versions only).
- **Validator** (`validate.ts`): strict schemas (unknown fields are errors), size and count limits,
  `https:` only for the URLs a pack may name, no external URLs in shaders or data.
- **Declarative packs**: shaders are GLSL compiled by the host with a fixed prelude; a pack never
  receives the GL context, the DOM, the network or storage (AGENTS.md rule 8). The engine draws a
  program only when its hash matches the project's pin (`usableProgram`).
- **Scripted packs** (QuickJS): no `Date`, `Math.random` seeded per call, 64 MB heap, a stack
  limit, 2 s and 50 ms deadlines through the interrupt handler; the script returns a description
  that the host checks and draws. Sixteen hostile packs fail safely (S3.9).
- **Index signatures**: Ed25519 over the exact bytes, several keys by key id, no fallback to a kept
  copy when keys are configured, archive SHA-256 checked before unzipping when the index gives
  one, and every pack checked against its content hash on every shelf (project, cache, store).
- **Storage permissions**: project folders are asked for `readwrite`; media, pack and relink
  folders for `read` only; handles are kept per project in IndexedDB; persistent storage is
  requested. Nothing is uploaded.
- **Page content**: the editor sets no HTML from data (`innerHTML` and `dangerouslySetInnerHTML`
  are not used); the only link built from data is a model's licence page from the app's own
  `models.json`. "Report a problem" opens issues only at an `https:` address.

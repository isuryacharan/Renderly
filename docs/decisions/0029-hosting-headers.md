# 0029. Hosting headers: a strict content security policy written by the build

- Status: Accepted (owner, 2026-12-10)
- Date: 2026-12-10
- Slice: R.6

## Context

The hosted editor sent only the cross-origin isolation headers (`apps/editor/public/_headers`,
COOP and COEP). The spec (§11) asks for a strict content security policy with no inline script
and an allow-list of origins, and for caching that lets an update reach people without serving a
stale page. The origins the app reaches depend on the build: the store, a font mirror and the
diagnostics address are build settings, so a fixed policy would be either too wide or wrong.

## Options

1. **A hand-written `_headers` in `public/`.** Simple, but it would drift from the build's
   settings, and allowing every possible origin defeats the policy.
2. **A `<meta>` policy in the page.** Covers the page only: workers take their policy from their
   own response headers, and `frame-ancestors` and `report-uri` do not work in `<meta>`.
3. **The build writes `_headers` from its own settings** (chosen), and the service worker puts the
   same policy on what it serves from its cache.

For code compiled at run time:

1. Allow `'unsafe-eval'`. Two libraries needed it: Zod (a probe, then faster parsers) and the
   WOFF2 decoder's embind glue (`new Function` for each wrapper, so no font could be decoded).
   Allowing it would let any injected text become code.
2. **Stop both from compiling code** (chosen): Zod is configured `jitless` before any schema is
   built (one module per package everyone imports Zod through); the decoder's one `new Function`
   is replaced at build time by the same wrapper as a closure, matched against the package's
   exact text so an upgrade fails the build instead of silently compiling code again.

## Decision

`apps/editor/pwa/headers.ts` computes the headers; the build writes them as `dist/_headers`
(Netlify and Cloudflare Pages read it; `docs/release/hosting.md` lists them for other hosts):

- `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'`,
  fonts from Google Fonts or the mirror, pictures and media from the store, `connect-src` to the
  store, fonts, speech models (Hugging Face and its `*.hf.co` redirect host), diagnostics and any
  origin given in `RENDERLY_CSP_CONNECT`; `object-src`, `frame-src`, `frame-ancestors`, `base-uri`
  and `form-action` all `'none'`.
- COOP `same-origin`, COEP `require-corp`, CORP `same-origin`, `nosniff`, a strict referrer policy
  and a permissions policy turning off camera, location, payment and device APIs, and keeping the microphone to the app
  itself (voice-over, decision 0050).
- `Cache-Control: no-cache` for the page, `sw.js`, the manifest, the icon and `packs/*`;
  `public, max-age=31536000, immutable` for `assets/*`. Rules never overlap.
- A build that names a store must name its public key, unless `RENDERLY_ALLOW_UNSIGNED_STORE=1`.

## Consequences

- `pnpm test:release` proves the policy: the production build served with its own `_headers`, used
  through a project, the text engine, playback, the store, fonts, diagnostics and "Report a
  problem", with 0 violations reported from the page and every worker, and three forbidden actions
  refused and reported. It also runs in the release workflow.
- Zod without code generation parses objects somewhat more slowly. The project store validates the
  whole project after each command; no slowdown was measured in this slice (the unit tests run as
  before), but the timeline suite's redraw and edit timings were not run on this branch.
- A new library that compiles code, or a new origin, fails `pnpm test:release` until the policy or
  the library is dealt with.
- A person's own speech-model mirror is refused unless the deployment lists it at build time.
- The hosting deployment repository must stop shipping its own copy of the headers and use the
  build's `_headers` (the editor's `public/_headers` is gone).

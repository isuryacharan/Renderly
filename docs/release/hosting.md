# Hosting the editor

The editor is static files. Any host serves it, provided it sends the headers below on every
response. The build writes them into `dist/_headers`, the format Netlify and Cloudflare Pages read;
for any other host, copy the rules from that file into its configuration. Decision record
[0029](../decisions/0029-hosting-headers.md) explains each choice.

## Building

```sh
pnpm --filter @renderly/editor build                       # served at /
pnpm --filter @renderly/editor exec vite build --base=/app/ # served at /app/
```

What the build is told decides what the page may reach. Each setting is read at build time:

| Setting | What it is | In the policy |
|---|---|---|
| `VITE_RENDERLY_STORE_URL` | The pack store's address. | `connect-src`, `img-src`, `media-src` |
| `VITE_RENDERLY_STORE_KEYS` | The store index's Ed25519 public key(s). **Required** when a store is set. | |
| `VITE_RENDERLY_FONT_MIRROR` | A font mirror; replaces Google Fonts. | `connect-src`, `font-src` |
| `VITE_RENDERLY_DIAGNOSTICS_URL` | Where opted-in crash reports go (decision 0024). | `connect-src` |
| `VITE_RENDERLY_ISSUES_URL` | Where "Report a problem" opens an issue; empty turns the button off. | (a new tab, not a request) |
| `VITE_RENDERLY_VERSION` | The version the app reports. Release builds get exactly the release's. | |
| `RENDERLY_CSP_CONNECT` | More origins the app may fetch from, space-separated (a speech-model mirror). | `connect-src` |
| `RENDERLY_ALLOW_UNSIGNED_STORE=1` | Lets a build name a store without a key. Test stores only. | |

Without a store or a mirror, the page reaches only itself, Google Fonts and Hugging Face (speech
models, after the person agrees to the download).

## The headers

Every path under the editor's base gets:

| Header | Value | Why |
|---|---|---|
| `Cross-Origin-Opener-Policy` | `same-origin` | With COEP, makes the page cross-origin isolated: SharedArrayBuffer (the audio clock, the render worker's playhead) needs it. |
| `Cross-Origin-Embedder-Policy` | `require-corp` | |
| `Cross-Origin-Resource-Policy` | `same-origin` | Other sites cannot embed the app's files. |
| `Content-Security-Policy` | see below | No inline script, no `eval`, only the origins the build was told about. |
| `X-Content-Type-Options` | `nosniff` | |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | |
| `Permissions-Policy` | microphone for the app itself only; camera, geolocation, payment, USB, serial, HID, Bluetooth off | Voice-over records from the microphone, and the browser still asks the person; the app uses none of the others. |

Caching:

| Path | `Cache-Control` |
|---|---|
| `/`, `index.html`, `sw.js`, `manifest.webmanifest`, `icon.svg`, `packs/*` | `no-cache` (revalidated on every load) |
| `assets/*` | `public, max-age=31536000, immutable` (file names carry a content hash) |

The rules never overlap: a host that reads `_headers` joins the values of every rule a path
matches, and two `Cache-Control` values would contradict each other.

## The content security policy

For a build with no store, mirror or diagnostics address:

```text
default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self';
font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' blob:;
connect-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com https://huggingface.co
https://*.huggingface.co https://*.hf.co; manifest-src 'self'; object-src 'none'; frame-src 'none';
frame-ancestors 'none'; base-uri 'none'; form-action 'none'
```

- `'wasm-unsafe-eval'` lets WebAssembly compile (HarfBuzz, the WOFF2 decoder, QuickJS, ONNX
  Runtime). It allows nothing else: no `eval`, no `new Function`. The two libraries that tried to
  compile JavaScript from text are kept from doing so: Zod is told not to (`packages/core/src/zod.ts`,
  `packages/packs/src/zod.ts`) and the WOFF2 decoder's one `new Function` is rewritten at build
  time (`apps/editor/pwa/no-eval.ts`).
- Every worker and the audio worklet are files of the build (`worker-src 'self'`).
- `https://*.hf.co` is there because Hugging Face answers a model file with a redirect to its
  content network, and the policy is checked again on every redirect.
- The service worker adds the same policy to responses it serves from its cache, so the app is
  under it offline too.

`pnpm test:release` builds the app, serves it with exactly the `_headers` the build wrote, uses
it (a project, a text drawn by the text engine, playback, the pack store with a signed index and
an install, fonts from a mirror, diagnostics, "Report a problem"; `--network` also fetches a
speech model file through Hugging Face's redirect) and fails on any violation the browser
reports, from the page or any worker. It then tries three things the policy must refuse (a fetch
to an origin it does not list, an inline script, a `blob:` worker) and checks each is refused and
reported.

## Updates

`sw.js` is never cached (`no-cache`), so a browser finds a new build at its next check (on load,
when the tab comes back, and every 30 minutes). The new version waits: it is applied by itself only
when no project is open in any tab, and otherwise only when the person chooses "Restart to
update" (decision [0030](../decisions/0030-releases-and-updates.md)).

// Renderly's service worker (S2.11): the app loads and edits with the network off.
//
// Built by the `pwa` plugin (pwa/plugin.ts), which replaces the two placeholders below with the
// build's version and its file list. Production builds only; the dev server never registers it.
//
// - Install: every file of the build is cached (the app shell, the workers, the audio worklet,
//   the fonts), so an export or a decoder started for the first time offline still finds its
//   worker. The build is ~4.5 MB.
// - Navigations: the network first (a new deploy shows on the next load), the cached page when
//   the network fails.
// - Other same-origin GETs: the cache first; anything not in it is fetched and, if it is one of
//   the app's own built assets, kept.
// - Every response it serves carries the cross-origin isolation headers. The app needs
//   SharedArrayBuffer (the audio clock), which needs COOP and COEP on the page and its workers;
//   a cached response must not lose them, and hosting that cannot send headers gets them here.
// - Every response it serves also carries the build's content security policy (pwa/headers.ts)
//   when the host sent none, so the policy holds offline and on hosting that cannot send headers.
// - A new version waits until every tab of the old one is closed, so a page never asks for chunks
//   of a build whose cache was just deleted. The app may end the wait itself ("apply-update"),
//   only when no tab has a project open or the person chose to restart (src/update/).

const VERSION = "__RENDERLY_VERSION__";
const FILES = "__RENDERLY_FILES__";
const CSP = "__RENDERLY_CSP__";
const CACHE = `renderly-app-${VERSION}`;
const ISOLATION = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

const scope = new URL(self.registration.scope);
const page = new URL("index.html", scope).href;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(FILES.map((file) => new URL(file, scope).href))),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith("renderly-app-") && name !== CACHE) await caches.delete(name);
      // The first install takes the page that registered it, so it works offline at once.
      await self.clients.claim();
    })(),
  );
});

/** The same response with the isolation headers added. */
function isolated(response) {
  if (response.type === "opaque" || response.status === 0) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(ISOLATION)) headers.set(name, value);
  if (!headers.has("Content-Security-Policy")) headers.set("Content-Security-Policy", CSP);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function navigation(request) {
  try {
    return isolated(await fetch(request));
  } catch (error) {
    const cached = await caches.match(page, { ignoreVary: true });
    if (cached) return isolated(cached);
    throw error;
  }
}

async function asset(request) {
  // ignoreVary: servers send "Vary: Origin", and the page's module requests carry an Origin the
  // install's requests did not.
  const cached = await caches.match(request, { ignoreVary: true });
  if (cached) return isolated(cached);
  const response = await fetch(request);
  const url = new URL(request.url);
  const kept = ["assets/", "packs/"].some((dir) =>
    url.pathname.startsWith(new URL(dir, scope).pathname),
  );
  if (response.ok && kept) {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
  return isolated(response);
}

// The app asks a waiting version to take over (src/update/).
self.addEventListener("message", (event) => {
  if (event.data?.type === "renderly:apply-update") void self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || request.headers.has("range")) return;
  const url = new URL(request.url);
  if (url.origin !== scope.origin) return;
  event.respondWith(request.mode === "navigate" ? navigation(request) : asset(request));
});

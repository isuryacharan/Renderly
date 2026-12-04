// Where the pack store is (S3.8). One setting: the folder its `index.json` is in. Hosting is not
// decided yet (open question 2), so a build has no store unless it is given one at build time
// with `VITE_RENDERLY_STORE_URL` (for example `https://store.example.org/`). Without one the store
// says it is not available, and nothing is asked of the network.
//
// Development builds also take `?store=<url>` on the page, so the browser checks can point the app
// at a store they serve themselves; production builds ignore it, so a link cannot send the app to
// another store.

/** The store's base URL (ending in "/"), or null when there is none. */
export function storeBaseUrl(): string | null {
  const fromPage =
    import.meta.env.DEV && typeof location !== "undefined"
      ? new URLSearchParams(location.search).get("store")
      : null;
  const configured = fromPage || (import.meta.env["VITE_RENDERLY_STORE_URL"] as string | undefined);
  if (!configured) return null;
  try {
    const url = new URL(configured, typeof location !== "undefined" ? location.href : undefined);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    return url.href;
  } catch {
    return null;
  }
}

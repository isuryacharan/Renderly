// Registers the service worker (pwa/sw.js) in production builds, so the app loads with the
// network off, and hands it to the update watcher (update/updates.ts), which applies a new
// version only when it cannot interrupt an open project. The dev server never has one; one left on
// the same origin by an earlier `vite preview` is removed there, so it cannot serve a build's files
// to the dev page.

import { updates } from "./update/updates";

export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;
  if (import.meta.env.PROD) {
    addEventListener("load", () => {
      navigator.serviceWorker
        .register(`${import.meta.env.BASE_URL}sw.js`)
        .then((registration) => updates.watch(registration))
        .catch((error: unknown) => console.warn("Offline use is not available:", error));
    });
  } else {
    void navigator.serviceWorker
      .getRegistrations()
      .then((registrations) => Promise.all(registrations.map((r) => r.unregister())));
  }
}

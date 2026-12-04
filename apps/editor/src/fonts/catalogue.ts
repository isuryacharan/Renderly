// The font catalogue snapshot (S4.2), part of the app's build: fetched from the app's own server
// when the picker or a project's fonts first need it (the service worker keeps it for offline
// use), parsed once.

import { parseCatalogue, type FontCatalogue } from "@renderly/fonts";
import catalogueUrl from "@renderly/fonts/catalogue/google-fonts.json?url";

let loading: Promise<FontCatalogue> | null = null;
let loaded: FontCatalogue | null = null;

/** The catalogue, loaded on first use. */
export function fontCatalogue(): Promise<FontCatalogue> {
  if (!loading) {
    loading = fetch(catalogueUrl)
      .then((response) => {
        if (!response.ok) throw new Error(`The font list answered ${response.status}`);
        return response.json() as Promise<unknown>;
      })
      .then((json) => (loaded = parseCatalogue(json)));
    loading.catch(() => (loading = null));
  }
  return loading;
}

/** The catalogue if it has been loaded, else null (and it starts loading). */
export function loadedCatalogue(): FontCatalogue | null {
  if (!loaded) void fontCatalogue().catch(() => undefined);
  return loaded;
}

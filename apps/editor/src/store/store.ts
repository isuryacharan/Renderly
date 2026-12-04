// The app's one pack store (S3.8), wired to this browser's pack cache and the libraries.

import { browserPackCache } from "@renderly/storage";
import { catalogue } from "../effects/catalogue";
import { effectLibrary } from "../effects/library";
import { transitionLibrary } from "../effects/transitions";
import { storeBaseUrl, storePublicKeys } from "./config";
import { PackStore } from "./pack-store";

declare global {
  interface Window {
    /** Dev builds only: the pack store, for the end-to-end checks. */
    renderlyStore?: PackStore;
  }
}

export const packStore = new PackStore({
  base: storeBaseUrl(),
  keys: storePublicKeys(),
  cache: () => browserPackCache(),
  app: catalogue,
  installer: {
    add: async (files) => {
      const problems = await effectLibrary.add(files);
      if (problems.length > 0)
        console.warn(`A pack's effects did not load: ${problems.join("; ")}`);
      await transitionLibrary.install(files);
    },
    // Transitions and LUTs of an uninstalled pack stay listed until the page reloads; the open
    // project's copies keep working either way.
    remove: (pin) => effectLibrary.remove(pin),
  },
});
if (import.meta.env.DEV && typeof window !== "undefined") window.renderlyStore = packStore;

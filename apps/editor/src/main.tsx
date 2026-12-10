import "@renderly/ui/fonts.css";
import "@renderly/ui/styles.css";
import "./app.css";
import { budgets, device, measureDevice, setDevice } from "@renderly/media";
import { createRoot } from "react-dom/client";
import { App, loadScreenFor, Unsupported } from "./App";
import { diagnostics } from "./diagnostics";
import { watchStrayErrors } from "./problems";
import { probe } from "./probe";
import { registerServiceWorker } from "./pwa";
import { parseRoute } from "./route";
import { applyScale, followOtherTabs, savedScale } from "./scale";
import { applyTheme, savedTheme } from "./theme";

declare global {
  interface Window {
    /** The device profile and its budgets (decision 0022), for the performance overlay and tests. */
    renderlyDevice?: { device: ReturnType<typeof device>; budgets: ReturnType<typeof budgets> };
  }
}

watchStrayErrors();
diagnostics.start();
applyTheme(savedTheme());
// Before anything renders, so the first frame is already at the chosen size.
applyScale(savedScale(), { save: false });
followOtherTabs();
const missing = probe();
const root = createRoot(document.getElementById("root") as HTMLElement);

/**
 * The device is measured before the app starts (a few ms: client hints and four decoder
 * questions), so the first preview already has its budgets; a browser that takes longer than half
 * a second starts with the M0 budgets. The code of the screen the page opens on (the editor or the
 * store, which load on demand) is fetched meanwhile; a failure is left for the screen to show.
 */
async function start(): Promise<void> {
  await Promise.all([
    Promise.race([
      measureDevice().then(setDevice, () => budgets()),
      new Promise((resolve) => setTimeout(resolve, 500)),
    ]),
    loadScreenFor(parseRoute(location.hash)).catch(() => {}),
  ]);
  window.renderlyDevice = {
    get device() {
      return device();
    },
    get budgets() {
      return budgets();
    },
  };
  root.render(missing.length > 0 ? <Unsupported missing={missing} /> : <App />);
  Object.assign(window, { appReadyAt: performance.now() });
}
// Registered before the wait: it listens for the page's load event, which may come first.
registerServiceWorker();
void start();

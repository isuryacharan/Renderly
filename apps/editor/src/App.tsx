import { ToastProvider } from "@renderly/ui/react";
import { type ComponentType, lazy, Suspense, useEffect, useState } from "react";
import { ErrorBoundary } from "./ErrorBoundary";
import { GpuUnavailable } from "./gpu/GpuMessage";
import { webgl2Available } from "./gpu/webgl";
import { Home } from "./home/Home";
import { t } from "./i18n";
import type { Place } from "./places";
import type { Missing } from "./probe";
import { type Route, useRoute } from "./route";

/**
 * A screen whose code loads on demand, and can be loaded ahead with `load()`. Once loaded it
 * renders directly: React holds a Suspense fallback for about 300 ms before showing what replaced
 * it, so a screen that is already there must not suspend at all.
 */
function onDemand<P extends object>(
  load: () => Promise<ComponentType<P>>,
): ComponentType<P> & { load: () => Promise<unknown> } {
  let loaded: ComponentType<P> | undefined;
  let loading: Promise<ComponentType<P>> | undefined;
  const start = () =>
    (loading ??= load().then(
      (component) => (loaded = component),
      (error: unknown) => {
        loading = undefined; // a failed fetch (offline, a new build) may be tried again
        throw error;
      },
    ));
  const Lazy = lazy(() => start().then((component) => ({ default: component })));
  const Screen = (props: P) => {
    const Loaded = loaded;
    return Loaded ? <Loaded {...props} /> : <Lazy {...props} />;
  };
  return Object.assign(Screen, { load: start });
}

// Home is what the app opens on, so it is in the main bundle; the editor and the store screen
// (the engine link, timeline, inspector, text engine and pack runtime) load on demand (R.2, cold
// start): before the first render when the page opens on them (`loadScreenFor`), otherwise while
// home sits idle. The service worker precaches the whole build, so this works offline too.
const Editor = onDemand(() => import("./editor/Editor").then((m) => m.Editor));
const StoreScreen = onDemand(() => import("./store/StoreWindows").then((m) => m.StoreScreen));

/** Loads the code of the screen a route shows, so the first render does not wait for it. */
export function loadScreenFor(route: Route): Promise<unknown> {
  if (route.name === "editor") return Editor.load();
  if (route.name === "store") return StoreScreen.load();
  return Promise.resolve();
}

declare global {
  interface Window {
    /** Dev builds only: makes the next render throw, to check the error screen. */
    renderlyCrash?: () => void;
  }
}

export function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <Routes />
      </ToastProvider>
    </ErrorBoundary>
  );
}

function Routes() {
  const route = useRoute();
  const [crash, setCrash] = useState(false);
  if (import.meta.env.DEV) window.renderlyCrash = () => setCrash(true);
  if (crash) throw new Error("A test asked the interface to fail");
  if (route.name === "home") return <IdleLoad />;
  // Nothing is drawn while the screen's code loads (when it was not loaded ahead).
  return (
    <Suspense fallback={null}>
      {route.name === "store" ? (
        <StoreScreen pack={route.pack} />
      ) : (
        <EditorRoute
          key={`${route.place}/${route.folder}`}
          place={route.place}
          folder={route.folder}
        />
      )}
    </Suspense>
  );
}

/** Home, which loads the editor's code once the page is idle, so opening a project does not wait. */
function IdleLoad() {
  useEffect(() => {
    const load = () => void Editor.load().catch(() => {});
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(load, { timeout: 2000 });
      return () => cancelIdleCallback(id);
    }
    const id = setTimeout(load, 500);
    return () => clearTimeout(id);
  }, []);
  return <Home />;
}

/** The editor, or what to do when the browser gives the page no WebGL 2 (checked on opening). */
function EditorRoute({ place, folder }: { place: Place; folder: string }) {
  const [gpu] = useState(webgl2Available);
  return gpu ? <Editor place={place} folder={folder} /> : <GpuUnavailable />;
}

export function Unsupported({ missing }: { missing: Missing[] }) {
  return (
    <main className="unsupported">
      <h1 className="text-heading">{t("app.unsupported.title")}</h1>
      <p>{t("app.unsupported.missing")}</p>
      <ul>
        {missing.map((m) => (
          <li key={m.id} data-missing-feature={m.id}>
            <strong>{m.feature}</strong>, {m.why}
          </li>
        ))}
      </ul>
      <p>{t("app.unsupported.advice")}</p>
    </main>
  );
}

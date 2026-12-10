import { ToastProvider } from "@renderly/ui/react";
import { useState } from "react";
import { Editor } from "./editor/Editor";
import { ErrorBoundary } from "./ErrorBoundary";
import { GpuUnavailable } from "./gpu/GpuMessage";
import { webgl2Available } from "./gpu/webgl";
import { Home } from "./home/Home";
import { t } from "./i18n";
import type { Place } from "./places";
import type { Missing } from "./probe";
import { useRoute } from "./route";
import { StoreScreen } from "./store/StoreWindows";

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
  if (route.name === "home") return <Home />;
  if (route.name === "store") return <StoreScreen pack={route.pack} />;
  return (
    <EditorRoute key={`${route.place}/${route.folder}`} place={route.place} folder={route.folder} />
  );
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

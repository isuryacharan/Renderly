// The error screen (S2.11). A render error anywhere below replaces the page with a short message
// and two ways on: save a copy of the open project and reload (recovery.ts), or just reload. Its
// words are in the catalogue (i18n/en/app.ts, "app.error.*").

import { Button, Icon } from "@renderly/ui/react";
import { Component, useState, type ErrorInfo, type ReactNode } from "react";
import { diagnostics } from "./diagnostics";
import { t } from "./i18n";
import { hasOpenProject, markCrashed, saveRecoveryCopy } from "./recovery";

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    markCrashed();
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Renderly stopped:", error, info.componentStack);
    diagnostics.record({ kind: "crash", where: "app", message: `${error.name}: ${error.message}` });
    // The page is about to be left or reloaded: send now, while it can.
    diagnostics.send();
  }

  override render(): ReactNode {
    if (this.state.error) return <Recovery error={this.state.error} />;
    return this.props.children;
  }
}

function Recovery({ error }: { error: Error }) {
  const [state, setState] = useState<
    | { kind: "idle" }
    | { kind: "saving" }
    | { kind: "saved"; name: string }
    | { kind: "failed"; message: string }
  >({ kind: "idle" });
  const canCopy = hasOpenProject();
  const saveAndReload = async () => {
    setState({ kind: "saving" });
    try {
      const name = await saveRecoveryCopy();
      setState({ kind: "saved", name });
      location.reload();
    } catch (failure) {
      setState({
        kind: "failed",
        message: failure instanceof Error ? failure.message : String(failure),
      });
    }
  };
  return (
    <main className="recovery" aria-labelledby="recovery-title">
      <h1 id="recovery-title" className="text-heading recovery__title">
        <Icon name="error" />
        {t("app.error.title")}
      </h1>
      <p>{t("app.error.body")}</p>
      <p className="recovery__detail text-caption">
        {t("app.error.detail", { message: error.message })}
      </p>
      <div className="recovery__actions">
        {canCopy && (
          <Button
            variant="primary"
            disabled={state.kind === "saving" || state.kind === "saved"}
            onClick={() => void saveAndReload()}
            autoFocus
          >
            {state.kind === "saving" ? t("app.error.saving") : t("app.error.saveCopy")}
          </Button>
        )}
        <Button onClick={() => location.reload()} {...(canCopy ? {} : { autoFocus: true })}>
          {t("app.error.reload")}
        </Button>
      </div>
      <p role="status" className="recovery__status">
        {state.kind === "saved" && t("app.error.saved", { name: state.name })}
        {state.kind === "failed" && (
          <span className="recovery__failed">
            <Icon name="warning" />
            {t("app.error.copyFailed", { message: state.message })}
          </span>
        )}
      </p>
    </main>
  );
}

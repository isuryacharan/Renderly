// One panel's error boundary (decision 0022). A render error inside a panel replaces that panel
// only with a short message and a button to show it again; the rest of the editor, the project
// store and autosave go on, so nothing is lost. The app-wide boundary (ErrorBoundary.tsx) stays
// for failures outside the panels.

import { Button, Icon } from "@renderly/ui/react";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { diagnostics } from "./diagnostics";
import { t } from "./i18n";

interface Props {
  /** The panel's name, for the log. */
  name: string;
  /** Classes for the message's box, so it takes the panel's place in the layout. */
  className?: string;
  children: ReactNode;
}

interface State {
  error: Error | null;
  /** Bumped by "Show it again", so the panel mounts afresh. */
  attempt: number;
}

export class PanelBoundary extends Component<Props, State> {
  override state: State = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`The ${this.props.name} panel stopped:`, error, info.componentStack);
    diagnostics.record({
      kind: "crash",
      where: this.props.name,
      message: `${error.name}: ${error.message}`,
    });
  }

  override render(): ReactNode {
    const { error, attempt } = this.state;
    if (!error)
      return (
        <PanelAttempt key={attempt}>
          <PanelTripwire name={this.props.name} />
          {this.props.children}
        </PanelAttempt>
      );
    return (
      <div
        className={`panel-failed ${this.props.className ?? ""}`}
        role="alert"
        data-panel-failed={this.props.name}
      >
        <p className="panel-failed__title">
          <Icon name="error" />
          {t("app.panel.failed")}
        </p>
        <p className="panel-failed__detail text-caption">
          {t("app.panel.detail", { message: error.message })}
        </p>
        <Button size="sm" onClick={() => this.setState({ error: null, attempt: attempt + 1 })}>
          {t("app.panel.retry")}
        </Button>
      </div>
    );
  }
}

/** Keyed by the attempt, so "Show it again" mounts the panel from scratch. */
function PanelAttempt({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

declare global {
  interface Window {
    /** Dev builds only: makes the named panel's next render throw (tests of the boundary). */
    renderlyBreakPanel?: (name: string) => void;
  }
}

/** Dev builds only: a child that throws when a test asks its panel to fail. */
export class PanelTripwire extends Component<{ name: string }, { broken: boolean }> {
  override state = { broken: false };
  private readonly listener = (event: Event) => {
    if ((event as CustomEvent<string>).detail === this.props.name) this.setState({ broken: true });
  };
  override componentDidMount(): void {
    if (!import.meta.env.DEV) return;
    window.renderlyBreakPanel ??= (name) =>
      window.dispatchEvent(new CustomEvent("renderly:break-panel", { detail: name }));
    window.addEventListener("renderly:break-panel", this.listener);
  }
  override componentWillUnmount(): void {
    window.removeEventListener("renderly:break-panel", this.listener);
  }
  override render(): ReactNode {
    if (this.state.broken) throw new Error(`A test asked the ${this.props.name} panel to fail`);
    return null;
  }
}

// Opt-in diagnostics, the interface (docs/decisions/0024-diagnostics.md): a banner that asks once,
// on the home screen or in the editor, and a dialog to change the choice and read the next report
// exactly as it would be sent. Neither shows in a build without a diagnostics address.

import { Button, Dialog, Icon } from "@renderly/ui/react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { t } from "../i18n";
import { diagnostics, savedChoice, shouldAsk } from ".";

/** Re-renders when the choice changes or a report is sent. */
function useDiagnostics(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => diagnostics.subscribe(() => setVersion((v) => v + 1)), []);
  return version;
}

const subscribeChoice = (listener: () => void) => diagnostics.subscribe(listener);

/** Asks once whether to send reports. `onWhat` opens the dialog. */
export function DiagnosticsBanner({ onWhat }: { onWhat: () => void }) {
  const choice = useSyncExternalStore(subscribeChoice, savedChoice);
  const [ask] = useState(shouldAsk);
  if (!ask || choice !== null) return null;
  return (
    <div
      className="r-banner"
      role="region"
      aria-label={t("app.diagnostics.kind")}
      data-diagnostics="ask"
    >
      <span className="r-banner__kind">
        <Icon name="info" />
        {t("app.diagnostics.kind")}
      </span>
      <span className="diagnostics-banner__text">{t("app.diagnostics.ask")}</span>
      <Button size="sm" variant="ghost" onClick={onWhat}>
        {t("app.diagnostics.what")}
      </Button>
      <Button size="sm" onClick={() => diagnostics.choose("off")}>
        {t("app.diagnostics.no")}
      </Button>
      <Button size="sm" variant="primary" onClick={() => diagnostics.choose("on")}>
        {t("app.diagnostics.yes")}
      </Button>
    </div>
  );
}

const timeFormat = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

/** The choice and the next report. */
export function DiagnosticsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  useDiagnostics();
  // Read the next report afresh each time the dialog opens.
  const [, refresh] = useState(0);
  useEffect(() => {
    if (open) refresh((n) => n + 1);
  }, [open]);
  const next = diagnostics.preview();
  const empty = next.events.length === 0 && Object.keys(next.actions).length === 0;
  const last = diagnostics.lastSent;
  const lastAt = last ? diagnostics.lastSentAt : null;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("app.diagnostics.title")}
      wide
      actions={
        <Button variant="primary" onClick={onClose}>
          {t("app.diagnostics.close")}
        </Button>
      }
    >
      <label className="r-choice">
        <input
          type="checkbox"
          role="switch"
          className="r-switch"
          checked={diagnostics.enabled}
          onChange={(event) => diagnostics.choose(event.target.checked ? "on" : "off")}
        />
        {t("app.diagnostics.switch")}
      </label>
      <p className="r-dialog__text">{t("app.diagnostics.sends")}</p>
      <p className="r-dialog__text">{t("app.diagnostics.never")}</p>
      {lastAt !== null && (
        <p className="r-dialog__text text-caption">
          {t("app.diagnostics.lastSent", {
            time: timeFormat.format(Math.round((lastAt - Date.now()) / 60_000), "minute"),
          })}
        </p>
      )}
      <details className="diagnostics__next">
        <summary>{t("app.diagnostics.next")}</summary>
        {empty && !next.env ? (
          <p className="r-dialog__text">{t("app.diagnostics.empty")}</p>
        ) : (
          <pre className="diagnostics__report text-caption" tabIndex={0}>
            {JSON.stringify(next, null, 2)}
          </pre>
        )}
      </details>
    </Dialog>
  );
}

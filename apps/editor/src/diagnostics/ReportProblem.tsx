// "Report a problem" (R.6, docs/decisions/0030-releases-and-updates.md): the person describes what
// went wrong and reads the whole report (problem.ts) before it leaves the page. Renderly sends
// nothing: the person copies it, or opens a new GitHub issue prefilled with it in a new tab.
// Opened from Help in the editor (action `help.reportProblem`) and from the home screen.

import { Button, Dialog, Icon } from "@renderly/ui/react";
import { useEffect, useId, useMemo, useState } from "react";
import { features } from "../capabilities/features";
import { measureCapabilities, quickCapabilities, type Capabilities } from "../capabilities/measure";
import { FEATURE_NAMES } from "../capabilities/BrowserFeatures";
import { t } from "../i18n";
import { diagnostics } from ".";
import { issueAddress, issuesAddress, problemReport, type ProblemWords } from "./problem";

const words = (): ProblemWords => ({
  title: t("app.problem.about"),
  whatHappened: t("app.problem.whatHappened"),
  notWritten: t("app.problem.notWritten"),
  version: t("app.problem.version"),
  unknownVersion: t("app.problem.unknownVersion"),
  browser: t("app.problem.browser"),
  computer: t("app.problem.computer"),
  features: t("app.problem.features"),
  yes: t("app.problem.yes"),
  no: t("app.problem.no"),
  unknown: t("app.problem.unknown"),
  events: t("app.problem.events"),
  noEvents: t("app.problem.noEvents"),
  dropped: (count) => t("app.problem.dropped", { count }),
});

/** Where issues are opened, or null when this build turned the link off. */
const issues = () =>
  issuesAddress(import.meta.env["VITE_RENDERLY_ISSUES_URL"] as string | undefined);

export function ReportProblemDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const describeId = useId();
  const [description, setDescription] = useState("");
  const [caps, setCaps] = useState<Capabilities>(quickCapabilities);
  const [status, setStatus] = useState<string | null>(null);
  // Each opening reads the tab's events and the browser afresh.
  const [opened, setOpened] = useState(0);
  useEffect(() => {
    if (!open) return;
    setOpened((n) => n + 1);
    setStatus(null);
    let live = true;
    void measureCapabilities().then((measured) => live && setCaps(measured));
    return () => {
      live = false;
    };
  }, [open]);
  const report = useMemo(() => {
    const problem = diagnostics.problem();
    return problemReport(
      {
        description,
        app: problem.app,
        env: problem.env,
        features: features(caps).map((f) => ({
          name: FEATURE_NAMES[f.id],
          available: f.available,
        })),
        events: problem.events,
        dropped: problem.dropped,
      },
      words(),
    );
    // `opened` re-reads the events each time the dialog opens.
  }, [description, caps, opened]);

  const copy = async (): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(report);
      return true;
    } catch {
      return false;
    }
  };
  const base = issues();

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("app.problem.title")}
      wide
      actions={
        <>
          <Button onClick={onClose}>{t("app.problem.close")}</Button>
          <Button
            onClick={() =>
              void copy().then((ok) =>
                setStatus(t(ok ? "app.problem.copied" : "app.problem.copyFailed")),
              )
            }
          >
            <Icon name="copy" />
            {t("app.problem.copy")}
          </Button>
          {base && (
            <Button
              variant="primary"
              onClick={() => {
                const { url, cut } = issueAddress(
                  base,
                  t("app.problem.issueTitle"),
                  report,
                  t("app.problem.pasteNote"),
                );
                // A cut report goes by the clipboard; the issue's body says to paste it.
                if (cut) void copy().then(() => setStatus(t("app.problem.issueCut")));
                window.open(url, "_blank", "noopener,noreferrer");
              }}
            >
              <Icon name="report-problem" />
              {t("app.problem.issue")}
            </Button>
          )}
        </>
      }
    >
      <p className="r-dialog__text">{t("app.problem.intro")}</p>
      <div className="problem__field">
        <label className="r-label text-caption" htmlFor={describeId}>
          {t("app.problem.describe")}
        </label>
        <textarea
          id={describeId}
          className="problem__describe text-small"
          rows={4}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      <h3 className="problem__heading text-body-strong">{t("app.problem.report")}</h3>
      <pre
        className="diagnostics__report problem__report text-caption"
        tabIndex={0}
        aria-label={t("app.problem.report")}
        data-problem-report=""
      >
        {report}
      </pre>
      <p className="r-dialog__text text-caption" role="status">
        {status}
      </p>
    </Dialog>
  );
}

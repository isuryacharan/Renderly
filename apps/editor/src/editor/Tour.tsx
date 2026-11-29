// The first-run tour (S2.11): four steps (import, drag to the timeline, adjust, export) in a
// dialog the first time a project opens. Escape, "Skip the tour" or the last step close it, and
// it is not shown again in this browser; Help's "Show the tour" opens it again. The dialog is the
// design system's own, so focus stays inside it and returns to the page when it closes.

import { Button, Dialog } from "@renderly/ui/react";
import { useState } from "react";
import { t, type MessageKey } from "../i18n";

/** The tour's step messages (none has placeholders). */
type TourKey = Extract<
  MessageKey,
  `app.tour.${"import" | "drag" | "adjust" | "export"}.${"title" | "body"}`
>;

const STEPS: { title: TourKey; body: TourKey }[] = [
  { title: "app.tour.import.title", body: "app.tour.import.body" },
  { title: "app.tour.drag.title", body: "app.tour.drag.body" },
  { title: "app.tour.adjust.title", body: "app.tour.adjust.body" },
  { title: "app.tour.export.title", body: "app.tour.export.body" },
];

const KEY = "renderly:tour:v1";

/**
 * Whether the tour should open by itself. Not in an automated browser (`navigator.webdriver`),
 * whose checks would find a dialog over the editor, unless a check asks for it by setting the
 * key to "pending".
 */
export function tourPending(): boolean {
  try {
    const value = localStorage.getItem(KEY);
    if (value === "pending") return true;
    if (value === "done") return false;
  } catch {
    return false;
  }
  return !navigator.webdriver;
}

function rememberSeen(): void {
  try {
    localStorage.setItem(KEY, "done");
  } catch {
    // private mode: it shows again next time
  }
}

export function Tour({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [step, setStep] = useState(0);
  const close = () => {
    rememberSeen();
    setStep(0);
    onClose();
  };
  const current = STEPS[step] ?? STEPS[0];
  if (!current) return null;
  const last = step === STEPS.length - 1;
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t("app.tour.title")}
      actions={
        <>
          <Button variant="ghost" onClick={close}>
            {t("app.tour.skip")}
          </Button>
          <span className="r-toolbar__spacer" />
          {step > 0 && <Button onClick={() => setStep(step - 1)}>{t("app.tour.back")}</Button>}
          <Button variant="primary" onClick={() => (last ? close() : setStep(step + 1))}>
            {last ? t("app.tour.done") : t("app.tour.next")}
          </Button>
        </>
      }
    >
      <div className="tour" aria-live="polite" data-step={step + 1}>
        <p className="tour__step text-caption">
          {t("app.tour.step", { step: step + 1, total: STEPS.length })}
        </p>
        <h3 className="tour__title text-body-strong">{t(current.title)}</h3>
        <p className="tour__body">{t(current.body)}</p>
        <ol className="tour__dots" aria-hidden="true">
          {STEPS.map((s, i) => (
            <li key={s.title} className={i === step ? "tour__dot tour__dot--on" : "tour__dot"} />
          ))}
        </ol>
        {last && <p className="tour__note text-caption">{t("app.tour.reopen")}</p>}
      </div>
    </Dialog>
  );
}

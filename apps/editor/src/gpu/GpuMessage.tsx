// What the person reads when the graphics processor fails (decision record 0021): a short line
// while the picture is drawn again after a reset, a notice when resets keep happening, and the
// fixes when the browser has turned graphics off (in the viewer, and in place of the editor when
// WebGL 2 is missing from the start).

import { Icon } from "@renderly/ui/react";
import { t } from "../i18n";
import type { GpuState } from "./health";

/** The three things that bring graphics back, most likely first. */
export function GpuFixes() {
  return (
    <>
      <p>{t("app.gpu.fixTitle")}</p>
      <ol className="gpu-fixes">
        <li>{t("app.gpu.fixRestart")}</li>
        <li>{t("app.gpu.fixAcceleration")}</li>
        <li>{t("app.gpu.fixCheck")}</li>
      </ol>
    </>
  );
}

/** The viewer's notice for a GPU state other than "ok" (nothing for "ok"). */
export function ViewerGpuNotice({ state, recent }: { state: GpuState; recent: number }) {
  if (state === "ok") return null;
  if (state === "lost")
    return (
      <p className="viewer__gpu viewer__gpu--quiet text-caption" role="status">
        {t("app.gpu.lost")}
      </p>
    );
  return (
    <div className="viewer__gpu" role="alert" data-gpu={state}>
      <p className="viewer__gpu-kind">
        <Icon name="warning" />
        {t("app.gpu.kind")}
      </p>
      {state === "unstable" ? (
        <p>{t("app.gpu.unstable", { count: recent })}</p>
      ) : (
        <>
          <p>{t("app.gpu.gone")}</p>
          <GpuFixes />
        </>
      )}
    </div>
  );
}

/** In place of the editor when the browser gives the page no WebGL 2. */
export function GpuUnavailable() {
  return (
    <main className="unsupported" data-gpu="unavailable">
      <h1 className="text-heading">{t("app.gpu.editorTitle")}</h1>
      <p>{t("app.gpu.editorBody")}</p>
      <GpuFixes />
      <p>{t("app.gpu.stillWorks")}</p>
      <p>
        <a className="r-button r-button--primary" href="#/">
          <Icon name="home" />
          {t("app.gpu.home")}
        </a>
      </p>
    </main>
  );
}

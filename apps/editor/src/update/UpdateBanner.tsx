// "A new version is ready" (update/updates.ts). On the home screen the button restarts at once
// (nothing is open there); in the editor it is the `app.update` action, which saves the project
// first, and the words say the project stays open on this version until the person restarts.

import { Icon } from "@renderly/ui/react";
import { useSyncExternalStore, type ReactNode } from "react";
import { t } from "../i18n";
import { updates } from "./updates";

const subscribe = (listener: () => void) => updates.subscribe(listener);
const ready = () => updates.ready;

/** Whether a new version is waiting. */
export const useUpdateReady = () => useSyncExternalStore(subscribe, ready);

export function UpdateBanner({ project, children }: { project: boolean; children: ReactNode }) {
  if (!useUpdateReady()) return null;
  return (
    <div className="r-banner" role="region" aria-label={t("app.update.kind")} data-update="ready">
      <span className="r-banner__kind">
        <Icon name="update" />
        {t("app.update.kind")}
      </span>
      <span className="update-banner__text" role="status">
        {project ? t("app.update.readyProject") : t("app.update.ready")}
      </span>
      {children}
    </div>
  );
}

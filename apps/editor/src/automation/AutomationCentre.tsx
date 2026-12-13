// Automation's interface (S16.1, decision 0062): the window that explains it, asks what a script
// may do and for the folder, and the banner that stays while it is on. Attaches `ctx.automation`.

import type { AutomationAccess } from "@renderly/core";
import { pickDiskRoot } from "@renderly/storage";
import { Button, Dialog, Icon, Select } from "@renderly/ui/react";
import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { ActionTextButton, useActions } from "../actions/react";
import { t } from "../i18n";
import { CHANNEL_FOLDER, type Automation } from "./automation";

const ON = {
  read: "automation.onRead",
  suggest: "automation.onSuggest",
  edit: "automation.onEdit",
} as const;

export function AutomationCentre({ service, writer }: { service: Automation; writer: boolean }) {
  const actions = useActions();
  const state = useSyncExternalStore(service.subscribe, () => service.state);
  const [open, setOpen] = useState(false);
  const [access, setAccess] = useState<AutomationAccess>("suggest");
  const id = useId();
  useEffect(() => {
    actions.attach({ automation: { open: () => setOpen(true), service } });
    return () => actions.attach({ automation: null });
  }, [actions, service]);
  useEffect(() => actions.changed(), [actions, state.status]);
  // Only the tab that edits the project may be driven.
  useEffect(() => {
    if (!writer) void service.stop();
  }, [writer, service]);

  const start = async () => {
    let folder: FileSystemDirectoryHandle;
    try {
      folder = await pickDiskRoot("renderly-automation");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      throw error;
    }
    setOpen(false);
    await service.start(folder, access);
  };

  return (
    <>
      {state.status === "on" && (
        <div className="r-banner r-banner--warning" role="status" data-automation="on">
          <span className="r-banner__kind">
            <Icon name="automation" />
            {t("automation.on")}
          </span>
          <span>
            {t(ON[state.access], { folder: state.folder ?? "" })}{" "}
            {state.access === "edit" && t("automation.edits", { count: state.edits })}
          </span>
          <ActionTextButton id="automation.stop" />
        </div>
      )}
      {state.problem !== null && (
        <div className="r-banner r-banner--warning" role="alert">
          <span className="r-banner__kind">
            <Icon name="warning" />
            {t("automation.stopped")}
          </span>
          <span>{t("automation.stoppedWhy", { reason: state.problem })}</span>
          <Button size="sm" onClick={() => void service.stop()}>
            {t("automation.dismiss")}
          </Button>
        </div>
      )}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t("automation.title")}
        actions={
          <>
            <Button onClick={() => setOpen(false)}>{t("automation.cancel")}</Button>
            <Button variant="primary" onClick={() => void start()}>
              {t("automation.start")}
            </Button>
          </>
        }
      >
        <p className="r-dialog__text">{t("automation.what")}</p>
        <p className="r-dialog__text">{t("automation.who", { name: CHANNEL_FOLDER })}</p>
        <div className="r-form">
          <label className="r-label" htmlFor={id}>
            {t("automation.access")}
          </label>
          <Select
            id={id}
            value={access}
            options={[
              { value: "suggest", label: t("automation.access.suggest") },
              { value: "edit", label: t("automation.access.edit") },
              { value: "read", label: t("automation.access.read") },
            ]}
            onChange={(value) => setAccess(value as AutomationAccess)}
          />
        </div>
      </Dialog>
    </>
  );
}

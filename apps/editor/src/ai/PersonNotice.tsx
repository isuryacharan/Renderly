// What the viewer says about person masks (S11.1, decision 0059): the model is not downloaded, a
// file cannot be read, or the masks trail the picture while they are worked out.

import { Icon } from "@renderly/ui/react";
import { PERSON_MODEL } from "@renderly/ai";
import { ActionTextButton } from "../actions/react";
import { t } from "../i18n";
import { usePersonModel, usePersonNotice } from "./inputs";

export function PersonNotice() {
  const notice = usePersonNotice();
  const model = usePersonModel();
  if (!notice) return null;
  return (
    <div className="viewer__persons text-caption" role="status" data-persons={notice.kind}>
      <Icon name={notice.kind === "late" ? "matte" : "warning"} />
      <span>
        {notice.kind === "late"
          ? t("ai.person.late")
          : notice.kind === "model"
            ? t(model === "downloading" ? "ai.person.downloading" : "ai.person.needed")
            : t("ai.person.unavailable", { reason: notice.reason })}
      </span>
      {notice.kind === "model" && model === "absent" && (
        <ActionTextButton id="ai.download" args={{ model: PERSON_MODEL }} />
      )}
    </div>
  );
}

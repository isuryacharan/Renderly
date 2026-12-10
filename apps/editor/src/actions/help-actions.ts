// Links from the app to the user guide (R.4): one action per page, in the Help group. They open
// the page in a new tab and are off, with the reason, when the build has no guide address
// (help/guide.ts). None has default keys.

import { guideUrl, type GuideTopic } from "../help/guide";
import { t } from "../i18n";
import type { IconName } from "@renderly/ui/react";
import type { Action } from "./registry";

function guideAction(
  id: string,
  label: string,
  topic: GuideTopic,
  url: (topic: GuideTopic) => string | null,
  icon?: IconName,
): Action {
  return {
    id,
    label,
    group: "Help",
    ...(icon ? { icon } : {}),
    enabled: () => url(topic) !== null,
    reason: () => (url(topic) === null ? t("app.guide.unavailable") : null),
    run: () => {
      const address = url(topic);
      if (address) window.open(address, "_blank", "noopener,noreferrer");
    },
  };
}

/** The help actions, reading page addresses through `url` (tests pass their own). */
export function helpActions(url: (topic: GuideTopic) => string | null = guideUrl): Action[] {
  return [
    guideAction("help.guide", "User guide", "index", url, "guide"),
    guideAction("help.guideStart", "User guide: getting started", "start", url),
    guideAction("help.guideTimeline", "User guide: the timeline", "timeline", url),
    guideAction("help.guideColour", "User guide: colour and effects", "colour", url),
    guideAction("help.guideAudio", "User guide: audio", "audio", url),
    guideAction("help.guideText", "User guide: text and captions", "text", url),
    guideAction("help.guideExport", "User guide: export", "export", url),
    guideAction("help.guideStorage", "User guide: storage and backups", "storage", url),
    guideAction("help.guideShortcuts", "User guide: keyboard shortcuts", "shortcuts", url),
  ];
}

export const HELP_ACTIONS: readonly Action[] = helpActions();

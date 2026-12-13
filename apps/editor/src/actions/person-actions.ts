// The person masks' action (S11.1, decision 0059): work the masks of the selected clips' footage
// out ahead, so cut-outs keep up with the picture. The model's download is `ai.download`.

import { PERSON_MODEL } from "@renderly/ai";
import type { Clip } from "@renderly/core";
import { projectInputs, readsPersons } from "../ai/inputs";
import { speech } from "../ai/speech";
import { t } from "../i18n";
import type { Action, ActionContext } from "./registry";

/** The selected clips whose drawing reads a person mask. */
function chosen(ctx: ActionContext): Clip[] {
  const view = ctx.view.get();
  const sequence = ctx.store.project.sequences.find((s) => s.id === view.sequence);
  const ids = new Set(view.selection);
  return (sequence?.tracks ?? []).flatMap((track) =>
    track.clips.filter((clip) => ids.has(clip.id) && readsPersons(ctx.store.project, clip)),
  );
}

export const PERSON_ACTIONS: readonly Action[] = [
  {
    id: "persons.prepare",
    label: "Prepare cut-outs",
    group: "Media",
    icon: "matte",
    enabled: (ctx) =>
      projectInputs() !== null &&
      speech.state(PERSON_MODEL) === "installed" &&
      chosen(ctx).length > 0,
    reason: (ctx) =>
      speech.state(PERSON_MODEL) !== "installed"
        ? t("ai.person.needed")
        : chosen(ctx).length === 0
          ? t("ai.person.noClip")
          : null,
    run: (ctx) => {
      const started = chosen(ctx).filter((clip) => projectInputs()?.prepare(clip)).length;
      if (started === 0) ctx.notify?.(t("ai.person.offline"));
    },
  },
];

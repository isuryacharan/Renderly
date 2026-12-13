// The banner of an open suggestion (S16.2, decision 0062): what it says it does, what it really
// changes, and the buttons that decide. Attaches `ctx.suggestions`.

import {
  type DraftSummary,
  type ProjectStore,
  type Suggestions,
  type ViewStore,
} from "@renderly/core";
import { Icon } from "@renderly/ui/react";
import { useEffect, useSyncExternalStore } from "react";
import { ActionTextButton, useActions } from "../actions/react";
import { t } from "../i18n";

/** The changes in words, the ones that are there only: "1 clip removed, 2 changed…". */
export function summaryText(changes: DraftSummary): string {
  const parts = [
    changes.added > 0 && t("suggestion.added", { count: changes.added }),
    changes.removed > 0 && t("suggestion.removed", { count: changes.removed }),
    changes.changed > 0 && t("suggestion.changed", { count: changes.changed }),
    changes.tracks > 0 && t("suggestion.tracks", { count: changes.tracks }),
    changes.settings && t("suggestion.settings"),
    changes.before !== changes.after &&
      t("suggestion.length", { before: seconds(changes.before), after: seconds(changes.after) }),
  ];
  return parts.filter(Boolean).join(", ");
}
const seconds = (flicks: number) => (flicks / 705_600_000).toFixed(1);

export function SuggestionCentre({
  suggestions,
  store,
  view,
  writer,
}: {
  suggestions: Suggestions;
  store: ProjectStore;
  view: ViewStore;
  writer: boolean;
}) {
  const actions = useActions();
  const current = useSyncExternalStore(suggestions.subscribe, () => suggestions.current);
  const shown = useSyncExternalStore(
    (listener) => view.select((s) => s.suggestion, listener),
    () => view.get().suggestion,
  );
  useEffect(() => {
    actions.attach({ suggestions });
    return () => actions.attach({ suggestions: null });
  }, [actions, suggestions]);
  useEffect(() => actions.changed(), [actions, current, shown]);
  // Gone (withdrawn) or being changed: the viewer goes back to the project. So it does with any
  // edit, or the person would not see what they do.
  useEffect(() => {
    if (!current?.proposed) view.set({ suggestion: null });
    return store.subscribe(() => view.set({ suggestion: null }));
  }, [current, store, view]);
  // Only the tab that edits the project can accept one.
  useEffect(() => {
    if (!writer) suggestions.drop("discarded");
  }, [writer, suggestions]);

  if (!current) return null;
  return (
    <div
      className="r-banner r-banner--warning"
      role="status"
      data-suggestion={current.proposed ? "proposed" : "working"}
    >
      <span className="r-banner__kind">
        <Icon name="automation" />
        {t(current.proposed ? "suggestion.proposed" : "suggestion.working")}
      </span>
      {current.proposed ? (
        <span>
          “{current.note}”: {summaryText(current.draft.summary())}.
        </span>
      ) : (
        <span>{t("suggestion.workingBody")}</span>
      )}
      {current.proposed && (
        <>
          <ActionTextButton id="suggestion.show" />
          <ActionTextButton id="suggestion.replace" />
          <ActionTextButton id="suggestion.insert" />
        </>
      )}
      <ActionTextButton id="suggestion.discard" />
    </div>
  );
}

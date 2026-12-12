// The way back from an open compound clip (S7.2): a bar over the timeline (or the graph editor)
// with a back button and the sequences from the main one to the one on screen. Nothing on the
// main sequence.

import type { Project, ViewStore } from "@renderly/core";
import { Icon } from "@renderly/ui/react";
import { useSyncExternalStore } from "react";
import { ActionButton, ActionTextButton } from "../actions/react";
import { t } from "../i18n";
import { crumbs } from "./navigation";

export function Breadcrumb({ project, view }: { project: Project; view: ViewStore }) {
  const nest = useSyncExternalStore(
    (listener) => view.subscribe(listener),
    () => view.get().nest,
  );
  if (nest.length === 0) return null;
  const path = crumbs(project, view.get());
  const last = path.length - 1;
  return (
    <div className="r-breadcrumb">
      <ActionButton id="compound.leave" />
      <nav aria-label={t("compound.path")}>
        <ol className="r-breadcrumb__list">
          {path.map(({ id, name }, level) => (
            <li key={id} className="r-breadcrumb__item">
              {level < last ? (
                <>
                  <ActionTextButton id="compound.goTo" args={{ level }}>
                    <span className="r-breadcrumb__name">{name}</span>
                  </ActionTextButton>
                  <Icon name="chevron-right" />
                </>
              ) : (
                <span className="r-breadcrumb__current text-body-strong" aria-current="location">
                  <Icon name="compound" />
                  <span className="r-breadcrumb__name">{name}</span>
                </span>
              )}
            </li>
          ))}
        </ol>
      </nav>
    </div>
  );
}

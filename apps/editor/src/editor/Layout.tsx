// The editor's four panels: library, viewer and inspector above, the timeline below. The three
// splitters resize them, by pointer or keyboard. Sizes and which side panels show come from the
// layout store (layouts.ts), kept across reloads, with presets and saved layouts.

import type { Project, ViewStore } from "@renderly/core";
import type { ProjectSession } from "@renderly/storage";
import { Splitter } from "@renderly/ui/react";
import { useSyncExternalStore } from "react";
import type { ProjectLuts } from "../colour/luts";
import { Inspector } from "../inspector/Inspector";
import { Timeline } from "../timeline/Timeline";
import { Viewer } from "../viewer/Viewer";
import { LIMITS, type LayoutStore } from "./layouts";
import { MediaBin } from "./MediaBin";
import type { MediaStatus } from "./media-status";
import { t } from "../i18n";

export function Layout({
  session,
  project,
  readOnly,
  view,
  status,
  luts,
  layouts,
}: {
  session: ProjectSession;
  project: Project;
  readOnly: boolean;
  view: ViewStore;
  status: MediaStatus;
  /** The project's LUTs, read once per session: the viewer, the inspector and export share them. */
  luts: ProjectLuts;
  /** Panel sizes and visibility, kept in this browser (S2.10). */
  layouts: LayoutStore;
}) {
  const sizes = useSyncExternalStore(
    (listener) => layouts.subscribe(listener),
    () => layouts.current,
  );
  const set = (key: "library" | "inspector" | "timeline") => (value: number) =>
    layouts.set({ [key]: value });
  // Hidden panels stay mounted (display: none), so the bin and inspector keep their state.
  const shown = (on: boolean) => (on ? {} : { display: "none" });

  return (
    <div className="editor">
      <div className="editor__top">
        <section
          className="r-panel"
          style={{ width: sizes.library, ...shown(sizes.showLibrary) }}
          aria-label={t("editor.panel.library")}
        >
          <h2 className="r-panel__header text-body-strong">{t("editor.panel.library")}</h2>
          <div className="r-panel__body">
            <MediaBin session={session} project={project} readOnly={readOnly} status={status} />
          </div>
        </section>
        {sizes.showLibrary && (
          <Splitter
            orientation="vertical"
            label={t("editor.resize.library")}
            value={sizes.library}
            min={LIMITS.library[0]}
            max={LIMITS.library[1]}
            onChange={set("library")}
          />
        )}
        <Viewer store={session.store} project={project} view={view} status={status} luts={luts} />
        {sizes.showInspector && (
          <Splitter
            orientation="vertical"
            label={t("editor.resize.inspector")}
            value={sizes.inspector}
            min={LIMITS.inspector[0]}
            max={LIMITS.inspector[1]}
            invert
            onChange={set("inspector")}
          />
        )}
        <section
          className="r-panel"
          style={{ width: sizes.inspector, ...shown(sizes.showInspector) }}
          aria-label={t("editor.panel.inspector")}
        >
          <h2 className="r-panel__header text-body-strong">{t("editor.panel.inspector")}</h2>
          <div className="r-panel__body">
            <Inspector
              store={session.store}
              project={project}
              view={view}
              readOnly={readOnly}
              luts={luts}
            />
          </div>
        </section>
      </div>
      <Splitter
        orientation="horizontal"
        label={t("editor.resize.timeline")}
        value={sizes.timeline}
        min={LIMITS.timeline[0]}
        max={LIMITS.timeline[1]}
        invert
        onChange={set("timeline")}
      />
      <div className="editor__timeline" style={{ height: sizes.timeline }}>
        <Timeline
          session={session}
          project={project}
          readOnly={readOnly}
          view={view}
          status={status}
        />
      </div>
    </div>
  );
}

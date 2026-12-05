// The editor's four panels: library, viewer and inspector above, the timeline below. The three
// splitters resize them, by pointer or keyboard. Sizes and which side panels show come from the
// layout store (layouts.ts), kept across reloads, with presets and saved layouts.

import { PanelBoundary } from "../PanelBoundary";
import type { Project, ViewStore } from "@renderly/core";
import type { ProjectSession } from "@renderly/storage";
import { Splitter, Tabs } from "@renderly/ui/react";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ProjectLuts } from "../colour/luts";
import { Inspector } from "../inspector/Inspector";
import { Timeline } from "../timeline/Timeline";
import { Viewer } from "../viewer/Viewer";
import { LIMITS, type LayoutStore } from "./layouts";
import { MediaBin } from "./MediaBin";
import { EffectsLibrary, effectSource, transitionSource } from "../effects/EffectsLibrary";
import { LutLibrary } from "../luts/LutLibrary";
import { presetSource, stickerSource } from "../items/sources";
import { ActionTextButton, useActionsRegistry } from "../actions/react";
import type { MediaStatus } from "./media-status";
import { t } from "../i18n";
import { ActionButton } from "../actions/react";
import { PackStudio } from "../studio/PackStudio";
import { CaptionEditor } from "../captions/CaptionEditor";

export function Layout({
  session,
  project,
  readOnly,
  view,
  status,
  luts,
  layouts,
  studioOpen = false,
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
  /** Pack Studio (S3.6) shows in the inspector's place while it is open. */
  studioOpen?: boolean;
}) {
  const sizes = useSyncExternalStore(
    (listener) => layouts.subscribe(listener),
    () => layouts.current,
  );
  const set = (key: "library" | "inspector" | "timeline") => (value: number) =>
    layouts.set({ [key]: value });
  // Hidden panels stay mounted (display: none), so the bin and inspector keep their state.
  const shown = (on: boolean) => (on ? {} : { display: "none" });
  // The library's tabs: media, effects (S3.4), transitions and LUTs (owner's requests of
  // 2026-11-30). The LUTs tab always shows: it is where a `.cube` file is imported.
  const kinds = LIBRARY_KINDS;
  const [tab, setTab] = useState("media");
  const current = tab === "media" || tab === "captions" || kinds.includes(tab) ? tab : "media";
  // Other panels may bring a tab forward (generated captions show in the Captions tab).
  const actions = useActionsRegistry();
  useEffect(() => {
    actions.attach({ libraryTab: setTab });
    return () => actions.attach({ libraryTab: null });
  }, [actions]);

  return (
    <div className="editor">
      <div className="editor__top">
        <section
          className="r-panel"
          style={{ width: sizes.library, ...shown(sizes.showLibrary) }}
          aria-label={t("editor.panel.library")}
        >
          <div className="r-panel__header r-panel__header--tabs">
            <h2 className="r-visually-hidden">{t("editor.panel.library")}</h2>
            <Tabs
              label={t("library.tabs")}
              tabs={[
                { id: "media", label: t("library.tab.media") },
                ...kinds.map((kind) => ({ id: kind, label: kindLabel(kind) })),
                { id: "captions", label: t("captions.tab") },
              ]}
              value={current}
              onChange={setTab}
            />
          </div>
          {/* Every tab stays mounted, so the bin keeps its state while another tab shows. */}
          <div
            className="r-panel__body"
            role="tabpanel"
            aria-label={t("library.tab.media")}
            hidden={current !== "media"}
          >
            <PanelBoundary name="media">
              <MediaBin session={session} project={project} readOnly={readOnly} status={status} />
            </PanelBoundary>
          </div>
          {kinds.map((kind) => (
            <div
              key={kind}
              className="r-panel__body"
              role="tabpanel"
              aria-label={kindLabel(kind)}
              hidden={current !== kind}
            >
              <PanelBoundary name={kind}>
                {kind === "lut" ? (
                  <LutLibrary store={session.store} view={view} readOnly={readOnly} luts={luts} />
                ) : kind === "preset" || kind === "sticker" ? (
                  <EffectsLibrary
                    store={session.store}
                    view={view}
                    readOnly={readOnly}
                    source={kind === "preset" ? presetSource : stickerSource}
                    {...(kind === "preset"
                      ? {
                          toolbar: (
                            <ActionTextButton id="items.exportPersonalPack">
                              {t("library.exportPersonal")}
                            </ActionTextButton>
                          ),
                        }
                      : {})}
                  />
                ) : (
                  <EffectsLibrary
                    store={session.store}
                    view={view}
                    readOnly={readOnly}
                    source={kind === "transition" ? transitionSource : effectSource}
                  />
                )}
              </PanelBoundary>
            </div>
          ))}
          {/* Captions (S4.6): the caption editor; mounted like the others, so its actions work from anywhere. */}
          <div
            className="r-panel__body"
            role="tabpanel"
            aria-label={t("captions.tab")}
            hidden={current !== "captions"}
          >
            <PanelBoundary name="captions">
              <CaptionEditor
                store={session.store}
                view={view}
                readOnly={readOnly}
                projectName={project.name}
              />
            </PanelBoundary>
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
        <PanelBoundary name="viewer" className="r-panel editor__viewer">
          <Viewer store={session.store} project={project} view={view} status={status} luts={luts} />
        </PanelBoundary>
        {(sizes.showInspector || studioOpen) && (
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
          style={{ width: sizes.inspector, ...shown(sizes.showInspector && !studioOpen) }}
          aria-label={t("editor.panel.inspector")}
          // A text being typed on the viewer stays open while the inspector styles it (S4.4).
          data-text-edit-keep=""
        >
          <h2 className="r-panel__header text-body-strong">{t("editor.panel.inspector")}</h2>
          <div className="r-panel__body">
            <PanelBoundary name="inspector">
              <Inspector
                store={session.store}
                project={project}
                view={view}
                readOnly={readOnly}
                luts={luts}
              />
            </PanelBoundary>
          </div>
        </section>
        {studioOpen && (
          <section
            className="r-panel"
            style={{ width: sizes.inspector }}
            aria-label={t("studio.title")}
          >
            <div className="r-panel__header studio__header">
              <h2 className="text-body-strong">{t("studio.title")}</h2>
              <ActionButton id="studio.toggle" />
            </div>
            <div className="r-panel__body">
              <PanelBoundary name="studio">
                <PackStudio store={session.store} view={view} />
              </PanelBoundary>
            </div>
          </section>
        )}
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
        <PanelBoundary name="timeline">
          <Timeline
            session={session}
            project={project}
            readOnly={readOnly}
            view={view}
            status={status}
          />
        </PanelBoundary>
      </div>
    </div>
  );
}

/** The kinds of library item that get a tab, in tab order. */
const LIBRARY_KINDS = ["effect", "transition", "lut", "preset", "sticker"];

function kindLabel(kind: string): string {
  return kind === "effect"
    ? t("library.tab.effect")
    : kind === "transition"
      ? t("library.tab.transition")
      : kind === "lut"
        ? t("library.tab.lut")
        : kind === "preset"
          ? t("library.tab.preset")
          : kind === "sticker"
            ? t("library.tab.sticker")
            : kind;
}

// The editor's four panels: library, viewer and inspector above, the timeline below. The three
// splitters resize them, by pointer or keyboard. Sizes and which side panels show come from the
// layout store (layouts.ts), kept across reloads, with presets and saved layouts.

import { PanelBoundary } from "../PanelBoundary";
import type { Project, ViewStore } from "@renderly/core";
import type { ProjectSession } from "@renderly/storage";
import { RailTabs, Splitter, type IconName } from "@renderly/ui/react";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ProjectLuts } from "../colour/luts";
import { Inspector } from "../inspector/Inspector";
import { Breadcrumb } from "../compound/Breadcrumb";
import { Timeline } from "../timeline/Timeline";
import { GraphEditor } from "../graph/GraphEditor";
import { graphState } from "../graph/state";
import { Viewer } from "../viewer/Viewer";
import { LIMITS, type LayoutStore } from "./layouts";
import { MediaBin } from "./MediaBin";
import {
  EffectsLibrary,
  effectSource,
  generatorSource,
  transitionSource,
} from "../effects/EffectsLibrary";
import { LutLibrary } from "../luts/LutLibrary";
import { presetSource, stickerSource } from "../items/sources";
import { ActionTextButton, useActionsRegistry } from "../actions/react";
import type { MediaStatus } from "./media-status";
import { t } from "../i18n";
import { ActionButton } from "../actions/react";
import { PackStudio } from "../studio/PackStudio";
import { CaptionEditor } from "../captions/CaptionEditor";
import { TranscriptPanel } from "../transcript/TranscriptPanel";
import { ScopesSection } from "../scopes/ScopesPanel";
import { ScopeChoice } from "../scopes/settings";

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
  const graph = useSyncExternalStore(
    (listener) => graphState.subscribe(listener),
    () => graphState.get().open,
  );
  const set = (key: "library" | "inspector" | "timeline" | "scopes") => (value: number) =>
    layouts.set({ [key]: value });
  // Hidden panels stay mounted (display: none), so the bin and inspector keep their state.
  const shown = (on: boolean) => (on ? {} : { display: "none" });
  // The library's tabs: media, effects (S3.4), transitions and LUTs (owner's requests of
  // 2026-11-30). The LUTs tab always shows: it is where a `.cube` file is imported.
  const kinds = LIBRARY_KINDS;
  const [tab, setTab] = useState("media");
  const current =
    tab === "media" || tab === "captions" || tab === "transcript" || kinds.includes(tab)
      ? tab
      : "media";
  // Other panels may bring a tab forward (generated captions show in the Captions tab).
  const libraryTabs: { id: string; label: string; icon: IconName }[] = [
    { id: "media", label: t("library.tab.media"), icon: "media" },
    ...kinds.map((kind) => ({
      id: kind,
      label: kindLabel(kind),
      icon: KIND_ICONS[kind] ?? "effect",
    })),
    { id: "captions", label: t("captions.tab"), icon: "captions" },
    { id: "transcript", label: t("transcript.tab"), icon: "transcript" },
  ];
  const actions = useActionsRegistry();
  useEffect(() => {
    actions.attach({ libraryTab: setTab });
    return () => actions.attach({ libraryTab: null });
  }, [actions]);
  // Which scopes the scopes panel shows (S6.4), kept in this browser.
  const [scopeChoice] = useState(() => new ScopeChoice());
  useEffect(() => {
    actions.attach({
      scopes: {
        shows: (kind) => scopeChoice.shows(kind),
        toggle: (kind) => scopeChoice.toggle(kind),
      },
    });
    const stop = scopeChoice.subscribe(() => actions.changed());
    return () => {
      stop();
      actions.attach({ scopes: null });
    };
  }, [actions, scopeChoice]);

  return (
    <div className="editor">
      <div className="editor__top">
        <section
          className="r-panel r-panel--rail"
          // The layout's library width is its content's; the rail is drawn beside it, so saved
          // layouts and presets keep the content as wide as they always had it.
          style={{ width: `calc(${sizes.library}px + var(--rail))`, ...shown(sizes.showLibrary) }}
          aria-label={t("editor.panel.library")}
        >
          {/* Every kind of item is always one click away down the panel's edge, at any width. */}
          <RailTabs
            label={t("library.tabs")}
            tabs={libraryTabs}
            value={current}
            onChange={setTab}
          />
          <div className="r-panel__column">
            <h2 className="r-panel__header text-body-strong">
              {libraryTabs.find((x) => x.id === current)?.label}
            </h2>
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
                      source={
                        kind === "transition"
                          ? transitionSource
                          : kind === "generator"
                            ? generatorSource
                            : effectSource
                      }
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
            {/* The transcript (S11.5): words are looked up only while it shows. */}
            <div
              className="r-panel__body"
              role="tabpanel"
              aria-label={t("transcript.tab")}
              hidden={current !== "transcript"}
            >
              <PanelBoundary name="transcript">
                <TranscriptPanel session={session} view={view} visible={current === "transcript"} />
              </PanelBoundary>
            </div>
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
        {/* Scopes (S6.4): beside the viewer, shown by the Colour layout. */}
        <section
          className="r-panel"
          style={{ width: sizes.scopes, ...shown(sizes.showScopes) }}
          aria-label={t("scopes.title")}
        >
          <PanelBoundary name="scopes">
            <ScopesSection visible={sizes.showScopes} choice={scopeChoice} />
          </PanelBoundary>
        </section>
        {sizes.showScopes && (
          <Splitter
            orientation="vertical"
            label={t("scopes.resize")}
            value={sizes.scopes}
            min={LIMITS.scopes[0]}
            max={LIMITS.scopes[1]}
            onChange={set("scopes")}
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
        <Breadcrumb project={project} view={view} />
        {/* The graph editor shows in the timeline's place; the timeline stays mounted. */}
        <div className="editor__timeline-body" hidden={graph}>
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
        {graph && (
          <PanelBoundary name="graph">
            <GraphEditor store={session.store} project={project} view={view} readOnly={readOnly} />
          </PanelBoundary>
        )}
      </div>
    </div>
  );
}

/** The kinds of library item that get a tab, in tab order. */
const LIBRARY_KINDS = ["effect", "generator", "transition", "lut", "preset", "sticker"];

const KIND_ICONS: Record<string, IconName> = {
  effect: "effect",
  generator: "generator",
  transition: "transition",
  lut: "lut",
  preset: "preset",
  sticker: "sticker",
};

function kindLabel(kind: string): string {
  return kind === "effect"
    ? t("library.tab.effect")
    : kind === "generator"
      ? t("library.tab.generator")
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

// The editor's four panels: library, viewer and inspector above, the timeline below. The three
// splitters resize them, by pointer or keyboard, and the sizes are kept across reloads.

import type { Project, ViewStore } from "@renderly/core";
import type { ProjectSession } from "@renderly/storage";
import { Splitter } from "@renderly/ui/react";
import { useEffect, useState } from "react";
import type { ProjectLuts } from "../colour/luts";
import { Inspector } from "../inspector/Inspector";
import { Timeline } from "../timeline/Timeline";
import { Viewer } from "../viewer/Viewer";
import { MediaBin } from "./MediaBin";
import type { MediaStatus } from "./media-status";
import { t } from "../i18n";

interface Sizes {
  library: number;
  inspector: number;
  timeline: number;
}

const KEY = "renderly:layout:v1";
const DEFAULTS: Sizes = { library: 280, inspector: 320, timeline: 280 };
const LIMITS = { library: [160, 640], inspector: [200, 640], timeline: [120, 720] } as const;

function loadSizes(): Sizes {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Sizes> | null;
    const sizes = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS) as (keyof Sizes)[]) {
      const value = saved?.[key];
      if (typeof value === "number" && Number.isFinite(value)) sizes[key] = value;
    }
    return sizes;
  } catch {
    return DEFAULTS;
  }
}

export function Layout({
  session,
  project,
  readOnly,
  view,
  status,
  luts,
}: {
  session: ProjectSession;
  project: Project;
  readOnly: boolean;
  view: ViewStore;
  status: MediaStatus;
  /** The project's LUTs, read once per session: the viewer, the inspector and export share them. */
  luts: ProjectLuts;
}) {
  const [sizes, setSizes] = useState(loadSizes);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(sizes));
    } catch {
      // private mode: sizes last for this page only
    }
  }, [sizes]);
  const set = (key: keyof Sizes) => (value: number) => setSizes((s) => ({ ...s, [key]: value }));

  return (
    <div className="editor">
      <div className="editor__top">
        <section
          className="r-panel"
          style={{ width: sizes.library }}
          aria-label={t("editor.panel.library")}
        >
          <h2 className="r-panel__header text-body-strong">{t("editor.panel.library")}</h2>
          <div className="r-panel__body">
            <MediaBin session={session} project={project} readOnly={readOnly} status={status} />
          </div>
        </section>
        <Splitter
          orientation="vertical"
          label={t("editor.resize.library")}
          value={sizes.library}
          min={LIMITS.library[0]}
          max={LIMITS.library[1]}
          onChange={set("library")}
        />
        <Viewer store={session.store} project={project} view={view} status={status} luts={luts} />
        <Splitter
          orientation="vertical"
          label={t("editor.resize.inspector")}
          value={sizes.inspector}
          min={LIMITS.inspector[0]}
          max={LIMITS.inspector[1]}
          invert
          onChange={set("inspector")}
        />
        <section
          className="r-panel"
          style={{ width: sizes.inspector }}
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

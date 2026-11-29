// The viewer panel: the engine's canvas (rendered in a worker), fit and zoom, panning when zoomed,
// and the transport. The timecode follows the playhead through a ref, not React state.

import type { ProjectLuts } from "../colour/luts";
import {
  formatTimecode,
  sequenceDuration,
  type Project,
  type ProjectStore,
  type ViewStore,
} from "@renderly/core";
import { createPreview } from "@renderly/engine";
import { colors } from "@renderly/ui/tokens";
import { Icon, MenuButton, useToast } from "@renderly/ui/react";
import { ActionButton, ActionTextButton, actionItem, useActions } from "../actions/react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { MediaStatus } from "../editor/media-status";
import { onThemeChange, resolvedTheme } from "../theme";
import { LevelMeter } from "./LevelMeter";
import type { MeterState } from "./meters";
import { EngineLink } from "./link";
import { ViewerOverlay } from "./overlay";

declare global {
  interface Window {
    /** Dev builds only: the viewer's link to the engine, for the end-to-end checks. */
    renderlyViewer?: EngineLink;
    /** Dev builds only: the viewer overlay (handles), for the end-to-end checks. */
    renderlyOverlay?: ViewerOverlay;
  }
}

/** The zoom menu: each entry is an action (see editor-actions.ts). */
const ZOOMS: { label: string; zoom: number | null; action: string }[] = [
  { label: "Fit", zoom: null, action: "viewer.fit" },
  { label: "25%", zoom: 0.25, action: "viewer.zoom25" },
  { label: "50%", zoom: 0.5, action: "viewer.zoom50" },
  { label: "100%", zoom: 1, action: "viewer.zoom100" },
  { label: "200%", zoom: 2, action: "viewer.zoom200" },
];

const hex = (color: string) => Number.parseInt(color.replace("#", ""), 16);

/**
 * The eyedropper's pick: the one selected picture clip's own colour under `point` of the frame
 * becomes its key colour, and its key is turned on, as one undo step. Returns why it could not.
 */
async function pickKeyColour(
  store: ProjectStore,
  view: ViewStore,
  link: EngineLink | null,
  point: { x: number; y: number },
): Promise<string | null> {
  if (!link) return "The preview is not ready yet.";
  const id = view.get().sequence;
  const sequence = store.project.sequences.find((s) => s.id === id) ?? store.project.sequences[0];
  const selected = new Set(view.get().selection);
  const clips =
    sequence?.tracks
      .filter((track) => track.kind === "video" && !track.locked)
      .flatMap((track) => track.clips)
      .filter((clip) => selected.has(clip.id)) ?? [];
  const clip = clips[0];
  if (clips.length !== 1 || !clip) return "Select one clip to pick its key colour.";
  const picked = await link.pickKeyColour(clip.id, point.x, point.y);
  if (!picked.ok) return picked.reason;
  const set = (field: string, value: unknown) =>
    store.dispatch({
      type: "component.setMany",
      payload: { clips: [clip.id], component: "chromaKey", field, value },
    }).ok;
  const done = store.transaction(
    "Pick key colour",
    () => set("color", picked.color) && set("enabled", true),
  );
  return done ? null : "The key colour could not be set.";
}

/** The master meter shows the left and right sides. */
const masterLevels = (state: MeterState) => state.master;

export function Viewer({
  store,
  project,
  view,
  status,
  luts,
}: {
  store: ProjectStore;
  project: Project;
  view: ViewStore;
  status: MediaStatus;
  luts: ProjectLuts;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const timecode = useRef<HTMLSpanElement>(null);
  const [link, setLink] = useState<EngineLink | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  const pan = useRef({ x: 0, y: 0 });
  const zoomNow = useRef<number | null>(null);
  zoomNow.current = zoom;
  const stage = useRef<HTMLDivElement>(null);
  const overlay = useRef<ViewerOverlay | null>(null);
  const linkNow = useRef<EngineLink | null>(null);
  const [meterLink] = useState(() => () => linkNow.current);
  const [overlays, setOverlays] = useState({ safeArea: false, thirds: false });
  const [matte, setMatte] = useState(false);
  const [picking, setPicking] = useState(false);
  const toast = useToast();
  const latestToast = useRef(toast);
  latestToast.current = toast;
  const actions = useActions();

  const playing = useSyncExternalStore(
    (listener) => view.select((s) => s.playing, listener),
    () => view.get().playing,
  );
  const source = useSyncExternalStore(
    (listener) => view.select((s) => s.source, listener),
    () => view.get().source,
  );
  const sourceItem = source ? project.media.find((m) => m.id === source.media) : undefined;

  // The zoom actions reach the viewer through the registry.
  useEffect(() => {
    actions.attach({
      viewer: {
        zoom,
        setZoom: (next) => {
          pan.current = { x: 0, y: 0 };
          setZoom(next);
        },
        ...overlays,
        setOverlay: (change) => setOverlays((current) => ({ ...current, ...change })),
        matte,
        setMatte,
        picking,
        setPicking,
      },
    });
    if (overlay.current) {
      overlay.current.safeArea = overlays.safeArea;
      overlay.current.thirds = overlays.thirds;
      overlay.current.picking = picking;
      overlay.current.invalidate();
    }
  }, [actions, zoom, overlays, matte, picking]);

  // The matte view goes through the engine: the selected clip's layer drawn as its alpha.
  useEffect(() => {
    link?.setMatteView(matte);
  }, [link, matte]);

  // Handles over the picture: move, scale and rotate the selected clips.
  useEffect(() => {
    if (!stage.current) return;
    const created = new ViewerOverlay(stage.current, {
      store,
      view,
      viewer: () => ({ zoom: zoomNow.current, pan: pan.current }),
      readOnly: () => actions.ctx.readOnly,
      onError: (message) => latestToast.current(message, { kind: "danger" }),
      pause: () => void linkNow.current?.pause(),
      onPick: (point) => {
        setPicking(false);
        void pickKeyColour(store, view, linkNow.current, point).then((problem) => {
          if (problem) latestToast.current(problem);
        });
      },
      onPickCancel: () => setPicking(false),
    });
    overlay.current = created;
    if (import.meta.env.DEV) window.renderlyOverlay = created;
    return () => {
      created.destroy();
      overlay.current = null;
      if (window.renderlyOverlay === created) delete window.renderlyOverlay;
    };
  }, [store, view, actions]);
  useEffect(() => () => actions.attach({ viewer: null }), [actions]);

  // The engine: created once per project session. The canvas is handed to its worker for good.
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let created: EngineLink | null = null;
    let cancelled = false;
    // Tests only: `slow-start=<ms>` on the page holds the engine's first load back, as a slow
    // machine (software rendering) does, so a check that acts before the engine is up shows on a
    // fast one.
    const slowStart = Number(new URLSearchParams(location.search).get("slow-start") ?? 0);
    createPreview(element)
      .then(async (preview) => {
        if (cancelled) return preview.dispose();
        created = new EngineLink(
          preview,
          store,
          view,
          status,
          (message) => latestToast.current(message, { kind: "danger" }),
          luts,
        );
        preview.onError((message) => latestToast.current(message, { kind: "danger" }));
        if (import.meta.env.DEV) window.renderlyViewer = created;
        if (slowStart > 0) await new Promise((resolve) => setTimeout(resolve, slowStart));
        await created.start();
        setLink(created);
        linkNow.current = created;
        actions.attach({ link: created });
      })
      .catch((error: unknown) => setFailed(error instanceof Error ? error.message : String(error)));
    return () => {
      cancelled = true;
      actions.attach({ link: null });
      created?.dispose();
      if (window.renderlyViewer === created) delete window.renderlyViewer;
    };
  }, [store, view, status, actions, luts]);

  // How the picture sits: fitted or zoomed, panned, on the viewer colour of the theme.
  useEffect(() => {
    if (!link) return;
    const apply = () => {
      link.setView({ zoom, pan: pan.current }, hex(colors[resolvedTheme()].viewer));
      overlay.current?.invalidate();
    };
    apply();
    return onThemeChange(apply);
  }, [link, zoom]);

  // Timecode: written straight into the DOM on every playhead change.
  const sequence =
    project.sequences.find((s) => s.id === view.get().sequence) ?? project.sequences[0];
  const fps = sequence?.fps;
  useEffect(() => {
    if (!fps) return;
    const write = (t: number) => {
      if (timecode.current) timecode.current.textContent = formatTimecode(t, fps);
    };
    write(view.get().playhead);
    return view.select((s) => s.playhead, write);
  }, [view, fps]);

  const zoomLabel = ZOOMS.find((z) => z.zoom === zoom)?.label ?? "Fit";

  return (
    <section className="r-panel r-panel--viewer editor__viewer" aria-label="Viewer">
      <div className="r-panel__header viewer__header">
        <h2 className="text-body-strong viewer__title">Viewer</h2>
        {sourceItem && (
          <span className="viewer__source text-caption" role="status">
            <Icon name="source-preview" />
            Source: {sourceItem.name}
          </span>
        )}
        {sourceItem && <ActionTextButton id="viewer.showSequence" />}
        <span className="r-toolbar__spacer" />
        <ActionButton id="viewer.matte" />
        <ActionButton id="viewer.safeArea" />
        <ActionButton id="viewer.thirds" />
        <MenuButton
          label={
            <>
              {zoomLabel}
              <Icon name="chevron-down" />
            </>
          }
          aria-label={`Zoom: ${zoomLabel}`}
          tooltip="Zoom"
          className="r-button r-button--ghost r-button--sm"
          items={ZOOMS.map((option) => actionItem(actions, option.action))}
        />
      </div>
      <div
        ref={stage}
        className={`viewer__stage${zoom === null ? "" : " viewer__stage--zoomed"}`}
        onPointerDown={(event) => {
          if (zoom === null || !link || picking) return;
          const start = { x: event.clientX, y: event.clientY, pan: { ...pan.current } };
          const ratio = devicePixelRatio || 1;
          const target = event.currentTarget;
          target.setPointerCapture(event.pointerId);
          const move = (e: PointerEvent) => {
            pan.current = {
              x: start.pan.x + (e.clientX - start.x) * ratio,
              y: start.pan.y + (e.clientY - start.y) * ratio,
            };
            link.setView({ zoom, pan: pan.current }, hex(colors[resolvedTheme()].viewer));
            overlay.current?.invalidate();
          };
          const up = () => {
            target.removeEventListener("pointermove", move);
            target.removeEventListener("pointerup", up);
          };
          target.addEventListener("pointermove", move);
          target.addEventListener("pointerup", up);
        }}
      >
        <canvas ref={canvas} className="viewer__canvas" aria-label="Picture" />
        {failed && (
          <p className="viewer__message" role="alert">
            The preview cannot start: {failed}
          </p>
        )}
      </div>
      <div className="viewer__transport" role="group" aria-label="Transport">
        <span className="viewer__timecode r-tabular" ref={timecode} aria-label="Playhead" />
        <span className="r-toolbar__spacer" />
        <ActionButton id="playback.start" />
        <ActionButton id="playback.previousCut" />
        <ActionButton id="playback.frameBack" />
        <ActionButton id={playing ? "playback.pause" : "playback.play"} size="md" />
        <ActionButton id="playback.frameForward" />
        <ActionButton id="playback.nextCut" />
        <ActionButton id="playback.loop" />
        <span className="r-toolbar__spacer" />
        <LevelMeter
          link={meterLink}
          levels={masterLevels}
          className="viewer__meter"
          label="Master level, left and right"
        />
        <span className="viewer__duration r-tabular" aria-label="Duration">
          {sequence && fps
            ? formatTimecode(sourceItem ? sourceItem.duration : sequenceDuration(sequence), fps)
            : ""}
        </span>
      </div>
    </section>
  );
}

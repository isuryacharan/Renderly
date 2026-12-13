// The viewer panel: the engine's canvas (rendered in a worker), fit and zoom, panning when zoomed,
// and the transport. The timecode follows the playhead through a ref, not React state.

import type { ProjectLuts } from "../colour/luts";
import {
  formatTimecode,
  motionBlurOn,
  previewSamples,
  sequenceDuration,
  type Project,
  type ProjectStore,
  type ViewStore,
} from "@renderly/core";
import { createPreview, type PreviewScale } from "@renderly/engine";
import { colors } from "@renderly/ui/tokens";
import { budgets, device, setDevice, withGpu } from "@renderly/media";
import { Button, Icon, MenuButton, useToast } from "@renderly/ui/react";
import { ActionButton, ActionTextButton, actionItem, useActions } from "../actions/react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { MediaStatus } from "../editor/media-status";
import { onThemeChange, resolvedTheme } from "../theme";
import { LevelMeter } from "./LevelMeter";
import { LoudnessReadout } from "./LoudnessReadout";
import type { MeterState } from "./meters";
import { EngineLink } from "./link";
import { ViewerOverlay } from "./overlay";
import { AlignMenu, useLayoutTools } from "./LayoutTools";
import { VoiceOverNotice } from "../audio/VoiceOverBar";
import { PersonNotice } from "../ai/PersonNotice";
import { notePersons } from "../ai/inputs";
import { ProxySuggestionBanner, ProxyToggle } from "../proxies/ProxyControls";
import { LagWatch, projectProxies } from "../proxies/proxies";
import type { TextEditor } from "./text-edit/editor";
import { t } from "../i18n";
import { diagnostics } from "../diagnostics";
import { PerformanceHud, StatsFeed } from "./PerformanceHud";
import { AutoQuality, savedQuality, saveQuality, type QualitySetting } from "./quality";
import { GIVE_UP_MS, GpuHealth, NOTICE_MS, type GpuState } from "../gpu/health";
import { ViewerGpuNotice } from "../gpu/GpuMessage";
import { webgl2Available } from "../gpu/webgl";

declare global {
  interface Window {
    /** Dev builds only: the viewer's link to the engine, for the end-to-end checks. */
    renderlyViewer?: EngineLink;
    /** Dev builds only: the viewer overlay (handles), for the end-to-end checks. */
    renderlyOverlay?: ViewerOverlay;
    /** Dev builds only: how the preview's GPU context is doing (decision record 0021). */
    renderlyGpu?: GpuHealth;
    /** Dev builds only: the viewer's text tool (S4.4), for the end-to-end checks. */
    renderlyTextEdit?: TextEditor;
    /** Dev builds only: times the preview was started again after a failure (decision 0022). */
    renderlyViewerRestarts?: number;
  }
}

/**
 * A preview that fails is started again from the project (decision 0022), but not endlessly:
 * after this many failures within RESTART_WINDOW_MS it is left off until the person starts it.
 */
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 120_000;

/** The zoom menu: each entry is an action (see editor-actions.ts). */
const ZOOMS: { label: string; zoom: number | null; action: string }[] = [
  { label: t("editor.viewer.fit"), zoom: null, action: "viewer.fit" },
  { label: "25%", zoom: 0.25, action: "viewer.zoom25" },
  { label: "50%", zoom: 0.5, action: "viewer.zoom50" },
  { label: "100%", zoom: 1, action: "viewer.zoom100" },
  { label: "200%", zoom: 2, action: "viewer.zoom200" },
];

const hex = (color: string) => Number.parseInt(color.replace("#", ""), 16);

/** Why this page cannot show the viewer full screen, or null when it can (spec §9.2). */
function fullscreenUnavailable(): string | null {
  if (typeof document === "undefined") return t("editor.viewer.fullscreenUnavailable");
  const supported =
    typeof document.documentElement.requestFullscreen === "function" &&
    document.fullscreenEnabled !== false;
  return supported ? null : t("editor.viewer.fullscreenUnavailable");
}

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
  if (!link) return t("editor.viewer.notReady");
  const id = view.get().sequence;
  const sequence = store.project.sequences.find((s) => s.id === id) ?? store.project.sequences[0];
  const selected = new Set(view.get().selection);
  const clips =
    sequence?.tracks
      .filter((track) => track.kind === "video" && !track.locked)
      .flatMap((track) => track.clips)
      .filter((clip) => selected.has(clip.id)) ?? [];
  const clip = clips[0];
  if (clips.length !== 1 || !clip) return t("editor.viewer.selectOneToPick");
  const picked = await link.pickKeyColour(clip.id, point.x, point.y);
  if (!picked.ok) return picked.reason;
  const set = (field: string, value: unknown) =>
    store.dispatch({
      type: "component.setMany",
      payload: { clips: [clip.id], component: "chromaKey", field, value },
    }).ok;
  const done = store.transaction(
    t("editor.viewer.pickKeyColour"),
    () => set("color", picked.color) && set("enabled", true),
  );
  return done ? null : t("editor.viewer.keyColourFailed");
}

/** The master meter shows the left and right sides. */
const masterLevels = (state: MeterState) => state.master;

/** Tries at starting the engine when it finds no GPU context although WebGL is there. */
const START_ATTEMPTS = 4;

/** The quality menu: each entry is an action (see app-actions.ts). */
const QUALITIES: { setting: QualitySetting; action: string }[] = [
  { setting: "auto", action: "viewer.qualityAuto" },
  { setting: 1, action: "viewer.qualityFull" },
  { setting: 0.5, action: "viewer.qualityHalf" },
  { setting: 0.25, action: "viewer.qualityQuarter" },
];

const scaleName = (scale: PreviewScale) =>
  scale === 1
    ? t("app.quality.full")
    : scale === 0.5
      ? t("app.quality.half")
      : t("app.quality.quarter");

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
  // Each start of the preview gets a new canvas (a canvas is handed to one worker for good).
  const [generation, setGeneration] = useState(0);
  const failures = useRef<number[]>([]);
  /** The preview failed too often and was left off: why. */
  const [stopped, setStopped] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  const pan = useRef({ x: 0, y: 0 });
  const zoomNow = useRef<number | null>(null);
  zoomNow.current = zoom;
  const stage = useRef<HTMLDivElement>(null);
  const overlay = useRef<ViewerOverlay | null>(null);
  const linkNow = useRef<EngineLink | null>(null);
  const [meterLink] = useState(() => () => linkNow.current);
  const [overlays, setOverlays] = useState({ safeArea: false, thirds: false });
  useLayoutTools(overlay);
  const [matte, setMatte] = useState(false);
  const [picking, setPicking] = useState(false);
  // The magnifier (S6.4): the frame's own pixels under the pointer, and the centre one's value.
  const [magnifier, setMagnifier] = useState(false);
  const [magnified, setMagnified] = useState<MagnifiedPixel | null>(null);
  // Full screen (spec §9.2): the whole panel, so the transport stays usable; Escape leaves.
  const panel = useRef<HTMLElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenWhyNot] = useState(fullscreenUnavailable);
  const toast = useToast();
  const latestToast = useRef(toast);
  latestToast.current = toast;
  const actions = useActions();
  // Preview quality and the performance HUD (S2.11).
  const [quality, setQuality] = useState<QualitySetting>(savedQuality);
  // Auto starts smaller on a low-spec device (decision 0022) and goes up when playback is smooth.
  const [autoScale, setAutoScale] = useState<PreviewScale>(() => budgets().previewScaleStart);
  const [hud, setHud] = useState(false);
  const [feed] = useState(() => new StatsFeed());
  const [auto] = useState(() => new AutoQuality(budgets().previewScaleStart));
  const qualityNow = useRef(quality);
  qualityNow.current = quality;
  // The GPU context (decision record 0021): lost and back, lost again and again, or gone.
  const [health] = useState(() => new GpuHealth());
  const [gpu, setGpu] = useState<GpuState>("ok");
  // Starts that found no GPU context while WebGL is there, in a row (each on a new canvas).
  const startAttempts = useRef(0);
  const chosen: PreviewScale = quality === "auto" ? autoScale : quality;
  // After repeated losses the preview asks less of the graphics processor: at most 1/2 size.
  const scale: PreviewScale = gpu !== "gone" && health.lowerQuality && chosen === 1 ? 0.5 : chosen;

  const playing = useSyncExternalStore(
    (listener) => view.select((s) => s.playing, listener),
    () => view.get().playing,
  );
  const source = useSyncExternalStore(
    (listener) => view.select((s) => s.source, listener),
    () => view.get().source,
  );
  // A suggestion's copy of the sequence (S16.2), while the person looks at it.
  const suggested = useSyncExternalStore(
    (listener) => view.select((s) => s.suggestion, listener),
    () => view.get().suggestion,
  );
  // Record mode (S5.2): shown loudly over the picture, with a word and an icon.
  const recording = useSyncExternalStore(
    (listener) => view.select((s) => s.record, listener),
    () => view.get().record,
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
        fullscreen,
        setFullscreen: (on) => {
          if (on && !document.fullscreenElement) {
            panel.current?.requestFullscreen().catch(() => {
              latestToast.current(t("editor.viewer.fullscreenRefused"), { kind: "danger" });
            });
          } else if (!on && document.fullscreenElement) {
            void document.exitFullscreen().catch(() => {});
          }
        },
        fullscreenUnavailable: fullscreenWhyNot,
        magnifier,
        setMagnifier,
      },
    });
    if (overlay.current) {
      overlay.current.safeArea = overlays.safeArea;
      overlay.current.thirds = overlays.thirds;
      overlay.current.picking = picking;
      overlay.current.invalidate();
    }
  }, [actions, zoom, overlays, matte, picking, fullscreen, fullscreenWhyNot, magnifier]);

  // The browser decides when full screen starts and ends (Escape leaves it): follow it.
  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const sync = () => setFullscreen(document.fullscreenElement === element);
    document.addEventListener("fullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      if (document.fullscreenElement === element) void document.exitFullscreen().catch(() => {});
    };
  }, []);

  useEffect(() => {
    actions.attach({
      preview: {
        hud,
        setHud,
        quality,
        setQuality: (next) => {
          saveQuality(next);
          auto.reset(budgets().previewScaleStart);
          setAutoScale(budgets().previewScaleStart);
          setQuality(next);
        },
      },
    });
  }, [actions, hud, quality, auto]);
  useEffect(() => () => actions.attach({ preview: null }), [actions]);

  // The engine's stats: the HUD shows them, and Auto quality reads them. Export renders in its
  // own worker at full size, so nothing here reaches it.
  useEffect(() => {
    if (!link) return;
    let live = true;
    // Footage the preview cannot keep up with: suggest proxies (decision 0048).
    const lag = new LagWatch();
    link.preview.onStats((stats) => {
      if (!live) return;
      feed.set(stats);
      notePersons(stats.persons);
      if (lag.update(stats)) projectProxies?.noteLag();
      if (qualityNow.current !== "auto") return;
      const sequence = store.project.sequences.find((s) => s.id === view.get().sequence);
      const fps = sequence ? sequence.fps[0] / sequence.fps[1] : 30;
      const before = auto.scale;
      const next = auto.update(stats, fps);
      if (next !== null && next < before) projectProxies?.noteLag();
      if (next !== null) setAutoScale(next);
    });
    return () => {
      live = false;
    };
  }, [link, feed, auto, store, view]);

  useEffect(() => {
    link?.preview.setPreviewScale(scale);
  }, [link, scale]);

  // GPU context losses: said in the viewer, and given up on when the context does not come back.
  useEffect(() => {
    if (!link) return;
    let live = true;
    const timers: number[] = [];
    const later = (ms: number) =>
      timers.push(window.setTimeout(() => live && setGpu(health.state), ms));
    link.preview.onContext((lost) => {
      if (!live) return;
      setGpu(lost ? health.lost() : health.restored());
      if (lost) diagnostics.record({ kind: "gpu", state: "lost" });
      if (lost) later(GIVE_UP_MS + 50);
      later(NOTICE_MS + 50);
    });
    return () => {
      live = false;
      for (const timer of timers) clearTimeout(timer);
    };
  }, [link, health]);

  // The health outlives each preview (a restart makes a new one), and so does the checks' handle.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    window.renderlyGpu = health;
    return () => {
      if (window.renderlyGpu === health) delete window.renderlyGpu;
    };
  }, [health]);

  // The magnifier follows the pointer over the picture; the renderer draws it and reads the pixel.
  useEffect(() => {
    const element = stage.current;
    if (!link || !element || !magnifier) {
      setMagnified(null);
      return;
    }
    const c = colors[resolvedTheme()];
    const loupe = {
      grid: hexRgb(c.scopeGraticule),
      edge: hexRgb(c.selection),
      outside: hexRgb(c.viewer),
    };
    const stop = link.preview.onMagnifierValue((value) => setMagnified(value));
    const move = (e: PointerEvent) =>
      link.preview.setMagnifier(overlay.current?.framePointOf(e) ?? null, loupe);
    const leave = () => link.preview.setMagnifier(null, loupe);
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerleave", leave);
    return () => {
      stop();
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerleave", leave);
      link.preview.setMagnifier(null, loupe);
    };
  }, [link, magnifier]);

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
      fonts: () => actions.ctx.fonts?.provider ?? null,
      onTextEditChange: () => actions.changed(),
    });
    overlay.current = created;
    // The text tool (S4.4): its state is read live, so the context stays current.
    const text = created.text;
    actions.attach({
      textEditing: {
        get active() {
          return text.active;
        },
        get clip() {
          return text.clip;
        },
        selection: () => text.selection(),
        whyNot: () => text.whyNot(text.selectedText()),
        start: () => text.start(),
        commit: () => text.commit(),
        cancel: () => text.cancel(),
        setStyle: (style, clear) => text.setStyle(style, clear),
        toggle: (which) => text.toggle(which),
        undo: () => text.undo(),
        redo: () => text.redo(),
        canUndo: () => text.session?.canUndo ?? false,
        canRedo: () => text.session?.canRedo ?? false,
        selectAll: () => text.selectAll(),
      },
    });
    if (import.meta.env.DEV) window.renderlyTextEdit = text;
    if (import.meta.env.DEV) window.renderlyOverlay = created;
    return () => {
      actions.attach({ textEditing: null });
      created.destroy();
      overlay.current = null;
      if (window.renderlyOverlay === created) delete window.renderlyOverlay;
      if (window.renderlyTextEdit === text) delete window.renderlyTextEdit;
    };
  }, [store, view, actions]);
  useEffect(() => () => actions.attach({ viewer: null }), [actions]);

  // The engine: created once per project session, and again when it fails (decision 0022). The
  // canvas is handed to its worker for good, so each start has a canvas of its own.
  useEffect(() => {
    const element = canvas.current;
    if (!element || stopped !== null) return;
    let created: EngineLink | null = null;
    let cancelled = false;
    /** A worker died: dispose this preview and start another from the project, within limits. */
    const restart = (reason: string) => {
      if (cancelled) return;
      cancelled = true;
      view.set({ playing: false });
      const now = performance.now();
      failures.current = [...failures.current.filter((at) => now - at < RESTART_WINDOW_MS), now];
      if (import.meta.env.DEV)
        window.renderlyViewerRestarts = (window.renderlyViewerRestarts ?? 0) + 1;
      if (failures.current.length >= MAX_RESTARTS) {
        diagnostics.record({ kind: "preview", state: "stopped", message: reason });
        setStopped(reason);
        return;
      }
      diagnostics.record({ kind: "preview", state: "restarted", message: reason });
      latestToast.current(t("app.recover.viewer", { reason }));
      setGeneration((g) => g + 1);
    };
    // Tests only: `slow-start=<ms>` on the page holds the engine's first load back, as a slow
    // machine (software rendering) does, so a check that acts before the engine is up shows on a
    // fast one.
    const slowStart = Number(new URLSearchParams(location.search).get("slow-start") ?? 0);
    let retry = 0;
    createPreview(element, { device: device() })
      .then(async (preview) => {
        if (cancelled) return preview.dispose();
        startAttempts.current = 0;
        // A new preview has a new context: a loss its predecessor did not see the end of is over.
        setGpu(health.restored());
        preview.onFailure(restart);
        // The GPU's own figures refine the budgets (a software GPU starts Auto at half size).
        preview.onGpu((gpu) => {
          const before = budgets().previewScaleStart;
          const after = setDevice(withGpu(device(), gpu)).previewScaleStart;
          if (after < before && auto.scale > after) {
            auto.reset(after);
            setAutoScale(after);
          }
        });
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
      .catch((error: unknown) => {
        if (cancelled) return;
        // No GPU context for the renderer. The graphics process is most likely restarting (decision
        // 0021), and until it has there is no WebGL at all: try again on a new canvas, a little
        // later each time. These tries are not worker failures (decision 0022) and do not count
        // towards stopping the preview.
        if (startAttempts.current < START_ATTEMPTS - 1) {
          startAttempts.current++;
          setGpu("lost");
          const wait = 500 * startAttempts.current;
          retry = window.setTimeout(() => setGeneration((g) => g + 1), wait);
        } else if (!webgl2Available()) {
          // Still none: the browser has turned graphics off for the page.
          setGpu("gone");
          diagnostics.record({ kind: "gpu", state: "off" });
        } else {
          startAttempts.current = 0;
          setGpu("ok");
          setFailed(error instanceof Error ? error.message : String(error));
        }
      });
    return () => {
      cancelled = true;
      clearTimeout(retry);
      actions.attach({ link: null });
      setLink(null);
      linkNow.current = null;
      created?.dispose();
      if (window.renderlyViewer === created) delete window.renderlyViewer;
    };
  }, [store, view, status, actions, luts, generation, stopped, auto]);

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
    suggested?.project.sequences.find((s) => s.id === suggested.sequence) ??
    project.sequences.find((s) => s.id === view.get().sequence) ??
    project.sequences[0];
  // Inside an open compound clip (S7.2) the picture is the compound's alone: the header says so.
  const insideName = !suggested && view.get().nest.length > 0 ? (sequence?.name ?? "") : null;
  const fps = sequence?.fps;
  useEffect(() => {
    if (!fps) return;
    const write = (t: number) => {
      if (timecode.current) timecode.current.textContent = formatTimecode(t, fps);
    };
    write(view.get().playhead);
    return view.select((s) => s.playhead, write);
  }, [view, fps]);

  const zoomLabel = ZOOMS.find((z) => z.zoom === zoom)?.label ?? t("editor.viewer.fit");
  const baseQualityLabel =
    quality === "auto" ? t("app.quality.autoAt", { scale: scaleName(scale) }) : scaleName(quality);
  // Motion blur takes fewer samples below full quality (decision 0039); the label says so.
  const blurTotal = sequence && motionBlurOn(sequence) ? sequence.motionBlur.samples : 0;
  const blurShown = previewSamples(blurTotal, scale);
  const blurCut = blurTotal > 0 && blurShown < blurTotal;
  const qualityLabel = blurCut
    ? `${baseQualityLabel} · ${t("app.quality.blur", { shown: blurShown, total: blurTotal })}`
    : baseQualityLabel;

  return (
    <section
      ref={panel}
      className="r-panel r-panel--viewer editor__viewer"
      aria-label={t("editor.panel.viewer")}
    >
      <div className="r-panel__header viewer__header">
        <h2 className="text-body-strong viewer__title">{t("editor.panel.viewer")}</h2>
        {sourceItem && (
          <span className="viewer__source text-caption" role="status">
            <Icon name="source-preview" />
            {t("editor.viewer.source", { name: sourceItem.name })}
          </span>
        )}
        {sourceItem && <ActionTextButton id="viewer.showSequence" />}
        {!sourceItem && suggested && (
          <span className="viewer__source text-caption" role="status">
            <Icon name="automation" />
            {t("suggestion.viewing")}
          </span>
        )}
        {!sourceItem && insideName !== null && (
          <span className="viewer__source text-caption" role="status">
            <Icon name="compound" />
            {t("compound.viewing", { name: insideName })}
          </span>
        )}
        <span className="r-toolbar__spacer" />
        <ActionButton id="keyframes.record" />
        <ActionButton id="viewer.magnifier" />
        <ActionButton id="viewer.matte" />
        <ActionButton id="viewer.safeArea" />
        <ActionButton id="viewer.thirds" />
        <ActionButton id="viewer.rulers" />
        <AlignMenu view={view} />
        <ActionButton id="viewer.hud" />
        <ProxyToggle />
        <MenuButton
          label={
            <>
              {qualityLabel}
              <Icon name="chevron-down" />
            </>
          }
          aria-label={t("app.quality.button", { quality: qualityLabel })}
          tooltip={
            blurCut
              ? t("app.quality.blurNote", { shown: blurShown, total: blurTotal })
              : t("app.quality.menu")
          }
          className="r-button r-button--ghost r-button--sm"
          items={QUALITIES.map((option) => actionItem(actions, option.action))}
        />
        <MenuButton
          label={
            <>
              {zoomLabel}
              <Icon name="chevron-down" />
            </>
          }
          aria-label={t("editor.viewer.zoomIs", { zoom: zoomLabel })}
          tooltip={t("editor.viewer.zoom")}
          className="r-button r-button--ghost r-button--sm"
          items={ZOOMS.map((option) => actionItem(actions, option.action))}
        />
        <ActionButton id={fullscreen ? "viewer.exitFullscreen" : "viewer.fullscreen"} />
      </div>
      <ProxySuggestionBanner />
      <div
        ref={stage}
        className={`viewer__stage${zoom === null ? "" : " viewer__stage--zoomed"}${
          recording ? " viewer__stage--recording" : ""
        }`}
        onPointerDown={(event) => {
          if (zoom === null || !link || picking) return;
          const start = { x: event.clientX, y: event.clientY, pan: { ...pan.current } };
          // Pan is in the picture's device pixels: window pixels times the ratio, at any
          // interface scale (pointer positions are window pixels).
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
        <canvas
          key={generation}
          ref={canvas}
          className="viewer__canvas"
          role="img"
          aria-label={t("editor.viewer.picture")}
        />
        {recording && (
          <span className="viewer__record text-caption" role="status">
            <Icon name="record" />
            {t("editor.viewer.recording")}
          </span>
        )}
        {hud && (
          <PerformanceHud
            feed={feed}
            scale={scale}
            auto={quality === "auto"}
            blur={blurTotal > 0 ? { shown: blurShown, total: blurTotal } : null}
          />
        )}
        {magnifier && magnified && (
          <div
            className="viewer__magnifier text-caption"
            role="status"
            aria-label={t("scopes.magnifier.label")}
          >
            <p>{magnifiedWords(magnified)}</p>
            <p>{t("scopes.magnifier.pixel", { x: magnified.texel[0], y: magnified.texel[1] })}</p>
          </div>
        )}
        <VoiceOverNotice />
        <PersonNotice />
        <ViewerGpuNotice state={gpu} recent={health.recent} />
        {failed && (
          <p className="viewer__message" role="alert">
            {t("editor.viewer.cannotStart", { message: failed })}
          </p>
        )}
        {stopped !== null && (
          <div className="viewer__message" role="alert">
            <p>
              <Icon name="warning" />
              {t("app.recover.viewerStopped", { reason: stopped })}
            </p>
            <Button
              size="sm"
              onClick={() => {
                failures.current = [];
                setStopped(null);
                setGeneration((g) => g + 1);
              }}
            >
              {t("app.recover.viewerRestart")}
            </Button>
          </div>
        )}
      </div>
      <div className="viewer__transport" role="group" aria-label={t("editor.viewer.transport")}>
        <span
          className="viewer__timecode r-tabular"
          ref={timecode}
          role="timer"
          aria-label={t("editor.viewer.playhead")}
        />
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
          label={t("editor.viewer.masterLevel")}
        />
        <LoudnessReadout link={meterLink} />
        <ActionButton id="loudness.open" />
        <span
          className="viewer__duration r-tabular"
          role="note"
          aria-label={t("editor.viewer.duration")}
        >
          {sequence && fps
            ? formatTimecode(sourceItem ? sourceItem.duration : sequenceDuration(sequence), fps)
            : ""}
        </span>
      </div>
    </section>
  );
}

interface MagnifiedPixel {
  rgb: [number, number, number];
  texel: [number, number];
}

const hexRgb = (hex: string): [number, number, number] => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

/** The pixel's value as 8-bit code values (as the frame holds it: may pass 0 or 255) and its luma. */
function magnifiedWords({ rgb }: MagnifiedPixel): string {
  const [r, g, b] = rgb.map((v) => Math.round(v * 255)) as [number, number, number];
  const y = Math.round((0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) * 255);
  return t("scopes.magnifier.value", { r, g, b, y });
}

// The scopes panel (S6.4): histogram, waveform, RGB parade and vectorscope of the frame on screen,
// stacked in that order. The render worker computes them on the GPU from each presented frame and
// sends small pictures; each canvas here draws the newest once per display frame. While the panel
// is hidden, or no scope is chosen, the renderer is told so and does no scope work.

import type { EngineLink } from "../viewer/link";
import type { ScopeColours, ScopeFrame, ScopeKind } from "@renderly/engine";
import { cssZoom } from "@renderly/ui/react";
import { colors } from "@renderly/ui/tokens";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActionButton, useActions } from "../actions/react";
import { onCanvasRestored } from "../gpu/canvas-loss";
import { t } from "../i18n";
import { drawScope, Picture } from "./draw";
import type { ScopeChoice } from "./settings";

const hexRgb = (hex: string): [number, number, number] => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

/** The colours of the traces, from the tokens (the same in both themes). */
export function scopeColours(): ScopeColours {
  const c = colors.dark;
  return {
    trace: hexRgb(c.scopeTrace),
    red: hexRgb(c.scopeRed),
    green: hexRgb(c.scopeGreen),
    blue: hexRgb(c.scopeBlue),
  };
}

/** The newest frame of scopes, and a count that changes with each one. */
export class ScopeFeed {
  frame: ScopeFrame | null = null;
  version = 0;
  /** Frames received, for the checks: how often the scopes were updated. */
  received = 0;

  set(frame: ScopeFrame): void {
    this.frame = frame;
    this.version++;
    this.received++;
  }
}

/** Each scope's name and what it shows, in words (for its canvas's accessible name). */
const words = (kind: ScopeKind): { name: string; label: string } =>
  ({
    histogram: { name: t("scopes.histogram"), label: t("scopes.histogram.label") },
    waveform: { name: t("scopes.waveform"), label: t("scopes.waveform.label") },
    parade: { name: t("scopes.parade"), label: t("scopes.parade.label") },
    vectorscope: { name: t("scopes.vectorscope"), label: t("scopes.vectorscope.label") },
  })[kind];

export function ScopesPanel({
  link,
  visible,
  choice,
}: {
  link: EngineLink | null;
  /** The panel is on screen; hidden, the renderer is told to stop. */
  visible: boolean;
  choice: ScopeChoice;
}) {
  const kinds = useSyncExternalStore(
    (listener) => choice.subscribe(listener),
    () => choice.current,
  );
  const [feed] = useState(() => new ScopeFeed());

  useEffect(() => {
    if (!link) return;
    if (!visible || kinds.length === 0) {
      link.preview.setScopes(null);
      return;
    }
    const stop = link.preview.onScopes((frame) => feed.set(frame));
    link.preview.setScopes({ kinds: [...kinds] });
    if (import.meta.env.DEV) window.renderlyScopes = feed;
    return () => {
      stop();
      link.preview.setScopes(null);
      if (window.renderlyScopes === feed) delete window.renderlyScopes;
    };
  }, [link, visible, kinds, feed]);

  return (
    <>
      <div className="r-panel__header scopes__header">
        <h2 className="text-body-strong">{t("scopes.title")}</h2>
        <span className="r-toolbar__spacer" />
        <div className="scopes__choice" role="group" aria-label={t("scopes.choose")}>
          <ActionButton id="scopes.histogram" />
          <ActionButton id="scopes.waveform" />
          <ActionButton id="scopes.parade" />
          <ActionButton id="scopes.vectorscope" />
        </div>
      </div>
      <div className="r-panel__body scopes__body">
        {!link ? (
          <p className="r-panel__empty">{t("scopes.waiting")}</p>
        ) : kinds.length === 0 ? (
          <p className="r-panel__empty">{t("scopes.none")}</p>
        ) : (
          visible &&
          kinds.map((kind) => (
            <figure key={kind} className={`scopes__scope scopes__scope--${kind}`}>
              <figcaption className="scopes__name text-caption">{words(kind).name}</figcaption>
              <ScopeCanvas kind={kind} feed={feed} />
            </figure>
          ))
        )}
      </div>
    </>
  );
}

/** The panel with the engine link of the moment (the viewer makes a new one after a restart). */
export function ScopesSection({ visible, choice }: { visible: boolean; choice: ScopeChoice }) {
  const actions = useActions();
  return <ScopesPanel link={actions.ctx.link} visible={visible} choice={choice} />;
}

/** One scope's canvas, redrawn on its own display-frame loop when a new frame or size arrives. */
function ScopeCanvas({ kind, feed }: { kind: ScopeKind; feed: ScopeFeed }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const picture = new Picture();
    const colours = scopeColours();
    let shown: OffscreenCanvas | null = null;
    let drawnVersion = -1;
    let drawnSize = "";
    let frame = 0;
    const loop = () => {
      frame = requestAnimationFrame(loop);
      const dpr = (devicePixelRatio || 1) * cssZoom(element);
      const width = Math.round(element.clientWidth * dpr);
      const height = Math.round(element.clientHeight * dpr);
      const size = `${width}x${height}`;
      if ((feed.version === drawnVersion && size === drawnSize) || width === 0 || height === 0)
        return;
      if (feed.version !== drawnVersion && kind !== "histogram") {
        const image = feed.frame?.[kind];
        if (image) shown = picture.set(kind, image, colours);
      }
      drawnVersion = feed.version;
      drawnSize = size;
      if (element.width !== width || element.height !== height) {
        element.width = width;
        element.height = height;
      }
      const ctx = element.getContext("2d");
      if (ctx) drawScope(ctx, kind, feed.frame, shown, width, height, dpr);
    };
    frame = requestAnimationFrame(loop);
    const stop = onCanvasRestored(element, () => (drawnSize = ""));
    return () => {
      cancelAnimationFrame(frame);
      stop();
    };
  }, [kind, feed]);
  return (
    <canvas ref={canvas} className="scopes__canvas" role="img" aria-label={words(kind).label} />
  );
}

declare global {
  interface Window {
    /** Dev builds only: the scopes panel's feed, for the end-to-end checks. */
    renderlyScopes?: ScopeFeed;
  }
}

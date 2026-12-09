// The word-timing strip of the caption editor (S4.6): the selected page's words drawn on a canvas
// along their (source) time. Click a word to select it; drag a word's edge to retime it (the edge
// between two touching words moves both), one undo step per drag (a store gesture; Escape puts
// it back). Keyboard: Left and Right select words, Shift+Left and Shift+Right move the selected
// word's start by a frame.

import {
  FLICKS_PER_SECOND,
  type CaptionPage,
  type CaptionWordValue,
  type Gesture,
  type ProjectStore,
} from "@renderly/core";
import { cssZoom, localPoint } from "@renderly/ui/react";
import { colors, fonts, spacing, textStyles } from "@renderly/ui/tokens";
import { useEffect, useRef, useState } from "react";
import { onCanvasRestored } from "../gpu/canvas-loss";
import { t } from "../i18n";
import { useUiScale } from "../scale";
import { onThemeChange, resolvedTheme } from "../theme";

const HEIGHT = 56;
/** How near an edge (CSS pixels) the pointer grabs it. */
const GRAB = 5;

interface Axis {
  t0: number;
  t1: number;
}

function axisOf(page: CaptionPage): Axis {
  const span = Math.max(page.end - page.start, FLICKS_PER_SECOND / 10);
  const pad = Math.max(span * 0.08, FLICKS_PER_SECOND / 20);
  return { t0: page.start - pad, t1: page.end + pad };
}

const font = (style: keyof typeof textStyles) => {
  const s = textStyles[style];
  return `${s.fontWeight} ${s.fontSize}px ${fonts[s.family]}`;
};

export function WordStrip({
  store,
  clip,
  page,
  words,
  word,
  onWord,
  readOnly,
  frame,
}: {
  store: ProjectStore;
  clip: string;
  page: CaptionPage;
  words: readonly CaptionWordValue[];
  /** The selected word (an index into `words`), if any. */
  word: number | null;
  onWord: (word: number) => void;
  readOnly: boolean;
  /** One frame of the sequence, in flicks (keyboard nudges). */
  frame: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [theme, setTheme] = useState(resolvedTheme);
  // While dragging, the axis stays where it was when the drag began.
  const frozen = useRef<Axis | null>(null);
  const drag = useRef<{ gesture: Gesture; word: number; edge: "start" | "end" } | null>(null);
  const [hoverEdge, setHoverEdge] = useState(false);

  useEffect(() => onThemeChange(() => setTheme(resolvedTheme())), []);
  // The canvas redraws at a new interface scale.
  useUiScale();
  // A graphics reset blanks the canvas: draw it again.
  const [, setResets] = useState(0);
  useEffect(() => {
    const element = canvas.current;
    return element ? onCanvasRestored(element, () => setResets((n) => n + 1)) : undefined;
  }, []);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const axis = frozen.current ?? axisOf(page);
  const x = (time: number) => ((time - axis.t0) / (axis.t1 - axis.t0)) * width;
  const time = (px: number) =>
    Math.round(axis.t0 + (px / Math.max(1, width)) * (axis.t1 - axis.t0));

  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext("2d");
    if (!element || !ctx || width === 0) return;
    // Device pixels per CSS pixel, the interface scale's zoom included.
    const ratio = devicePixelRatio * cssZoom(element);
    element.width = Math.round(width * ratio);
    element.height = Math.round(HEIGHT * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const c = colors[theme];
    ctx.clearRect(0, 0, width, HEIGHT);
    ctx.fillStyle = c.groove;
    ctx.fillRect(0, HEIGHT / 2, width, 1);
    const top = spacing.space8;
    const h = HEIGHT - spacing.space8 * 2;
    ctx.textBaseline = "middle";
    for (let i = page.from; i < page.to; i++) {
      const w = words[i];
      if (!w) continue;
      const x0 = x(w.start);
      const x1 = Math.max(x0 + 1, x(w.end));
      const selected = i === word;
      ctx.beginPath();
      ctx.roundRect(x0, top, x1 - x0, h, 3);
      ctx.fillStyle = selected ? c.selection : c.clipText;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = selected ? c.selectionEdge : c.border;
      ctx.stroke();
      // Edges are handles: a bar at each end.
      ctx.fillStyle = selected ? c.selectionEdge : c.onClip;
      ctx.fillRect(x0, top, 2, h);
      ctx.fillRect(x1 - 2, top, 2, h);
      const room = x1 - x0 - spacing.space8;
      if (room > 6) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0 + 4, top, room, h);
        ctx.clip();
        ctx.font = font(w.emphasis ? "bodyStrong" : "small");
        ctx.fillStyle = selected ? c.selectionEdge : c.onClip;
        ctx.fillText(w.text, x0 + spacing.space4 + 2, top + h / 2);
        ctx.restore();
      }
    }
  });

  /** The edge under the pointer: a word and which end, preferring a shared boundary. */
  const edgeAt = (px: number): { word: number; edge: "start" | "end" } | null => {
    let best: { word: number; edge: "start" | "end"; d: number } | null = null;
    for (let i = page.from; i < page.to; i++) {
      const w = words[i];
      if (!w) continue;
      for (const edge of ["start", "end"] as const) {
        const d = Math.abs(x(edge === "start" ? w.start : w.end) - px);
        // The start of a word touching the one before stands for the shared boundary.
        if (d <= GRAB && (!best || d < best.d)) best = { word: i, edge, d };
      }
    }
    if (!best) return null;
    const w = words[best.word];
    const previous = words[best.word - 1];
    if (
      best.edge === "end" &&
      w &&
      words[best.word + 1]?.start === w.end &&
      best.word + 1 < page.to
    )
      return { word: best.word + 1, edge: "start" };
    if (best.edge === "start" && previous && previous.end === w?.start)
      return { word: best.word, edge: "start" };
    return { word: best.word, edge: best.edge };
  };

  const wordAt = (px: number): number | null => {
    for (let i = page.from; i < page.to; i++) {
      const w = words[i];
      if (w && px >= x(w.start) - 1 && px <= Math.max(x(w.start) + 2, x(w.end)) + 1) return i;
    }
    return null;
  };

  const local = (event: React.PointerEvent) =>
    canvas.current ? localPoint(canvas.current, event).x : 0;

  return (
    <canvas
      ref={canvas}
      className="captions__strip"
      style={{ height: HEIGHT, cursor: hoverEdge && !readOnly ? "ew-resize" : "default" }}
      tabIndex={0}
      role="img"
      aria-label={`${t("captions.words")}: ${words
        .slice(page.from, page.to)
        .map((w) => w.text)
        .join(" ")}`}
      title={t("captions.wordsHint")}
      onPointerMove={(event) => {
        const px = local(event);
        const active = drag.current;
        if (active) {
          active.gesture.preview({ clip, word: active.word, edge: active.edge, t: time(px) });
          return;
        }
        setHoverEdge(edgeAt(px) !== null);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const px = local(event);
        const edge = readOnly ? null : edgeAt(px);
        if (edge) {
          event.currentTarget.setPointerCapture(event.pointerId);
          frozen.current = axisOf(page);
          drag.current = {
            gesture: store.beginGesture("caption-retime", "captions.retime"),
            ...edge,
          };
          onWord(edge.word);
          return;
        }
        const hit = wordAt(px);
        if (hit !== null) onWord(hit);
      }}
      onPointerUp={(event) => {
        const active = drag.current;
        if (!active) return;
        drag.current = null;
        active.gesture.commit({
          clip,
          word: active.word,
          edge: active.edge,
          t: time(local(event)),
        });
        frozen.current = null;
      }}
      onPointerCancel={() => {
        drag.current?.gesture.cancel();
        drag.current = null;
        frozen.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && drag.current) {
          drag.current.gesture.cancel();
          drag.current = null;
          frozen.current = null;
          event.preventDefault();
          return;
        }
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const step = event.key === "ArrowLeft" ? -1 : 1;
        const current = word ?? page.from;
        if (event.shiftKey) {
          const w = words[current];
          if (!w || readOnly) return;
          store.dispatch({
            type: "captions.retime",
            payload: { clip, word: current, edge: "start", t: w.start + step * frame },
          });
        } else
          onWord(
            Math.min(page.to - 1, Math.max(page.from, word === null ? page.from : current + step)),
          );
      }}
    />
  );
}

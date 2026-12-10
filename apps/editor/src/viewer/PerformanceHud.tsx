// The performance HUD (S2.11): the engine's own stats report, once a second, over the picture.
// fps (the slowest layer showing something), dropped and late frames since the play started,
// decode time (submission to output, mean over the last second), the render worker's work per
// display refresh, the GPU memory the renderer accounts for, the page's JS heap where the browser
// reports it, the size the preview renders at, and text: layers, glyphs and CPU time per frame
// that drew text.

import type { PreviewScale, RenderStats } from "@renderly/engine";
import { budgets } from "@renderly/media";
import { useSyncExternalStore } from "react";
import { t } from "../i18n";

/** The latest stats report, for React to read. */
export class StatsFeed {
  private latest: RenderStats | null = null;
  private readonly listeners = new Set<() => void>();
  set(stats: RenderStats): void {
    this.latest = stats;
    for (const listener of this.listeners) listener();
  }
  get = (): RenderStats | null => this.latest;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

const scaleName = (scale: PreviewScale) =>
  scale === 1
    ? t("app.quality.full")
    : scale === 0.5
      ? t("app.quality.half")
      : t("app.quality.quarter");

function heapMB(): number | null {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return memory ? Math.round(memory.usedJSHeapSize / 1048576) : null;
}

/** Text per frame that drew text: layers, glyphs (each once) and the CPU time they took. */
export function textRow(text: RenderStats["text"]): string {
  if (text.frames === 0) return t("app.hud.textNone");
  return [
    t("app.hud.textLayers", { count: Math.round(text.layers / text.frames) }),
    t("app.hud.textGlyphs", { count: Math.round(text.glyphs / text.frames) }),
    t("app.hud.textTime", { ms: text.frameMs.toFixed(2) }),
  ].join(", ");
}

/** The device's tier and, below "high", why (decision 0022). */
function deviceRow(tier: RenderStats["tier"]): string {
  const reasons = budgets().reasons;
  const name =
    tier === "high"
      ? t("app.hud.tier.high")
      : tier === "medium"
        ? t("app.hud.tier.medium")
        : t("app.hud.tier.low");
  return reasons.length > 0 ? t("app.hud.tierWhy", { tier: name, why: reasons.join(", ") }) : name;
}

export function PerformanceHud({
  feed,
  scale,
  auto,
  blur = null,
}: {
  feed: StatsFeed;
  scale: PreviewScale;
  auto: boolean;
  /** Motion blur samples drawn against the export's, when any clip blurs. */
  blur?: { shown: number; total: number } | null;
}) {
  const stats = useSyncExternalStore(feed.subscribe, feed.get);
  const heap = heapMB();
  const rows: [id: string, name: string, value: string][] = stats
    ? [
        ["fps", t("app.hud.label.fps"), t("app.hud.fps", { fps: stats.fps.toFixed(1) })],
        ["dropped", t("app.hud.label.dropped"), t("app.hud.dropped", { count: stats.dropped })],
        ["late", t("app.hud.label.late"), String(stats.late)],
        [
          "decode",
          t("app.hud.label.decode"),
          t("app.hud.decode", { ms: stats.decodeMeanMs.toFixed(1), rate: stats.decodedPerSecond }),
        ],
        [
          "render",
          t("app.hud.label.render"),
          t("app.hud.render", {
            mean: stats.tickMeanMs.toFixed(2),
            max: stats.tickMaxMs.toFixed(1),
          }),
        ],
        ["text", t("app.hud.label.text"), textRow(stats.text)],
        [
          "gpu",
          t("app.hud.label.gpu"),
          t("app.hud.gpu", { used: stats.memory.usedMB, ceiling: stats.memory.ceilingMB }),
        ],
        ["device", t("app.hud.label.device"), deviceRow(stats.tier)],
        ...(heap === null
          ? []
          : [
              ["heap", t("app.hud.label.heap"), t("app.hud.mb", { mb: heap })] as [
                string,
                string,
                string,
              ],
            ]),
        ...(blur === null
          ? []
          : [
              ["blur", t("app.hud.label.blur"), t("app.hud.blur", blur)] as [
                string,
                string,
                string,
              ],
            ]),
        [
          "size",
          t("app.hud.label.size"),
          t(auto ? "app.hud.sizeAuto" : "app.hud.size", {
            width: stats.working.width,
            height: stats.working.height,
            scale: scaleName(scale),
          }),
        ],
      ]
    : [];
  return (
    <div className="viewer__hud r-tabular" role="group" aria-label={t("app.hud.title")}>
      {stats ? (
        <dl className="viewer__hud-list">
          {rows.map(([id, name, value]) => (
            <div key={id} className="viewer__hud-row">
              <dt>{name}</dt>
              <dd data-hud={id}>{value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>{t("app.hud.waiting")}</p>
      )}
    </div>
  );
}

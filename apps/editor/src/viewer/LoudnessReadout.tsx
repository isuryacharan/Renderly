// The live loudness beside the master meter (S8.1): integrated, short-term, loudness range and
// true peak of what has played since playback started, as the worklet measures it. Text set once
// per display frame only when a value changed (like the timecode), not through React.

import { useEffect, useRef } from "react";
import { decibels } from "../audio/loudness";
import { t } from "../i18n";
import type { EngineLink } from "./link";

export function LoudnessReadout({ link }: { link: () => EngineLink | null }) {
  const span = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame = 0;
    let shown = "";
    const loop = () => {
      frame = requestAnimationFrame(loop);
      const el = span.current;
      const l = link()?.meters.loudness;
      if (!el || !l) return;
      const text = `I ${decibels(l.integrated)}  S ${decibels(l.shortTerm)}  LRA ${decibels(l.range)}  TP ${decibels(l.truePeak)}`;
      if (text === shown) return;
      shown = text;
      el.textContent = text;
      el.setAttribute(
        "aria-label",
        `${t("loudness.live")}: ${t("loudness.live.value", {
          integrated: `${decibels(l.integrated)} ${t("loudness.unit.lufs")}`,
          shortTerm: `${decibels(l.shortTerm)} ${t("loudness.unit.lufs")}`,
          range: `${decibels(l.range)} ${t("loudness.unit.lu")}`,
          peak: `${decibels(l.truePeak)} ${t("loudness.unit.dbtp")}`,
        })}`,
      );
      el.dataset["integrated"] = String(l.integrated);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [link]);
  return (
    <span
      ref={span}
      className="viewer__loudness r-tabular"
      role="note"
      title={t("loudness.live")}
      data-loudness="live"
    />
  );
}

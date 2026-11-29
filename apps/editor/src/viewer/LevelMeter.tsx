// A level meter on a canvas (meters.ts): the master's two sides, or one track.

import { useEffect, useRef } from "react";
import { resolvedTheme } from "../theme";
import type { EngineLink } from "./link";
import { attachMeter, type MeterState } from "./meters";

export function LevelMeter({
  link,
  levels,
  className,
  label,
}: {
  /** The engine link whose mix the meter shows (null until it is up). */
  link: () => EngineLink | null;
  levels: (state: MeterState) => { db: number; clip: number }[];
  className: string;
  label: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const read = useRef(levels);
  read.current = levels;
  useEffect(() => {
    if (!canvas.current) return;
    return attachMeter(
      canvas.current,
      () => link()?.meters ?? null,
      (state) => read.current(state),
      resolvedTheme,
    );
  }, [link]);
  return <canvas ref={canvas} className={className} role="img" aria-label={label} />;
}

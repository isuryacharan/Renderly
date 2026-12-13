// Noise reduction and ducking in the open project (S8.3): makes the services behind them and
// attaches them to the actions. Draws nothing: the inspector's Audio tab has their rows.

import type { ProjectSession } from "@renderly/storage";
import type { ViewStore } from "@renderly/core";
import { useEffect } from "react";
import { useActionsRegistry } from "../actions/react";
import { analysisCacheFor } from "../editor/analysis";
import type { MediaStatus } from "../editor/media-status";
import type { Exports } from "../export/exports";
import { Ducking } from "./ducking";
import { NoiseReduction } from "./noise";

declare global {
  interface Window {
    /** Dev builds only: the session's ducking and noise reduction, for the end-to-end checks. */
    renderlyDucking?: Ducking;
    renderlyNoise?: NoiseReduction;
  }
}

export function SoundTools({
  session,
  view,
  status,
  exports,
}: {
  session: ProjectSession;
  view: ViewStore;
  status: MediaStatus;
  exports: Exports;
}) {
  const actions = useActionsRegistry();
  useEffect(() => {
    const { store } = session;
    const noise = new NoiseReduction(store, exports);
    const ducking = new Ducking(store, view, status, exports.jobs, analysisCacheFor(session));
    actions.attach({ noise, ducking });
    if (import.meta.env.DEV)
      Object.assign(window, { renderlyDucking: ducking, renderlyNoise: noise });
    const stops = [
      noise.subscribe(() => actions.changed()),
      ducking.subscribe(() => actions.changed()),
    ];
    return () => {
      for (const stop of stops) stop();
      ducking.close();
      actions.attach({ noise: null, ducking: null });
      if (window.renderlyDucking === ducking) {
        delete window.renderlyDucking;
        delete window.renderlyNoise;
      }
    };
  }, [actions, session, view, status, exports]);
  return null;
}

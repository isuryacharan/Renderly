// Pack Studio's panel (S3.6): shown in the inspector's place while Studio is open. The folder and
// its reload state, the item chosen, the picture (the sample, drawn by Studio's renderer on a
// canvas of its own, or the selected clip in the viewer), the problems with their file and line,
// the checks with an icon and a word each, the frame time against the budget, and a parameter
// panel generated from the manifest with the inspector's own controls. Its values are Studio's,
// never a clip's: nothing here sends a command.

import type { EffectParamValue, ProjectStore, ViewStore } from "@renderly/core";
import {
  createStudioRenderer,
  EFFECT_BUDGET_MS,
  paramValue,
  STUDIO_VIEW,
  type EffectStatus,
} from "@renderly/engine";
import type { Param } from "@renderly/packs";
import { Icon, PropertyChoice, PropertySection, Select, type IconName } from "@renderly/ui/react";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { ActionButton, ActionSegment, ActionTextButton, useActions } from "../actions/react";
import { previewTarget } from "../effects/apply";
import { effectLibrary } from "../effects/library";
import { t } from "../i18n";
import { EffectParamControl } from "../inspector/EffectsSection";
import type { ValueGesture } from "../inspector/ParamEditors";
import { effectDataKey, issueLine, sampleOnly } from "./pack";
import { studio, type StudioState } from "./studio";
import "./studio.css";

function useStudio(): StudioState {
  return useSyncExternalStore(
    (listener) => studio.subscribe(listener),
    () => studio.current,
  );
}

export function PackStudio({ store, view }: { store: ProjectStore; view: ViewStore }) {
  const state = useStudio();
  const actions = useActions();
  const host = useRef<HTMLDivElement>(null);

  // Watching and drawing happen only while the panel is open.
  useEffect(() => {
    void studio.activate();
    return () => studio.deactivate();
  }, []);

  // The renderer draws on a canvas made here: a canvas hands its drawing to a worker only once.
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const canvas = document.createElement("canvas");
    canvas.className = "studio__canvas";
    // Its box (a named image) says what it shows.
    canvas.setAttribute("aria-hidden", "true");
    element.append(canvas);
    const renderer = createStudioRenderer(canvas);
    studio.attach(renderer);
    return () => {
      studio.attach(null);
      renderer.dispose();
      canvas.remove();
    };
  }, []);

  // On the selected clip: through the viewer's override channel, the version on screen only.
  const selection = useSyncExternalStore(
    (listener) => view.select((s) => s.selection, listener),
    () => view.get().selection,
  );
  const clip = state.target === "clip" ? previewTarget(store, view) : null;
  const link = actions.ctx.link;
  const onClip = state.target === "clip" && !sampleOnly(state.shown);
  useEffect(() => {
    if (!link || !onClip) return;
    link.studioPreview(
      clip && state.shown ? { clip, item: state.shown, params: state.params } : null,
    );
  }, [link, onClip, clip, state.shown, state.params, selection]);
  useEffect(() => {
    if (!link || !onClip) return;
    return () => link.studioPreview(null);
  }, [link, onClip]);

  // The clip's frame time comes from the viewer's renderer, through the effect library's reports.
  useSyncExternalStore(
    (listener) => effectLibrary.subscribe(listener),
    () => effectLibrary.revision,
  );
  const time: EffectStatus | null = onClip
    ? state.shown
      ? (effectLibrary.statusOf(effectDataKey(state.shown)) ?? null)
      : null
    : state.time;

  const item = studio.item;
  const shownName = state.shown?.item.name ?? "";
  return (
    <div className="studio">
      <p className="inspector__note text-small">{t("studio.intro")}</p>
      <div className="studio__bar">
        <ActionTextButton id="studio.openFolder" />
        <ActionButton id="studio.reload" />
        <ActionButton id="studio.check" />
      </div>
      {state.folder && (
        <div className="studio__folder">
          <span className="studio__name text-small">
            {t("studio.folder", { name: state.folder })}
            {state.pack ? ` · ${state.pack.name}` : ""}
          </span>
          <span className="r-badge r-badge--warning">
            <Icon name="warning" />
            {t("studio.development")}
          </span>
        </div>
      )}
      {state.reconnect && (
        <div className="studio__row">
          <p className="inspector__note text-small">{t("studio.reconnect")}</p>
          <ActionTextButton id="studio.reconnect" />
        </div>
      )}
      {state.folder && !state.reconnect && state.watching && (
        <p className="inspector__note text-small studio__quiet" data-studio="watching">
          {t(
            state.watching === "observer" ? "studio.watching.observer" : "studio.watching.polling",
          )}
          {" · "}
          {t("studio.reloads", { count: state.reloads })}
        </p>
      )}

      {state.items.length > 1 && (
        <PropertyChoice label={t("studio.item")} id="studio-item">
          <Select
            id="studio-item"
            size="sm"
            value={state.selected ?? ""}
            options={state.items.map((i) => ({
              value: effectDataKey(i),
              label: t(
                i.kind === "transition"
                  ? "studio.item.transition"
                  : i.kind === "generator"
                    ? "studio.item.generator"
                    : "studio.item.effect",
                {
                  name: i.item.name,
                },
              ),
            }))}
            onChange={(key) => studio.select(key)}
          />
        </PropertyChoice>
      )}
      {state.pack && state.items.length === 0 && (
        <p className="inspector__note text-small">{t("studio.noItems")}</p>
      )}

      <ActionSegment ids={["studio.onSample", "studio.onClip"]} label={t("studio.showOn")} />
      <div
        ref={host}
        className="studio__view"
        role="img"
        aria-label={shownName ? t("studio.view", { name: shownName }) : t("studio.view.empty")}
        data-studio="view"
        hidden={onClip}
      />
      {onClip && (
        <p className="inspector__note text-small" role="status">
          {t(clip ? "studio.clip.on" : "studio.clip.none")}
        </p>
      )}

      <Problems state={state} />
      <Checks state={state} />
      <FrameTime time={time} onClip={onClip} shown={state.shown !== null} />

      {item && (
        <PropertySection title={t("studio.params")}>
          {item.item.params.length === 0 && (
            <p className="inspector__note text-small">{t("studio.params.none")}</p>
          )}
          {item.item.params.map((param) => (
            <StudioParam
              key={`${effectDataKey(item)}:${param.key}`}
              param={param}
              value={paramValue(param, state.params[param.key])}
              images={Object.keys(item.images ?? {}).sort()}
            />
          ))}
        </PropertySection>
      )}
    </div>
  );
}

/** A status line: an icon and a word, then what it means. */
function Status({
  tone,
  icon,
  word,
  children,
  name,
}: {
  tone: "success" | "danger" | "warning" | "quiet";
  icon: IconName;
  word: string;
  children?: ReactNode;
  name?: string;
}) {
  return (
    <div className="studio__status" data-studio={name}>
      <span className={`r-status studio__word studio__word--${tone}`}>
        <Icon name={icon} />
        {word}
      </span>
      {children && <span className="text-small studio__detail">{children}</span>}
    </div>
  );
}

function Problems({ state }: { state: StudioState }) {
  const errors = state.issues.filter((i) => i.severity === "error");
  const warnings = state.issues.filter((i) => i.severity === "warning");
  if (errors.length === 0 && warnings.length === 0 && !state.compile) return null;
  const broken = errors.length > 0 || state.compile;
  return (
    <section className="studio__problems" aria-label={t("studio.problems")} data-studio="problems">
      <h3 className="text-body-strong studio__heading">{t("studio.problems")}</h3>
      <ul className="studio__list">
        {errors.map((issue, i) => (
          <li key={`e${i}`}>
            <Status tone="danger" icon="error" word={t("studio.problem.error")}>
              <code className="studio__code text-timecode">{issueLine(issue)}</code>
            </Status>
          </li>
        ))}
        {state.compile?.map((line, i) => (
          <li key={`c${i}`}>
            <Status tone="danger" icon="error" word={t("studio.compile")}>
              <code className="studio__code text-timecode">{line}</code>
            </Status>
          </li>
        ))}
        {warnings.map((issue, i) => (
          <li key={`w${i}`}>
            <Status tone="warning" icon="warning" word={t("studio.problem.warning")}>
              <code className="studio__code text-timecode">{issueLine(issue)}</code>
            </Status>
          </li>
        ))}
      </ul>
      {broken && (
        <p className="inspector__note text-small" role="status">
          {t(state.shown ? "studio.lastGood" : "studio.lastGood.none")}
        </p>
      )}
    </section>
  );
}

function Checks({ state }: { state: StudioState }) {
  const checks = state.checks;
  if (!state.shown && !checks) return null;
  const word = (pass: boolean) => t(pass ? "studio.check.pass" : "studio.check.fail");
  return (
    <section className="studio__checks" aria-label={t("studio.checks")}>
      <h3 className="text-body-strong studio__heading">{t("studio.checks")}</h3>
      {state.checking && (
        <p className="inspector__note text-small" role="status">
          {t("studio.checks.running")}
        </p>
      )}
      {checks && (
        <>
          <div className="studio__check">
            <span className="text-small studio__label">{t("studio.check.determinism")}</span>
            <Status
              name="determinism"
              tone={checks.determinism.pass ? "success" : "danger"}
              icon={checks.determinism.pass ? "check" : "error"}
              word={word(checks.determinism.pass)}
            >
              {checks.determinism.pass
                ? t("studio.check.determinism.pass", { frame: checks.determinism.frame })
                : t("studio.check.determinism.fail", {
                    frame: checks.determinism.frame,
                    pixels: checks.determinism.differing,
                    largest: checks.determinism.largest,
                  })}
            </Status>
          </div>
          {checks.endpoints && (
            <div className="studio__check">
              <span className="text-small studio__label">{t("studio.check.endpoints")}</span>
              <Status
                name="endpoints"
                tone={checks.endpoints.pass ? "success" : "danger"}
                icon={checks.endpoints.pass ? "check" : "error"}
                word={word(checks.endpoints.pass)}
              >
                {t("studio.check.endpoints.result", {
                  start: checks.endpoints.start,
                  end: checks.endpoints.end,
                })}
              </Status>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function FrameTime({
  time,
  onClip,
  shown,
}: {
  time: EffectStatus | null;
  onClip: boolean;
  shown: boolean;
}) {
  if (!shown) return null;
  const where = onClip
    ? t("studio.time.clip")
    : t("studio.time.sample", { width: STUDIO_VIEW.width, height: STUDIO_VIEW.height });
  return (
    <section className="studio__checks" aria-label={t("studio.time")}>
      <h3 className="text-body-strong studio__heading">{t("studio.time")}</h3>
      {time?.ms === undefined ? (
        <p className="inspector__note text-small">{t("studio.time.waiting")}</p>
      ) : (
        <Status
          name="time"
          tone={time.slow ? "warning" : "quiet"}
          icon={time.slow ? "warning" : "performance"}
          word={t("studio.time.value", { ms: time.ms.toFixed(2) })}
        >
          {time.slow ? `${t("studio.time.slow")}. ` : `${t("studio.time.ok")}. `}
          {where} {t("studio.time.budget", { ms: EFFECT_BUDGET_MS })}
        </Status>
      )}
    </section>
  );
}

/** One parameter: the inspector's generated control, over Studio's own values. */
function StudioParam({
  param,
  value,
  images,
}: {
  param: Param;
  value: unknown;
  images: readonly string[];
}) {
  const before = useRef<EffectParamValue | undefined>(undefined);
  const set = (v: unknown) => studio.setParam(param.key, v as EffectParamValue);
  const handlers = (_key: string, index?: number, pair?: readonly [number, number]) => {
    const full = (v: number) =>
      index === undefined || !pair ? v : index === 0 ? [v, pair[1]] : [pair[0], v];
    return {
      onBegin: () => {
        before.current = studio.current.params[param.key];
      },
      onPreview: (v: number) => set(full(v)),
      onCommit: (v: number) => set(full(v)),
      onCancel: () => set(before.current ?? paramValue(param, undefined)),
      disabled: false,
    };
  };
  const valueGesture = <T,>(): ValueGesture<T> => ({
    begin: () => {
      before.current = studio.current.params[param.key];
    },
    preview: (v: T) => set(v),
    commit: (v: T) => set(v),
    cancel: () => set(before.current ?? paramValue(param, undefined)),
  });
  return (
    <EffectParamControl
      param={param}
      value={value}
      effectId="studio"
      readOnly={false}
      handlers={handlers}
      keyframe={() => undefined}
      valueGesture={valueGesture}
      images={images}
      setNow={set}
    />
  );
}

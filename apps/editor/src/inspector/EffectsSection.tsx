// The inspector's pack effects (S3.2, S3.4). For one selected clip (or adjustment layer): a menu of
// the effects the app knows to add one (the effects library is the main way), then each of the
// clip's effects in its order, with on and off, reorder and remove, and a control generated for
// every parameter type of the format: ranges, angles and points as property rows, colours with a
// colour field, all four keyframable; toggles and choices; curves and gradients as canvas editors
// with rows for the selected point or stop; images as a choice of the item's own images. An
// effect that cannot run (its shader does not compile) says why; one over its share of the frame
// says it is slow.

import { useExpressions } from "../links/expressions";
import { shownClip } from "../links/properties";
import {
  createId,
  effectItemKey,
  valueAt,
  type Clip,
  type EffectParam,
  type Gesture,
  type Key,
  type ProjectStore,
} from "@renderly/core";
import { paramValue, type EffectItemData } from "@renderly/engine";
import { parameterLabel, type Param } from "@renderly/packs";
import {
  Icon,
  IconButton,
  KeyframeControl,
  PropertyChoice,
  PropertyRow,
  PropertySection,
  Select,
  useToast,
  type EasePreset,
  type ExpressionState,
  type KeyframeState,
} from "@renderly/ui/react";
import { useRef, useSyncExternalStore } from "react";
import { CurveEditor, GradientEditor, type ValueGesture } from "./ParamEditors";
import { ActionButton, ActionTextButton, useActions } from "../actions/react";
import { effectLibrary } from "../effects/library";
import { t } from "../i18n";
import { behaviourState } from "./key-behaviour";

/** An effect, or a clip's generator (S12.1), which has the same fields but is always on. */
interface EffectComponent {
  type: "effect" | "generator";
  id: string;
  pack: string;
  item: string;
  version: string;
  enabled: boolean;
  params: Record<string, EffectParam>;
  keys?: Record<string, Key[]>;
}

const effectsOf = (clip: Clip, type: EffectComponent["type"] = "effect") =>
  (clip.components as { type: string }[]).filter(
    (c) => c.type === type,
  ) as unknown as EffectComponent[];

/**
 * The Generator tab (S12.1): the parameters of one selected generator clip, every one that can
 * animate with its keyframes, and "Another variation" for what its randomness starts from.
 */
export function GeneratorSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  useSyncExternalStore(
    (listener) => effectLibrary.subscribe(listener),
    () => effectLibrary.revision,
  );
  const clip = clips.length === 1 ? clips[0] : undefined;
  const generator = clip && effectsOf(clip, "generator")[0];
  return (
    <PropertySection title={t("inspector.generator")}>
      {clip && generator ? (
        <EffectBlock
          key={generator.id}
          store={store}
          clip={clip}
          effect={generator}
          index={0}
          count={1}
          readOnly={readOnly}
        />
      ) : (
        <p className="inspector__note text-small">{t("inspector.generator.oneClip")}</p>
      )}
      <ActionTextButton id="generators.variation">
        {t("inspector.generator.variation")}
      </ActionTextButton>
    </PropertySection>
  );
}

export function EffectsSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const toast = useToast();
  useSyncExternalStore(
    (listener) => effectLibrary.subscribe(listener),
    () => effectLibrary.revision,
  );
  const clip = clips.length === 1 ? clips[0] : undefined;
  // Every effect the library lists; its pack is fetched once the clip uses it (on demand).
  const items = effectLibrary.entries();
  const add = (key: string) => {
    const item = effectLibrary.info(key);
    if (!clip || !item) return;
    const result = store.dispatch({
      type: "effect.add",
      payload: {
        clips: [clip.id],
        id: createId(),
        pack: item.pack,
        item: item.item,
        version: item.version,
        hash: item.hash,
      },
    });
    if (!result.ok) toast(result.error.message, { kind: "danger" });
  };
  return (
    <PropertySection title={t("inspector.effects")}>
      {!clip ? (
        <p className="inspector__note text-small">{t("inspector.effects.oneClip")}</p>
      ) : (
        <>
          <PropertyChoice label={t("inspector.effects.add")} id="inspector-effect-add">
            <Select
              id="inspector-effect-add"
              size="sm"
              value={null}
              placeholder={
                items.length ? t("inspector.effects.choose") : t("inspector.effects.noneKnown")
              }
              disabled={readOnly || items.length === 0}
              options={items.map((item) => ({ value: item.key, label: item.name }))}
              onChange={add}
            />
          </PropertyChoice>
          {effectsOf(clip).map((effect, index, all) => (
            <EffectBlock
              key={effect.id}
              store={store}
              clip={clip}
              effect={effect}
              index={index}
              count={all.length}
              readOnly={readOnly}
            />
          ))}
        </>
      )}
    </PropertySection>
  );
}

function EffectBlock({
  store,
  clip,
  effect,
  index,
  count,
  readOnly,
}: {
  store: ProjectStore;
  clip: Clip;
  effect: EffectComponent;
  index: number;
  count: number;
  readOnly: boolean;
}) {
  const toast = useToast();
  const actions = useActions();
  const view = actions.ctx.view;
  const gesture = useRef<Gesture | null>(null);
  const playhead = useSyncExternalStore(
    (listener) => view.select((s) => s.playhead, listener),
    () => view.get().playhead,
  );
  const key = effectItemKey(effect);
  const item: EffectItemData | undefined = effectLibrary.get(key);
  const status = effectLibrary.statusOf(key);
  // S3.5: why a pinned pack is missing, and a newer installed version this clip could move to.
  const missing = actions.ctx.packs?.whyMissing(effect.pack, effect.version);
  const newer = effect.pack.startsWith("builtin.")
    ? undefined
    : effectLibrary.newer(effect.pack, effect.item, effect.version);
  const name = item?.item.name ?? key;
  const local = playhead - clip.start;
  const report = (result: { ok: boolean; error?: { message: string } }) => {
    if (!result.ok && result.error) toast(result.error.message, { kind: "danger" });
  };
  const dispatch = (type: string, payload: Record<string, unknown>) =>
    report(store.dispatch({ type, payload: { clips: [clip.id], id: effect.id, ...payload } }));
  const set = (param: string, value: unknown) => ({
    clips: [clip.id],
    id: effect.id,
    param,
    value,
    time: playhead,
    // Record mode (S5.2): a parameter that can animate is keyed at the playhead.
    ...(actions.ctx.view.get().record ? { record: true } : {}),
  });

  // A number that follows an expression shows what it gives (S7.6).
  const driven = effectsOf(
    shownClip(
      store.project.sequences.find((s) =>
        s.tracks.some((track) => track.clips.some((c) => c.id === clip.id)),
      ),
      clip,
    ),
    effect.type,
  ).find((e) => e.id === effect.id);
  const expression = useExpressions([clip], [effect as unknown as Record<string, unknown>], {
    component: effect.type,
    effect: effect.id,
  });

  /** The value a parameter shows at the playhead (its keys there, when it has keys). */
  const shown = (param: Param) => {
    const keys = (driven ?? effect).keys?.[param.key];
    const stored = keys?.length ? valueAt(keys, local) : effect.params[param.key];
    return paramValue(param, stored);
  };

  /**
   * Property-row handlers for a number, or one element of a point (`pair` is the point shown; the
   * whole point is set, so one never stored before gets both values): a drag is one gesture.
   */
  const handlers = (param: string, index?: number, pair?: readonly [number, number]) => {
    const value = (v: number) =>
      index === undefined || !pair ? v : index === 0 ? [v, pair[1]] : [pair[0], v];
    const declared = item?.item.params.find((p) => p.key === param);
    return {
      expression: expression(
        [`params.${param}${index === undefined ? "" : index === 0 ? ".x" : ".y"}`],
        // A parameter at its default is stored with its first expression.
        declared && !(param in effect.params) ? shown(declared) : undefined,
      ),
      onBegin: () => {
        if (view.get().playing) actions.run("playback.pause");
        try {
          gesture.current = store.beginGesture(
            `inspector:effect.${effect.id}.${param}`,
            "effect.set",
          );
        } catch (error) {
          toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
        }
      },
      onPreview: (v: number) => gesture.current?.preview(set(param, value(v))),
      onCommit: (v: number) => {
        const running = gesture.current;
        gesture.current = null;
        if (running) report(running.commit(set(param, value(v))));
        else report(store.dispatch({ type: "effect.set", payload: set(param, value(v)) }));
      },
      onCancel: () => {
        gesture.current?.cancel();
        gesture.current = null;
      },
      disabled: readOnly,
    };
  };

  /** A gesture for any value of a parameter (curves, gradients): a drag is one undo step. */
  const valueGesture = <T,>(param: string): ValueGesture<T> => ({
    begin: () => {
      if (view.get().playing) actions.run("playback.pause");
      try {
        gesture.current = store.beginGesture(
          `inspector:effect.${effect.id}.${param}`,
          "effect.set",
        );
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
      }
    },
    preview: (v: T) => gesture.current?.preview(set(param, v)),
    commit: (v: T) => {
      const running = gesture.current;
      gesture.current = null;
      if (running) report(running.commit(set(param, v)));
      else report(store.dispatch({ type: "effect.set", payload: set(param, v) }));
    },
    cancel: () => {
      gesture.current?.cancel();
      gesture.current = null;
    },
  });

  /** A parameter's keyframe control: keys through the keyframe commands, named by the effect. */
  const keyframe = (param: string): KeyframeState => {
    const keys = effect.keys?.[param] ?? [];
    const times = keys.filter((k) => k.t >= 0).map((k) => clip.start + k.t);
    const on = keys.some((k) => k.t === local);
    const earlier = times.filter((time) => time < playhead);
    const later = times.filter((time) => time > playhead);
    const go = (time: number) => {
      void actions.ctx.link?.pause();
      view.set({ playhead: time });
    };
    const payload = {
      clips: [clip.id],
      component: effect.type,
      effect: effect.id,
      fields: [param],
    };
    return {
      state: on ? "on" : keys.length ? "animated" : "none",
      onToggle: () => {
        if (readOnly) return;
        if (local < 0 || local > clip.duration) {
          toast(t("inspector.keyframe.outside"));
          return;
        }
        if (view.get().playing) actions.run("playback.pause");
        // A parameter at its default has no stored value yet: store it first, in one step.
        const time = view.get().playhead;
        store.transaction(t("inspector.effects.keyStep"), () => {
          if (!(param in effect.params) && item) {
            const declared = item.item.params.find((p) => p.key === param);
            if (declared)
              store.dispatch({
                type: "effect.set",
                payload: { clips: [clip.id], id: effect.id, param, value: shown(declared) },
              });
          }
          const result = store.dispatch({
            type: on ? "keyframe.remove" : "keyframe.add",
            payload: { ...payload, time },
          });
          report(result);
          return result.ok;
        });
      },
      onPrevious: earlier.length ? () => go(Math.max(...earlier)) : undefined,
      onNext: later.length ? () => go(Math.min(...later)) : undefined,
      onEase: (preset: EasePreset) =>
        report(
          store.dispatch({
            type: "keyframe.ease",
            payload: { ...payload, time: playhead, preset },
          }),
        ),
      behaviour: behaviourState(keys.length ? [clip.id] : [], keys, (_, change) =>
        report(store.dispatch({ type: "keyframe.behaviour", payload: { ...payload, ...change } })),
      ),
    };
  };

  return (
    <div className="inspector__effect" role="group" aria-label={name}>
      <div className="inspector__effect-header">
        <span className="inspector__effect-name text-small">{name}</span>
        {status?.error && (
          <span className="r-badge r-badge--danger">
            <Icon name="error" />
            {t("inspector.effects.cannotRun")}
          </span>
        )}
        {!status?.error && status?.slow && (
          <span
            className="r-badge r-badge--warning"
            title={t("inspector.effects.slowHint", { ms: status.ms ?? 0 })}
          >
            <Icon name="performance" />
            {t("inspector.effects.slow", { ms: status.ms ?? 0 })}
          </span>
        )}
        {!item && (
          <span className="r-badge r-badge--warning">
            <Icon name="warning" />
            {t("inspector.effects.missing")}
          </span>
        )}
        {!item && missing && <ActionButton id="effects.redownload" />}
        <span className="r-toolbar__spacer" />
        {effect.type === "effect" && (
          <>
            <IconButton
              icon="chevron-up"
              label={t("inspector.effects.earlier")}
              size="sm"
              disabled={readOnly || index === 0}
              onClick={() =>
                report(
                  store.dispatch({
                    type: "effect.move",
                    payload: { clip: clip.id, id: effect.id, to: index - 1 },
                  }),
                )
              }
            />
            <IconButton
              icon="chevron-down"
              label={t("inspector.effects.later")}
              size="sm"
              disabled={readOnly || index === count - 1}
              onClick={() =>
                report(
                  store.dispatch({
                    type: "effect.move",
                    payload: { clip: clip.id, id: effect.id, to: index + 1 },
                  }),
                )
              }
            />
            <IconButton
              icon={effect.enabled ? "visible" : "hidden"}
              label={
                effect.enabled ? t("inspector.effects.turnOff") : t("inspector.effects.turnOn")
              }
              size="sm"
              aria-pressed={effect.enabled}
              disabled={readOnly}
              onClick={() => dispatch("effect.set", { enabled: !effect.enabled })}
            />
            <IconButton
              icon="delete"
              label={t("inspector.effects.remove", { name })}
              size="sm"
              disabled={readOnly}
              onClick={() => dispatch("effect.remove", {})}
            />
          </>
        )}
      </div>
      {status?.error && (
        <p className="inspector__note text-small" role="status">
          {status.error}
        </p>
      )}
      {!item && missing && (
        <p className="inspector__note text-small" role="status">
          {t("inspector.effects.missingHint", {
            pack: effect.pack,
            version: effect.version,
            reasons: missing.join("; "),
          })}
        </p>
      )}
      {newer && (
        <div className="inspector__effect-update">
          <p className="inspector__note text-small">
            {t("inspector.effects.newer", { version: newer.version, current: effect.version })}
          </p>
          <ActionTextButton id="effects.updateClip" args={{ clip: clip.id, effect: effect.id }}>
            {t("inspector.effects.update")}
          </ActionTextButton>
        </div>
      )}
      {item?.item.params.map((param) => (
        <EffectParamControl
          key={param.key}
          param={param}
          value={shown(param)}
          effectId={effect.id}
          readOnly={readOnly}
          handlers={handlers}
          keyframe={keyframe}
          valueGesture={valueGesture}
          images={Object.keys(item.images ?? {}).sort()}
          setNow={(value) =>
            report(store.dispatch({ type: "effect.set", payload: set(param.key, value) }))
          }
        />
      ))}
    </div>
  );
}

/**
 * The control generated for one parameter of an effect item, by its type. Also Pack Studio's
 * parameter panel (S3.6), which gives no keyframes (its values are its own, not a clip's).
 */
export function EffectParamControl({
  param,
  value,
  effectId,
  readOnly,
  handlers,
  keyframe,
  valueGesture,
  images,
  setNow,
}: {
  param: Param;
  value: unknown;
  effectId: string;
  readOnly: boolean;
  handlers: (
    param: string,
    index?: number,
    pair?: readonly [number, number],
  ) => {
    /** Not in the studio, whose clip is not a project's. */
    expression?: ExpressionState | undefined;
    onBegin: () => void;
    onPreview: (v: number) => void;
    onCommit: (v: number) => void;
    onCancel: () => void;
    disabled: boolean;
  };
  keyframe: (param: string) => KeyframeState | undefined;
  valueGesture: <T>(param: string) => ValueGesture<T>;
  /** The item's own images (what an image parameter chooses from), by path. */
  images: readonly string[];
  setNow: (value: unknown) => void;
}) {
  const label = parameterLabel(param);
  const id = `inspector-effect-${effectId}-${param.key}`;
  switch (param.type) {
    case "range":
      return (
        <PropertyRow
          label={label}
          keyframe={keyframe(param.key)}
          value={value as number}
          min={param.min}
          max={param.max}
          step={param.step ?? (param.max - param.min) / 100}
          precision={2}
          {...(param.unit ? { unit: param.unit } : {})}
          defaultValue={param.default}
          {...handlers(param.key)}
        />
      );
    case "angle":
      return (
        <PropertyRow
          label={label}
          keyframe={keyframe(param.key)}
          value={value as number}
          min={param.min ?? -360}
          max={param.max ?? 360}
          step={0.1}
          precision={1}
          unit="°"
          defaultValue={param.default}
          {...handlers(param.key)}
        />
      );
    case "point":
      return (
        <>
          {[0, 1].map((axis) => (
            <PropertyRow
              key={axis}
              label={`${label} ${axis === 0 ? "X" : "Y"}`}
              keyframe={keyframe(param.key)}
              value={(value as [number, number])[axis] ?? 0}
              min={0}
              max={1}
              step={0.001}
              display={100}
              precision={1}
              unit="%"
              defaultValue={param.default[axis] ?? 0}
              {...handlers(param.key, axis, value as [number, number])}
            />
          ))}
        </>
      );
    case "toggle":
      return (
        <PropertyChoice label={label}>
          <div className="r-segmented r-segmented--sm" role="group" aria-label={label}>
            {[false, true].map((on) => (
              <button
                key={String(on)}
                type="button"
                aria-pressed={value === on}
                disabled={readOnly}
                onClick={() => setNow(on)}
              >
                {on ? t("inspector.key.on") : t("inspector.key.off")}
              </button>
            ))}
          </div>
        </PropertyChoice>
      );
    case "select":
      return (
        <PropertyChoice label={label} id={id}>
          <Select
            id={id}
            size="sm"
            value={value as string}
            disabled={readOnly}
            options={param.options}
            onChange={setNow}
          />
        </PropertyChoice>
      );
    case "color": {
      // Keyframable (S3.4): a key at the playhead takes the colour typed there.
      const hex = value as string;
      const alpha = param.alpha && hex.length === 9 ? hex.slice(7) : "";
      return (
        <PropertyChoice label={label} id={id}>
          <div className="inspector__param-colour">
            <div
              className={`r-field r-field--sm inspector__colour${readOnly ? " r-field--disabled" : ""}`}
            >
              <input
                id={id}
                type="color"
                value={hex.slice(0, 7)}
                disabled={readOnly}
                onChange={(event) => setNow(`${event.target.value.toLowerCase()}${alpha}`)}
              />
              <span className="r-tabular">{hex}</span>
            </div>
            <KeyframeControl label={label} keyframe={keyframe(param.key)} disabled={readOnly} />
          </div>
        </PropertyChoice>
      );
    }
    case "curve":
      return (
        <CurveEditor
          label={label}
          id={id}
          points={value as [number, number][]}
          min={param.min ?? 0}
          max={param.max ?? 1}
          interpolation={param.interpolation ?? "smooth"}
          defaultPoints={param.default}
          readOnly={readOnly}
          gesture={valueGesture<[number, number][]>(param.key)}
        />
      );
    case "gradient":
      return (
        <GradientEditor
          label={label}
          id={id}
          stops={value as { at: number; color: string }[]}
          defaultStops={param.default}
          readOnly={readOnly}
          gesture={valueGesture<{ at: number; color: string }[]>(param.key)}
        />
      );
    case "image":
      return (
        <PropertyChoice label={label} id={id}>
          <Select
            id={id}
            size="sm"
            value={value as string}
            disabled={readOnly}
            options={[
              { value: "", label: t("inspector.effects.image.none") },
              ...images.map((path) => ({ value: path, label: path.split("/").pop() ?? path })),
            ]}
            onChange={setNow}
          />
        </PropertyChoice>
      );
  }
}

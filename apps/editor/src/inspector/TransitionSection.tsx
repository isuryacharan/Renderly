// The inspector's transition (S3.3), kept minimal until the library panel (S3.4): for one
// selected picture clip with a clip right after it, the transition into that clip (or none), its
// length, whether it overlaps or sits on the cut, its easing and its parameters; then "Apply to
// all cuts" and "Remove" from the actions registry. Every change is a transition command; a
// length drag is one gesture, one undo step.

import {
  clipEnd,
  flicksPerFrame,
  FLICKS_PER_SECOND,
  TRANSITION_EASINGS,
  transitionOf,
  transitionRoom,
  type Clip,
  type Gesture,
  type ProjectStore,
  type Sequence,
  type TransitionEasing,
} from "@renderly/core";
import { paramValue } from "@renderly/engine";
import { parameterLabel, type Param } from "@renderly/packs";
import { Icon, PropertyChoice, PropertyRow, PropertySection, useToast } from "@renderly/ui/react";
import { useRef, useSyncExternalStore } from "react";
import { ActionTextButton, useActions } from "../actions/react";
import { transitionFields } from "../actions/transition-actions";
import { transitionKey, transitionLibrary } from "../effects/transitions";
import { t } from "../i18n";

const EASING_LABELS: Record<(typeof TRANSITION_EASINGS)[number], string> = {
  linear: t("inspector.transition.easing.linear"),
  easeIn: t("inspector.transition.easing.easeIn"),
  easeOut: t("inspector.transition.easing.easeOut"),
  easeInOut: t("inspector.transition.easing.easeInOut"),
};

/** A select in a choice row. */
function Choice({
  id,
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <PropertyChoice label={label} id={id}>
      <div className={`r-field r-field--sm${disabled ? " r-field--disabled" : ""}`}>
        <select
          id={id}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <Icon name="chevron-down" />
      </div>
    </PropertyChoice>
  );
}

export function TransitionSection({
  store,
  sequence,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  sequence: Sequence;
  clips: Clip[];
  readOnly: boolean;
}) {
  const toast = useToast();
  const actions = useActions();
  const gesture = useRef<Gesture | null>(null);
  useSyncExternalStore(
    (listener) => transitionLibrary.subscribe(listener),
    () => transitionLibrary.revision,
  );
  const clip = clips.length === 1 ? clips[0] : undefined;
  const track = clip && sequence.tracks.find((tr) => tr.clips.some((c) => c.id === clip.id));
  if (!clip || !track || track.kind !== "video" || clip.media === undefined)
    return clips.length > 1 ? (
      <PropertySection title={t("inspector.transition")}>
        <p className="inspector__note text-small">{t("inspector.transition.oneClip")}</p>
      </PropertySection>
    ) : null;
  const transition = transitionOf(clip);
  const next = track.clips[track.clips.indexOf(clip) + 1];
  const meets = next !== undefined && next.media !== undefined && next.start === clipEnd(clip);
  const report = (result: { ok: boolean; error?: { message: string } }) => {
    if (!result.ok && result.error) toast(result.error.message, { kind: "danger" });
    return result.ok;
  };
  const set = (payload: Record<string, unknown>) =>
    report(store.dispatch({ type: "transition.set", payload: { clips: [clip.id], ...payload } }));
  // Every transition the library lists; its pack is fetched once a cut uses it (on demand).
  const items = transitionLibrary.entries();
  const current = transition ? transitionKey(transition) : "";
  const data = transition ? transitionLibrary.get(current) : undefined;
  const known = transition ? transitionLibrary.info(current) : undefined;
  const choose = (key: string) => {
    if (!key) {
      report(store.dispatch({ type: "transition.remove", payload: { clips: [clip.id] } }));
      return;
    }
    const fields = transitionFields(key);
    if (!fields) return;
    // Another transition keeps the length chosen for this cut.
    if (transition) fields["duration"] = transition.duration;
    report(store.dispatch({ type: "transition.add", payload: { clips: [clip.id], ...fields } }));
  };
  if (!meets && !transition)
    return (
      <PropertySection title={t("inspector.transition")}>
        <p className="inspector__note text-small">{t("inspector.transition.noCut")}</p>
      </PropertySection>
    );
  const frame = flicksPerFrame(sequence.fps);
  const room = meets ? transitionRoom(sequence, track, clip.id, transition?.overlap ?? true) : 0;
  const lengthHandlers = {
    onBegin: () => {
      if (actions.ctx.view.get().playing) actions.run("playback.pause");
      try {
        gesture.current = store.beginGesture(`inspector:transition.${clip.id}`, "transition.set");
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
      }
    },
    onPreview: (v: number) =>
      gesture.current?.preview({ clips: [clip.id], duration: Math.max(frame, Math.round(v)) }),
    onCommit: (v: number) => {
      const running = gesture.current;
      gesture.current = null;
      const payload = { clips: [clip.id], duration: Math.max(frame, Math.round(v)) };
      if (running) report(running.commit(payload));
      else report(store.dispatch({ type: "transition.set", payload }));
    },
    onCancel: () => {
      gesture.current?.cancel();
      gesture.current = null;
    },
    disabled: readOnly || !meets,
  };
  const easing = transition?.easing;
  return (
    <PropertySection title={t("inspector.transition")}>
      {transition && !meets && (
        <p className="inspector__note text-small">{t("inspector.transition.waiting")}</p>
      )}
      <Choice
        id="inspector-transition"
        label={t("inspector.transition.item")}
        value={current}
        disabled={readOnly}
        onChange={choose}
        options={[
          { value: "", label: t("inspector.transition.none") },
          ...(transition && !known
            ? [{ value: current, label: t("inspector.transition.missing", { name: current }) }]
            : []),
          ...items.map((item) => ({ value: item.key, label: item.name })),
        ]}
      />
      {transition && (
        <>
          <PropertyRow
            label={t("inspector.transition.duration")}
            value={transition.duration}
            min={frame}
            max={Math.max(frame, room, transition.duration)}
            step={frame}
            display={1 / FLICKS_PER_SECOND}
            precision={2}
            unit="s"
            defaultValue={transition.duration}
            {...lengthHandlers}
          />
          <Choice
            id="inspector-transition-placement"
            label={t("inspector.transition.placement")}
            value={transition.overlap ? "overlap" : "cut"}
            disabled={readOnly || !meets}
            onChange={(v) => set({ overlap: v === "overlap" })}
            options={[
              { value: "overlap", label: t("inspector.transition.overlap") },
              { value: "cut", label: t("inspector.transition.atCut") },
            ]}
          />
          <Choice
            id="inspector-transition-easing"
            label={t("inspector.transition.easing")}
            value={typeof easing === "string" ? easing : "custom"}
            disabled={readOnly}
            onChange={(v) => {
              if (v !== "custom") set({ easing: v as TransitionEasing });
            }}
            options={[
              ...TRANSITION_EASINGS.map((value) => ({ value, label: EASING_LABELS[value] })),
              ...(typeof easing === "string"
                ? []
                : [{ value: "custom", label: t("inspector.transition.easing.custom") }]),
            ]}
          />
          {data?.item.params.map((param) => (
            <ParamControl
              key={param.key}
              param={param}
              value={paramValue(param, transition.params[param.key])}
              readOnly={readOnly}
              setNow={(value) => set({ param: param.key, value })}
            />
          ))}
        </>
      )}
      <div className="inspector__toggles">
        <ActionTextButton id="transition.applyToAll">
          {t("inspector.transition.applyToAll")}
        </ActionTextButton>
        {transition && (
          <ActionTextButton id="transition.remove">
            {t("inspector.transition.remove")}
          </ActionTextButton>
        )}
      </div>
    </PropertySection>
  );
}

/** A transition parameter's control: numbers commit when let go (a transition is not keyed). */
function ParamControl({
  param,
  value,
  readOnly,
  setNow,
}: {
  param: Param;
  value: unknown;
  readOnly: boolean;
  setNow: (value: unknown) => void;
}) {
  const label = parameterLabel(param);
  const id = `inspector-transition-${param.key}`;
  switch (param.type) {
    case "range":
      return (
        <PropertyRow
          label={label}
          value={value as number}
          min={param.min}
          max={param.max}
          step={param.step ?? (param.max - param.min) / 100}
          precision={2}
          defaultValue={param.default}
          onPreview={() => {}}
          onCommit={(v) => setNow(v)}
          disabled={readOnly}
        />
      );
    case "angle":
      return (
        <PropertyRow
          label={label}
          value={value as number}
          min={param.min ?? -360}
          max={param.max ?? 360}
          step={1}
          unit="°"
          defaultValue={param.default}
          onPreview={() => {}}
          onCommit={(v) => setNow(v)}
          disabled={readOnly}
        />
      );
    case "select":
      return (
        <Choice
          id={id}
          label={label}
          value={value as string}
          disabled={readOnly}
          onChange={setNow}
          options={param.options}
        />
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
    case "color":
      return (
        <PropertyChoice label={label} id={id}>
          <div
            className={`r-field r-field--sm inspector__colour${readOnly ? " r-field--disabled" : ""}`}
          >
            <input
              id={id}
              type="color"
              value={(value as string).slice(0, 7)}
              disabled={readOnly}
              onChange={(event) => setNow(event.target.value.toLowerCase())}
            />
            <span className="r-tabular">{value as string}</span>
          </div>
        </PropertyChoice>
      );
    default:
      return null;
  }
}

// The inspector's audio effects (S8.2, decision 0047): three chains in the Audio tab. The clip's
// own (for one selected clip; numbers keyframable at the playhead), the track's (when the
// selected clips share one track) and the master's (the sequence's, after its loudness gain).
// Each node shows its name, reorder, on and off and remove, then its values as property rows.
// Adding goes through the `audioEffects.add*` actions, with the track or master as argument.

import { useExpressions } from "../links/expressions";
import { shownClip } from "../links/properties";
import {
  valueAt,
  type AudioEffectType,
  type Clip,
  type Gesture,
  type Key,
  type ProjectStore,
  type Sequence,
  type Track,
} from "@renderly/core";
import {
  IconButton,
  PropertyChoice,
  PropertyRow,
  PropertySection,
  useToast,
  type KeyframeState,
} from "@renderly/ui/react";
import { useRef, useSyncExternalStore } from "react";
import { ActionTextButton, useActions } from "../actions/react";
import { t } from "../i18n";
import { behaviourState } from "./key-behaviour";

/** A stored node: its type, id, whether it is on, its fields and (on clips) keys by field. */
interface AudioNode {
  type: AudioEffectType;
  id: string;
  enabled: boolean;
  keys?: Record<string, Key[]>;
  [field: string]: unknown;
}

type Row =
  | {
      kind: "number";
      field: string;
      label: string;
      min: number;
      max: number;
      step: number;
      precision: number;
      unit: string;
      default: number;
      log?: boolean;
    }
  | { kind: "toggle"; field: string; label: string };

const db = (
  field: string,
  label: string,
  min: number,
  max: number,
  value = 0,
  unit = "dB",
): Row => ({
  kind: "number",
  field,
  label,
  min,
  max,
  step: 0.1,
  precision: 1,
  unit,
  default: value,
});
const hz = (field: string, label: string, min: number, max: number, value: number): Row => ({
  kind: "number",
  field,
  label,
  min,
  max,
  step: 1,
  precision: 0,
  unit: "Hz",
  default: value,
  log: true,
});
const ms = (field: string, label: string, min: number, max: number, value: number): Row => ({
  kind: "number",
  field,
  label,
  min,
  max,
  step: 0.1,
  precision: 1,
  unit: "ms",
  default: value,
});
const q = (field: string): Row => ({
  kind: "number",
  field,
  label: t("inspector.audioFx.q"),
  min: 0.1,
  max: 10,
  step: 0.01,
  precision: 2,
  unit: "",
  default: 1,
});

/** The rows of each type, matching `audio-effects-schema.ts` (ranges and defaults). */
const ROWS: Record<AudioEffectType, Row[]> = {
  audioEq: [
    { kind: "toggle", field: "lowCut", label: t("inspector.audioFx.lowCut") },
    hz("lowCutFrequency", t("inspector.audioFx.lowCutFrequency"), 20, 1000, 80),
    db("lowShelfGain", t("inspector.audioFx.lowShelf"), -24, 24),
    hz("lowShelfFrequency", t("inspector.audioFx.lowShelfFrequency"), 20, 1000, 100),
    db("peak1Gain", t("inspector.audioFx.peak1"), -24, 24),
    hz("peak1Frequency", t("inspector.audioFx.peak1Frequency"), 20, 20000, 400),
    q("peak1Q"),
    db("peak2Gain", t("inspector.audioFx.peak2"), -24, 24),
    hz("peak2Frequency", t("inspector.audioFx.peak2Frequency"), 20, 20000, 3000),
    q("peak2Q"),
    db("highShelfGain", t("inspector.audioFx.highShelf"), -24, 24),
    hz("highShelfFrequency", t("inspector.audioFx.highShelfFrequency"), 1000, 20000, 8000),
    { kind: "toggle", field: "highCut", label: t("inspector.audioFx.highCut") },
    hz("highCutFrequency", t("inspector.audioFx.highCutFrequency"), 1000, 20000, 16000),
  ],
  audioCompressor: [
    db("threshold", t("inspector.audioFx.threshold"), -60, 0, -18),
    {
      kind: "number",
      field: "ratio",
      label: t("inspector.audioFx.ratio"),
      min: 1,
      max: 20,
      step: 0.1,
      precision: 1,
      unit: ":1",
      default: 4,
    },
    db("knee", t("inspector.audioFx.knee"), 0, 24, 6),
    ms("attack", t("inspector.audioFx.attack"), 0.1, 200, 10),
    ms("release", t("inspector.audioFx.release"), 5, 1000, 150),
    db("makeup", t("inspector.audioFx.makeup"), -12, 24),
  ],
  audioLimiter: [
    db("ceiling", t("inspector.audioFx.ceiling"), -20, 0, -1),
    ms("release", t("inspector.audioFx.release"), 1, 1000, 50),
  ],
  audioNoise: [
    db("reduction", t("noise.reduction"), 0, 30, 12),
    db("sensitivity", t("noise.sensitivity"), -12, 12),
  ],
};

const NAMES: Record<AudioEffectType, string> = {
  audioEq: t("inspector.audioFx.eq"),
  audioCompressor: t("inspector.audioFx.compressor"),
  audioLimiter: t("inspector.audioFx.limiter"),
  audioNoise: t("noise.name"),
};

const TYPES = new Set<string>(Object.keys(ROWS));
const nodesOf = (list: readonly unknown[] | undefined): AudioNode[] =>
  ((list ?? []) as { type: string }[]).filter((c) => TYPES.has(c.type)) as unknown as AudioNode[];

/** Where a chain lives: one clip (keyable), a track or a sequence's master. */
type Chain =
  | { kind: "clip"; clip: Clip; target: { clips: string[] } }
  | { kind: "track"; target: { track: string } }
  | { kind: "master"; target: { master: string } };

export function AudioEffectsSection({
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
  const clip = clips.length === 1 ? clips[0] : undefined;
  const ids = new Set(clips.map((c) => c.id));
  const tracks = sequence.tracks.filter((track) => track.clips.some((c) => ids.has(c.id)));
  const track: Track | undefined = tracks.length === 1 ? tracks[0] : undefined;
  return (
    <>
      <PropertySection title={t("inspector.audioFx.clip")}>
        {!clip?.sequence && <AddRow args={undefined} readOnly={readOnly} />}
        {clip?.sequence ? (
          <p className="inspector__note text-small">{t("compound.audioFx")}</p>
        ) : clip ? (
          <ChainBlocks
            store={store}
            chain={{ kind: "clip", clip, target: { clips: [clip.id] } }}
            nodes={nodesOf(clip.components)}
            readOnly={readOnly}
          />
        ) : (
          <p className="inspector__note text-small">{t("inspector.audioFx.oneClip")}</p>
        )}
      </PropertySection>
      {track && (
        <PropertySection
          title={
            track.name
              ? t("inspector.audioFx.track", { name: track.name })
              : t("inspector.audioFx.trackUnnamed")
          }
        >
          <AddRow args={{ track: track.id }} readOnly={readOnly || track.locked} />
          <ChainBlocks
            store={store}
            chain={{ kind: "track", target: { track: track.id } }}
            nodes={nodesOf(track.audioEffects)}
            readOnly={readOnly || track.locked}
          />
        </PropertySection>
      )}
      <PropertySection title={t("inspector.audioFx.master")}>
        <AddRow args={{ master: sequence.id }} readOnly={readOnly} />
        <ChainBlocks
          store={store}
          chain={{ kind: "master", target: { master: sequence.id } }}
          nodes={nodesOf(sequence.masterEffects)}
          readOnly={readOnly}
        />
      </PropertySection>
    </>
  );
}

/** The add buttons (actions), aimed at the section's chain. */
function AddRow({
  args,
  readOnly,
}: {
  args: Record<string, unknown> | undefined;
  readOnly: boolean;
}) {
  if (readOnly) return null;
  return (
    <div className="inspector__audio-add" role="group" aria-label={t("inspector.audioFx.add")}>
      <ActionTextButton id="audioEffects.addEq" {...(args ? { args } : {})}>
        {t("inspector.audioFx.eqShort")}
      </ActionTextButton>
      <ActionTextButton id="audioEffects.addCompressor" {...(args ? { args } : {})}>
        {t("inspector.audioFx.compressor")}
      </ActionTextButton>
      <ActionTextButton id="audioEffects.addLimiter" {...(args ? { args } : {})}>
        {t("inspector.audioFx.limiter")}
      </ActionTextButton>
      <ActionTextButton id="audioEffects.addNoise" {...(args ? { args } : {})}>
        {t("noise.nameShort")}
      </ActionTextButton>
    </div>
  );
}

function ChainBlocks({
  store,
  chain,
  nodes,
  readOnly,
}: {
  store: ProjectStore;
  chain: Chain;
  nodes: AudioNode[];
  readOnly: boolean;
}) {
  if (nodes.length === 0)
    return <p className="inspector__note text-small">{t("inspector.audioFx.none")}</p>;
  return (
    <>
      {nodes.map((node, index) => (
        <NodeBlock
          key={node.id}
          store={store}
          chain={chain}
          node={node}
          index={index}
          count={nodes.length}
          readOnly={readOnly}
        />
      ))}
    </>
  );
}

function NodeBlock({
  store,
  chain,
  node,
  index,
  count,
  readOnly,
}: {
  store: ProjectStore;
  chain: Chain;
  node: AudioNode;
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
  const clip = chain.kind === "clip" ? chain.clip : undefined;
  const local = clip ? playhead - clip.start : 0;
  const name = NAMES[node.type];
  const report = (result: { ok: boolean; error?: { message: string } }) => {
    if (!result.ok && result.error) toast(result.error.message, { kind: "danger" });
  };
  const run = (type: string, payload: Record<string, unknown>) =>
    report(store.dispatch({ type, payload: { target: chain.target, id: node.id, ...payload } }));
  const set = (field: string, value: number | boolean) => ({
    target: chain.target,
    id: node.id,
    values: { [field]: value },
    ...(clip ? { time: playhead } : {}),
  });

  // A number that follows an expression shows what it gives (S7.6); chains of tracks and the
  // master have none.
  const driven =
    clip &&
    (
      shownClip(
        store.project.sequences.find((s) =>
          s.tracks.some((track) => track.clips.some((c) => c.id === clip.id)),
        ),
        clip,
      ).components as unknown as (typeof node)[]
    ).find((c) => c.id === node.id);
  const expression = useExpressions(clip ? [clip] : [], [node as never], {
    component: node.type,
    effect: node.id,
  });

  /** The value a number shows at the playhead (its keys there, when it has keys). */
  const shown = (row: Row & { kind: "number" }) => {
    const keys = (driven ?? node).keys?.[row.field];
    const stored = keys?.length ? valueAt(keys, local) : node[row.field];
    return typeof stored === "number" ? stored : row.default;
  };

  const handlers = (field: string) => ({
    expression: expression([field]),
    onBegin: () => {
      if (view.get().playing) actions.run("playback.pause");
      try {
        gesture.current = store.beginGesture(
          `inspector:audioEffect.${node.id}.${field}`,
          "audioEffect.set",
        );
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
      }
    },
    onPreview: (v: number) => gesture.current?.preview(set(field, v)),
    onCommit: (v: number) => {
      const running = gesture.current;
      gesture.current = null;
      if (running) report(running.commit(set(field, v)));
      else report(store.dispatch({ type: "audioEffect.set", payload: set(field, v) }));
    },
    onCancel: () => {
      gesture.current?.cancel();
      gesture.current = null;
    },
    disabled: readOnly,
  });

  /** A number's keyframe control (clips only): keys through the keyframe commands, by node id. */
  const keyframe = (field: string): KeyframeState | undefined => {
    if (!clip) return undefined;
    const keys = node.keys?.[field] ?? [];
    const times = keys.filter((k) => k.t >= 0).map((k) => clip.start + k.t);
    const on = keys.some((k) => k.t === local);
    const earlier = times.filter((time) => time < playhead);
    const later = times.filter((time) => time > playhead);
    const go = (time: number) => {
      void actions.ctx.link?.pause();
      view.set({ playhead: time });
    };
    const payload = { clips: [clip.id], component: node.type, effect: node.id, fields: [field] };
    return {
      state: on ? "on" : keys.length ? "animated" : "none",
      onToggle: () => {
        if (readOnly) return;
        if (local < 0 || local > clip.duration) {
          toast(t("inspector.keyframe.outside"));
          return;
        }
        if (view.get().playing) actions.run("playback.pause");
        report(
          store.dispatch({
            type: on ? "keyframe.remove" : "keyframe.add",
            payload: { ...payload, time: view.get().playhead },
          }),
        );
      },
      onPrevious: earlier.length ? () => go(Math.max(...earlier)) : undefined,
      onNext: later.length ? () => go(Math.min(...later)) : undefined,
      onEase: (preset) =>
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
        <span className="r-toolbar__spacer" />
        <IconButton
          icon="chevron-up"
          label={t("inspector.effects.earlier")}
          size="sm"
          disabled={readOnly || index === 0}
          onClick={() => run("audioEffect.move", { to: index - 1 })}
        />
        <IconButton
          icon="chevron-down"
          label={t("inspector.effects.later")}
          size="sm"
          disabled={readOnly || index === count - 1}
          onClick={() => run("audioEffect.move", { to: index + 1 })}
        />
        <IconButton
          icon={node.enabled ? "visible" : "hidden"}
          label={node.enabled ? t("inspector.effects.turnOff") : t("inspector.effects.turnOn")}
          size="sm"
          aria-pressed={node.enabled}
          disabled={readOnly}
          onClick={() => run("audioEffect.set", { enabled: !node.enabled })}
        />
        <IconButton
          icon="delete"
          label={t("inspector.effects.remove", { name })}
          size="sm"
          disabled={readOnly}
          onClick={() => run("audioEffect.remove", {})}
        />
      </div>
      {ROWS[node.type].map((row) =>
        row.kind === "toggle" ? (
          <PropertyChoice key={row.field} label={row.label}>
            <div className="r-segmented r-segmented--sm" role="group" aria-label={row.label}>
              {[false, true].map((value) => (
                <button
                  key={String(value)}
                  type="button"
                  aria-pressed={(node[row.field] === true) === value}
                  disabled={readOnly}
                  onClick={() =>
                    report(
                      store.dispatch({ type: "audioEffect.set", payload: set(row.field, value) }),
                    )
                  }
                >
                  {value ? t("inspector.key.on") : t("inspector.key.off")}
                </button>
              ))}
            </div>
          </PropertyChoice>
        ) : (
          <PropertyRow
            key={row.field}
            label={row.label}
            value={shown(row)}
            min={row.min}
            max={row.max}
            step={row.step}
            precision={row.precision}
            unit={row.unit}
            defaultValue={row.default}
            keyframe={keyframe(row.field)}
            keyable={clip !== undefined}
            {...(row.log ? { scale: "log" as const } : {})}
            {...handlers(row.field)}
          />
        ),
      )}
      {node.type === "audioNoise" && (
        <div className="inspector__effect-update">
          <p className="inspector__note text-small">
            {node["profile"] ? t("noise.learned") : t("noise.notLearned")}
          </p>
          {!readOnly && (
            <ActionTextButton
              id="audioEffects.learnNoise"
              args={{ ...(chain.kind === "clip" ? {} : chain.target), id: node.id }}
            >
              {node["profile"] ? t("noise.learnAgain") : t("noise.learn")}
            </ActionTextButton>
          )}
        </div>
      )}
    </div>
  );
}

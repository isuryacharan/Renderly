// "Keyframes from a sound" (S8.5, decision 0054): the window that asks which sound a property
// follows, and how far it moves, and bakes the answer into keyframes in one undo step. Opened from
// a property's keyframe control or the palette; attaches `ctx.soundKeys`.

import {
  drivableRange,
  namedComponent,
  propertyOf,
  valueAt,
  type Clip,
  type Expression,
  type Jobs,
  type Key,
  type Project,
  type ViewStore,
} from "@renderly/core";
import type { ProjectSession } from "@renderly/storage";
import {
  Button,
  Dialog,
  Icon,
  NumericField,
  Select,
  useToast,
  type ShownAs,
} from "@renderly/ui/react";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useActions } from "../actions/react";
import type { ExpressionEditTarget } from "../actions/registry";
import { analysisCacheFor } from "../editor/analysis";
import type { MediaStatus } from "../editor/media-status";
import { formatDuration } from "../format";
import { t } from "../i18n";
import { clipName } from "../inspector/Inspector";
import { linkableProperties } from "../links/properties";
import type { Beats } from "./beats";
import {
  likelySource,
  SoundLevels,
  soundSources,
  soundValues,
  suggestedRange,
  type Heard,
  type SoundKeysChoice,
} from "./sound-keys";

type Component = Record<string, unknown> & {
  type: string;
  keys?: Record<string, Key[]>;
  exprs?: Record<string, Expression>;
};

/** A property that can be chosen: what the command takes, and how its numbers are shown. */
interface Choice {
  target: ExpressionEditTarget;
  shown: ShownAs;
}

interface Opened {
  clips: string[];
  /** Given when a property's row opened the window. */
  choice: Choice | null;
}

const anyNumber: [number, number] = [-Infinity, Infinity];

/** How the palette's window shows a number it has no row for. */
function shownFor(label: string, component: string, path: string, size: [number, number]): ShownAs {
  const range = drivableRange(component, path);
  const limits: [number, number] = [range?.min ?? -Infinity, range?.max ?? Infinity];
  const last = path.replace(/^.*\.(?=[a-zA-Z]{2})/, "");
  if (/^position\.[xy]$/.test(path) && (component === "transform" || component === "camera"))
    return {
      label,
      display: size[path.endsWith("x") ? 0 : 1],
      precision: 0,
      unit: "px",
      range: limits,
    };
  if (last === "rotation") return { label, display: 1, precision: 1, unit: "°", range: limits };
  if (/^(scale|anchor)\b/.test(path) || (range?.max === 1 && (range.min ?? -1) >= -1))
    return { label, display: 100, precision: 1, unit: "%", range: limits };
  return { label, display: 1, precision: 2, range: limits };
}

const find = (project: Project, id: string) => {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) {
      const clip = track.clips.find((c) => c.id === id);
      if (clip) return { sequence, clip };
    }
  return null;
};

/** The properties all of `clips` have, each once; a linked scale is one. */
function choicesFor(project: Project, clips: readonly Clip[], size: [number, number]): Choice[] {
  const ids = clips.map((c) => c.id);
  const key = (p: { component: string; effect?: string; path: string }) =>
    `${p.component}/${p.effect ?? ""}/${p.path}`;
  const [own = [], ...others] = clips.map((c) => linkableProperties(project, c));
  const shared = own.filter((p) => others.every((o) => o.some((q) => key(q) === key(p))));
  const linked = clips.every((c) => {
    const transform = namedComponent(c, "transform", undefined) as {
      uniform?: boolean;
      separated?: string[];
    } | null;
    return transform?.uniform !== false && !transform?.separated?.includes("scale");
  });
  return shared.flatMap(({ component, effect, path, label }): Choice[] => {
    const both = linked && component === "transform" && /^scale\.[xy]$/.test(path);
    if (both && path === "scale.y") return [];
    const name = both ? label.replace(/ X$/, "") : label;
    return [
      {
        target: {
          clips: ids,
          component,
          ...(effect === undefined ? {} : { effect }),
          paths: both ? ["scale.x", "scale.y"] : [path],
        },
        shown: shownFor(name, component, path, size),
      },
    ];
  });
}

export function SoundKeysCentre({
  session,
  project,
  view,
  status,
  jobs,
  beats,
}: {
  session: ProjectSession;
  project: Project;
  view: ViewStore;
  status: MediaStatus;
  jobs: Jobs;
  beats: Beats;
}) {
  const actions = useActions();
  const [opened, setOpened] = useState<Opened | null>(null);
  const levels = useMemo(() => new SoundLevels(jobs, analysisCacheFor(session)), [jobs, session]);
  useEffect(() => () => levels.close(), [levels]);
  useEffect(() => {
    actions.attach({
      soundKeys: {
        open: (target, shown) => {
          const state = view.get();
          if (state.playing) actions.run("playback.pause");
          const unlocked = new Set(
            session.store.project.sequences
              .find((s) => s.id === state.sequence)
              ?.tracks.flatMap((track) => (track.locked ? [] : track.clips.map((c) => c.id))),
          );
          const clips = target?.clips ?? state.selection.filter((id) => unlocked.has(id));
          setOpened({ clips: [...clips], choice: target && shown ? { target, shown } : null });
        },
      },
    });
    return () => actions.attach({ soundKeys: null });
  }, [actions, session, view]);
  return (
    opened && (
      <SoundKeysDialog
        opened={opened}
        session={session}
        project={project}
        view={view}
        status={status}
        beats={beats}
        levels={levels}
        onClose={() => setOpened(null)}
      />
    )
  );
}

function SoundKeysDialog({
  opened,
  session,
  project,
  view,
  status,
  beats,
  levels,
  onClose,
}: {
  opened: Opened;
  session: ProjectSession;
  project: Project;
  view: ViewStore;
  status: MediaStatus;
  beats: Beats;
  levels: SoundLevels;
  onClose: () => void;
}) {
  const id = useId();
  const toast = useToast();
  const media = useSyncExternalStore(
    (changed) => status.subscribe(changed),
    () => status.all(),
  );
  const first = find(project, opened.clips[0] ?? "");
  const sequence = first?.sequence;
  const sources = sequence
    ? soundSources(project, sequence, (m) => media.get(m)?.status === "online")
    : [];
  const [sound, setSound] = useState(() => likelySource(sources, first?.clip)?.clip.id ?? null);
  const [property, setProperty] = useState(0);
  const [follow, setFollow] = useState<"level" | "beats">("level");
  const [typed, setTyped] = useState<{ low?: number; high?: number }>({});
  const [smoothing, setSmoothing] = useState(100);
  const [attack, setAttack] = useState(40);
  const [decay, setDecay] = useState(250);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Closing the window while the sound is read leaves the reading to finish, and changes nothing.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const clips = opened.clips.flatMap((c) => find(project, c)?.clip ?? []);
  const choices = opened.choice
    ? [opened.choice]
    : sequence
      ? choicesFor(project, clips, [sequence.width, sequence.height])
      : [];
  const choice = choices[property];
  const source = sources.find((s) => s.clip.id === sound);

  // What the property is now, and whether something else decides it.
  const path = choice?.target.paths[0] ?? "";
  const components = choice
    ? clips.map(
        (c) => namedComponent(c, choice.target.component, choice.target.effect) as Component | null,
      )
    : [];
  const driven = components.some((c) => choice?.target.paths.some((p) => c?.exprs?.[p]));
  const now = (() => {
    const at = components[0] && propertyOf(components[0], path);
    if (!at) return typeof choice?.target.unstored === "number" ? choice.target.unstored : 0;
    const keys = components[0]?.keys?.[at.list];
    if (!keys?.length) return at.value;
    const value = valueAt(keys, view.get().playhead - (clips[0] as Clip).start);
    return typeof value === "number" ? value : ((value as number[])[at.axis ?? 0] as number);
  })();
  const [min, max] = choice?.shown.range ?? anyNumber;
  const clamp = (value: number) => Math.min(max, Math.max(min, value));
  const suggested = suggestedRange(path, now, Number.isFinite(max - min) ? { min, max } : null);
  const low = typed.low ?? clamp(suggested[0]);
  const high = typed.high ?? clamp(suggested[1]);

  const blocked =
    sources.length === 0
      ? t("soundKeys.none.sounds")
      : !choice
        ? t("soundKeys.none.properties")
        : driven
          ? t("soundKeys.error.driven")
          : null;
  const error = blocked ?? problem;

  const make = async (): Promise<string | null> => {
    if (!choice || !source) return t("soundKeys.error.gone");
    const state = status.get(source.item.id);
    if (state?.status !== "online") return t("soundKeys.error.offline");
    const heard =
      follow === "level"
        ? await levels.peaks(source.item, source.stream, state.file)
        : await beats.analyse(source.item.id, source.stream);
    if (!open.current) return null;
    if (!heard.ok) return heard.reason === "cancelled" ? "" : heard.message;

    // The clips as they are now: they may have changed while the sound was read.
    const { store } = session;
    const at = find(store.project, source.clip.id);
    const targets = choice.target.clips.flatMap((c) => find(store.project, c)?.clip ?? []);
    if (!at || at.clip.media !== source.item.id || targets.length < choice.target.clips.length)
      return t("soundKeys.error.gone");
    const how: SoundKeysChoice =
      follow === "level" ? { low, high, follow, smoothing } : { low, high, follow, attack, decay };
    const what: Heard =
      follow === "level"
        ? { peaks: heard.value as Uint8Array }
        : { beats: heard.value as Extract<Heard, { beats: unknown }>["beats"] };
    const baked = soundValues(store.project, at.sequence, at.clip, targets, what, how);
    if (!baked) return t("soundKeys.error.overlap");
    if (low !== high && baked.values.every((v) => v === low))
      return t(follow === "level" ? "soundKeys.error.silent" : "soundKeys.error.noBeats");

    const { component, effect, paths, unstored } = choice.target;
    let refused: string | null = null;
    store.transaction(t("soundKeys.step"), () => {
      const run = (type: string, payload: Record<string, unknown>) => {
        const result = store.dispatch({ type, payload });
        if (!result.ok) refused = result.error.message;
        return result.ok;
      };
      return (
        (unstored === undefined ||
          run("effect.set", {
            clips: choice.target.clips,
            id: effect,
            param: path.split(".")[1],
            value: unstored,
          })) &&
        run("keyframe.bake", {
          clips: choice.target.clips,
          component,
          ...(effect === undefined ? {} : { effect }),
          paths,
          start: baked.start,
          values: baked.values,
        })
      );
    });
    if (refused !== null) return refused;
    let count = 0;
    for (const clip of choice.target.clips) {
      const made = find(store.project, clip)?.clip;
      const held = made && (namedComponent(made, component, effect) as Component | null);
      const list = held && propertyOf(held, path)?.list;
      count += (list && held.keys?.[list]?.length) || 0;
    }
    toast(t("soundKeys.done", { count, name: source.item.name }));
    onClose();
    return null;
  };
  const apply = async () => {
    setWorking(true);
    setProblem(null);
    const message = await make();
    if (!open.current) return;
    setWorking(false);
    if (message) setProblem(message);
  };

  const ms = (label: string, value: number, set: (value: number) => void) => (
    <>
      <span className="r-label">{label}</span>
      <NumericField
        label={label}
        value={value}
        min={0}
        max={5000}
        step={10}
        unit="ms"
        onChange={set}
      />
    </>
  );
  const shown = choice?.shown;
  const end = (which: "low" | "high", value: number) => {
    const label = t(`soundKeys.${follow}.${which}`);
    const display = shown?.display ?? 1;
    const precision = shown?.precision ?? 2;
    return (
      <>
        <span className="r-label">{label}</span>
        <NumericField
          label={label}
          value={value * display}
          min={min * display}
          max={max * display}
          step={precision === 0 ? 1 : 1 / 10 ** (precision - 1)}
          precision={precision}
          {...(shown?.unit ? { unit: shown.unit } : {})}
          onChange={(v) => {
            setTyped({ ...typed, [which]: clamp(v / display) });
            setProblem(null);
          }}
        />
      </>
    );
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={
        opened.choice
          ? t("soundKeys.title.of", { property: opened.choice.shown.label })
          : t("soundKeys.title")
      }
      actions={
        <>
          <Button onClick={onClose}>{t("soundKeys.cancel")}</Button>
          <Button
            variant="primary"
            disabled={working || blocked !== null || !source}
            onClick={() => void apply()}
          >
            {working ? t("soundKeys.working") : t("soundKeys.apply")}
          </Button>
        </>
      }
    >
      <div className="sound-keys">
        {clips.length > 1 && (
          <p className="r-dialog__text">{t("soundKeys.several", { count: clips.length })}</p>
        )}
        {sources.length > 0 && choices.length > 0 && (
          <div className="r-form">
            <label htmlFor={`${id}-sound`}>{t("soundKeys.sound")}</label>
            <Select
              id={`${id}-sound`}
              value={sound}
              options={sources.map(({ clip }) => ({
                value: clip.id,
                label: t("soundKeys.sound.option", {
                  name: clipName(project, clip),
                  start: formatDuration(clip.start),
                }),
              }))}
              onChange={(value) => {
                setSound(value);
                setProblem(null);
              }}
            />
            <label htmlFor={`${id}-follow`}>{t("soundKeys.follow")}</label>
            <Select
              id={`${id}-follow`}
              value={follow}
              options={[
                { value: "level", label: t("soundKeys.follow.level") },
                { value: "beats", label: t("soundKeys.follow.beats") },
              ]}
              onChange={(value) => {
                setFollow(value);
                setProblem(null);
              }}
            />
            {!opened.choice && (
              <>
                <label htmlFor={`${id}-property`}>{t("soundKeys.property")}</label>
                <Select
                  id={`${id}-property`}
                  value={property}
                  options={choices.map((c, value) => ({ value, label: c.shown.label }))}
                  onChange={(value) => {
                    setProperty(value);
                    setTyped({});
                    setProblem(null);
                  }}
                />
              </>
            )}
            {end("low", low)}
            {end("high", high)}
            {follow === "level" ? (
              ms(t("soundKeys.smoothing"), smoothing, setSmoothing)
            ) : (
              <>
                {ms(t("soundKeys.attack"), attack, setAttack)}
                {ms(t("soundKeys.decay"), decay, setDecay)}
              </>
            )}
          </div>
        )}
        <p className="sound-keys__help text-small">{t("soundKeys.help")}</p>
        <div role="status">
          {error && (
            <span className="r-field-message">
              <Icon name="warning" />
              {error}
            </span>
          )}
        </div>
      </div>
    </Dialog>
  );
}

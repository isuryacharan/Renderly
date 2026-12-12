// The windows of property links (S7.6): the expression of a property, with the links its names
// stand for, checked and evaluated as it is typed; and staggering the selected clips. Attaches
// `ctx.links` for the actions that open them.

import {
  flicksPerFrame,
  isLive,
  linkNameProblem,
  tryExpression,
  type Clip,
  type Expression,
  type ExpressionTrial,
  type LinkBinding,
  type Project,
  type ProjectStore,
  type Sequence,
  type ViewStore,
} from "@renderly/core";
import { Button, Dialog, Icon, IconButton, NumericField, Select } from "@renderly/ui/react";
import { useEffect, useId, useMemo, useState } from "react";
import { staggerable } from "../actions/link-actions";
import { useActions } from "../actions/react";
import type { ExpressionEditTarget } from "../actions/registry";
import { formatDuration } from "../format";
import { t } from "../i18n";
import { clipName } from "../inspector/Inspector";
import { linkableProperties, pathWords } from "./properties";

export function LinkWindows({
  store,
  project,
  view,
}: {
  store: ProjectStore;
  project: Project;
  view: ViewStore;
}) {
  const actions = useActions();
  const [target, setTarget] = useState<ExpressionEditTarget | null>(null);
  const [staggering, setStaggering] = useState<string[] | null>(null);
  useEffect(() => {
    actions.attach({
      links: {
        edit: (next) => {
          if (view.get().playing) actions.run("playback.pause");
          setTarget(next);
        },
        stagger: () => setStaggering(staggerable(actions.ctx)),
      },
    });
    return () => actions.attach({ links: null });
  }, [actions, view]);
  return (
    <>
      {target && (
        <ExpressionDialog
          key={JSON.stringify(target)}
          store={store}
          project={project}
          view={view}
          target={target}
          onClose={() => setTarget(null)}
        />
      )}
      {staggering && (
        <StaggerDialog store={store} clips={staggering} onClose={() => setStaggering(null)} />
      )}
    </>
  );
}

const sequenceWith = (project: Project, clip: string): Sequence | undefined =>
  project.sequences.find((s) => s.tracks.some((track) => track.clips.some((c) => c.id === clip)));

type Component = Record<string, unknown> & {
  type: string;
  id?: string;
  exprs?: Record<string, Expression>;
};

const componentIn = (clip: Clip | undefined, target: ExpressionEditTarget) =>
  (clip?.components as unknown as Component[] | undefined)?.find(
    (c) => c.type === target.component && (target.effect === undefined || c.id === target.effect),
  );

/** The sequence with an effect's parameter stored at its default, when it is not stored yet. */
function withStored(sequence: Sequence, target: ExpressionEditTarget): Sequence {
  if (target.unstored === undefined) return sequence;
  const key = (target.paths[0] as string).split(".")[1] as string;
  return {
    ...sequence,
    tracks: sequence.tracks.map((track) => ({
      ...track,
      clips: track.clips.map((clip) =>
        clip.id !== target.clips[0]
          ? clip
          : ({
              ...clip,
              components: clip.components.map((c) =>
                (c as Component).id === target.effect
                  ? {
                      ...(c as Component),
                      params: {
                        [key]: target.unstored,
                        ...((c as Component)["params"] as object | undefined),
                      },
                    }
                  : c,
              ),
            } as Clip),
      ),
    })),
  };
}

interface Row {
  /** For React: rows keep their fields when another is removed. */
  key: number;
  name: string;
  binding: LinkBinding;
}

/** A link named after its clip ("Title 2.mp4" is title_2), or "link" when that makes no name. */
export function linkName(clip: string): string {
  const name = clip
    .replace(/\.\w+$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[_0-9]+|_+$/g, "")
    .slice(0, 20);
  return name === "" || linkNameProblem(name) ? "link" : name;
}

const number = (value: number) => String(Number(value.toFixed(4)));

function ExpressionDialog({
  store,
  project,
  view,
  target,
  onClose,
}: {
  store: ProjectStore;
  project: Project;
  view: ViewStore;
  target: ExpressionEditTarget;
  onClose: () => void;
}) {
  const id = useId();
  const actions = useActions();
  const first = target.clips[0] as string;
  const stored = sequenceWith(project, first);
  const sequence = useMemo(() => stored && withStored(stored, target), [stored, target]);
  const clips = useMemo(() => sequence?.tracks.flatMap((track) => track.clips) ?? [], [sequence]);
  const held = useMemo(() => {
    const exprs = target.clips.flatMap((c) =>
      target.paths.flatMap(
        (path) =>
          componentIn(
            clips.find((x) => x.id === c),
            target,
          )?.exprs?.[path] ?? [],
      ),
    );
    return exprs[0];
    // Only what was there when the window opened.
  }, []);
  const [source, setSource] = useState(held?.source ?? "");
  const [rows, setRows] = useState<Row[]>(() =>
    Object.entries(held?.links ?? {}).map(([name, binding], key) => ({ key, name, binding })),
  );
  const [problem, setProblem] = useState<string | null>(null);
  if (!sequence || !stored) return null;

  const frame = flicksPerFrame(sequence.fps);
  const playhead = view.get().playhead;
  /** Core names clips by id: say their names. */
  const named = (message: string) =>
    clips.reduce(
      (text, clip) => text.replaceAll(clip.id, clipName(project, clip)),
      message.charAt(0).toUpperCase() + message.slice(1),
    );
  // The clips with a number to read, the edited one included (another of its numbers).
  const choices = clips
    .map((clip) => ({ clip, properties: linkableProperties(project, clip) }))
    .filter((c) => c.properties.length > 0);

  const names = rows.map((r) => r.name);
  const duplicate = names.find((name, i) => names.indexOf(name) !== i);
  const links = Object.fromEntries(rows.map((r) => [r.name, r.binding]));
  const trial: ExpressionTrial | null =
    source.trim() === ""
      ? null
      : tryExpression(
          sequence,
          {
            clip: first,
            component: target.component,
            effect: target.effect,
            path: target.paths[0] as string,
          },
          { source, links },
          playhead,
        );
  const error =
    duplicate !== undefined
      ? linkNameProblem(duplicate) || `${duplicate}?`
      : trial && !trial.ok
        ? trial.offset === undefined
          ? named(trial.message)
          : t("links.error.at", { message: named(trial.message), at: trial.offset + 1 })
        : problem;

  const edit = (next: Row[]) => {
    setRows(next);
    setProblem(null);
  };
  const add = () => {
    // Another clip first; its opacity or first number, until something else is chosen.
    const choice = choices.find((c) => !target.clips.includes(c.clip.id)) ?? choices[0];
    if (!choice) return;
    const property =
      choice.properties.find(
        (p) => p.component === target.component && p.path === target.paths[0],
      ) ?? choice.properties[0];
    if (!property) return;
    const base = linkName(clipName(project, choice.clip));
    let name = base;
    for (let n = 2; names.includes(name); n++) name = `${base}${n}`;
    edit([
      ...rows,
      {
        key: Math.max(-1, ...rows.map((r) => r.key)) + 1,
        name,
        binding: {
          clip: choice.clip.id,
          component: property.component,
          ...(property.effect === undefined ? {} : { effect: property.effect }),
          path: property.path,
          delay: 0,
        },
      },
    ]);
    // The plain case is done with it: the property follows the other one.
    if (source.trim() === "" || source.trim() === "value") setSource(name);
  };
  const rename = (row: Row, name: string) => {
    // The expression follows a name being changed.
    if (/^[A-Za-z_]\w*$/.test(name) && /^[A-Za-z_]\w*$/.test(row.name))
      setSource(source.replace(new RegExp(`\\b${row.name}\\b`, "g"), name));
    edit(rows.map((r) => (r.key === row.key ? { ...r, name } : r)));
  };
  const rebind = (row: Row, binding: LinkBinding) =>
    edit(rows.map((r) => (r.key === row.key ? { ...r, binding } : r)));

  const apply = () => {
    let message: string | null = null;
    store.transaction(t("links.step.set"), () => {
      const run = (type: string, payload: Record<string, unknown>) => {
        const result = store.dispatch({ type, payload });
        if (!result.ok) message = named(result.error.message);
        return result.ok;
      };
      if (
        target.unstored !== undefined &&
        !run("effect.set", {
          clips: target.clips,
          id: target.effect,
          param: (target.paths[0] as string).split(".")[1],
          value: target.unstored,
        })
      )
        return false;
      return target.clips.every((clip) =>
        target.paths.every((path) =>
          run("expr.set", {
            clip,
            component: target.component,
            ...(target.effect === undefined ? {} : { effect: target.effect }),
            path,
            source,
            links,
          }),
        ),
      );
    });
    if (message) setProblem(message);
    else onClose();
  };

  const ready = trial?.ok === true && duplicate === undefined;
  const path = target.paths[0] as string;
  // Both axes of a linked scale are its one "scale".
  const pathLabel = pathWords(target.paths.length > 1 ? path.replace(/\.[xy]$/, "") : path);
  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={t("links.title", { property: pathLabel })}
      actions={
        <>
          {held && (
            <Button
              variant="ghost"
              onClick={() => {
                actions.run("expression.remove", { target });
                onClose();
              }}
            >
              {t("links.remove")}
            </Button>
          )}
          <Button onClick={onClose}>{t("links.cancel")}</Button>
          <Button variant="primary" disabled={!ready} onClick={apply}>
            {t("links.apply")}
          </Button>
        </>
      }
    >
      <form
        className="links"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) apply();
        }}
      >
        {target.clips.length > 1 && (
          <p className="r-dialog__text">{t("links.several", { count: target.clips.length })}</p>
        )}
        <label className="r-label" htmlFor={`${id}-source`}>
          {t("links.source")}
        </label>
        <div className={`r-field links__source${error ? " r-field--invalid" : ""}`}>
          <input
            id={`${id}-source`}
            type="text"
            spellCheck={false}
            autoComplete="off"
            autoFocus
            value={source}
            placeholder={t("links.source.placeholder")}
            aria-invalid={error !== null}
            aria-describedby={`${id}-state ${id}-help`}
            onChange={(event) => {
              setSource(event.target.value);
              setProblem(null);
            }}
          />
        </div>
        <div id={`${id}-state`} role="status" className="links__state text-small">
          {error ? (
            <span className="r-field-message">
              <Icon name="warning" />
              {error}
            </span>
          ) : trial?.ok ? (
            t("links.result", { value: number(trial.value) })
          ) : (
            " "
          )}
        </div>
        <p id={`${id}-help`} className="links__help text-small">
          {t("links.help")}
        </p>
        <h3 className="text-body-strong links__heading">{t("links.links")}</h3>
        {rows.length === 0 ? (
          <p className="links__help text-small">{t("links.none")}</p>
        ) : (
          // The fields have these names for assistive technology too.
          <div className="links__row links__columns r-label" aria-hidden="true">
            <span>{t("links.name")}</span>
            <span>{t("links.clip")}</span>
            <span>{t("links.property")}</span>
            <span>{t("links.delay")}</span>
          </div>
        )}
        {rows.map((row) => {
          const live = isLive(row.binding) ? row.binding : null;
          const properties = choices.find((c) => c.clip.id === live?.clip)?.properties ?? [];
          const at = (p: { component: string; effect?: string | undefined; path: string }) =>
            `${p.component}/${p.effect ?? ""}/${p.path}`;
          const now = trial?.ok ? trial.links[row.name] : undefined;
          return (
            <div
              key={row.key}
              className="links__row"
              role="group"
              aria-label={t("links.row", { name: row.name })}
            >
              <div
                className={`r-field links__name${linkNameProblem(row.name) ? " r-field--invalid" : ""}`}
              >
                <input
                  type="text"
                  spellCheck={false}
                  aria-label={t("links.name")}
                  value={row.name}
                  onChange={(event) => rename(row, event.target.value)}
                />
              </div>
              {live ? (
                <>
                  <Select
                    aria-label={t("links.clip")}
                    value={live.clip}
                    options={choices.map(({ clip }) => ({
                      value: clip.id,
                      label: t("links.option", {
                        name: clipName(project, clip),
                        start: formatDuration(clip.start),
                      }),
                    }))}
                    onChange={(clip) => {
                      const of = choices.find((c) => c.clip.id === clip)?.properties ?? [];
                      const same = of.find(
                        (p) => p.component === live.component && p.path === live.path,
                      );
                      const next = same ?? of[0];
                      if (!next) return;
                      rebind(row, {
                        clip,
                        component: next.component,
                        ...(next.effect === undefined ? {} : { effect: next.effect }),
                        path: next.path,
                        delay: live.delay,
                      });
                    }}
                  />
                  <Select
                    aria-label={t("links.property")}
                    value={at(live)}
                    options={properties.map((p) => ({ value: at(p), label: p.label }))}
                    onChange={(value) => {
                      const next = properties.find((p) => at(p) === value);
                      if (!next) return;
                      rebind(row, {
                        clip: live.clip,
                        component: next.component,
                        ...(next.effect === undefined ? {} : { effect: next.effect }),
                        path: next.path,
                        delay: live.delay,
                      });
                    }}
                  />
                  <NumericField
                    label={t("links.delay")}
                    value={live.delay / frame}
                    min={0}
                    max={Math.floor((3600 * 705_600_000) / frame)}
                    unit={t("links.delay.unit")}
                    onChange={(frames) =>
                      rebind(row, { ...live, delay: Math.round(frames) * frame })
                    }
                  />
                </>
              ) : (
                <span className="links__baked text-small">{t("links.baked")}</span>
              )}
              <span className="links__now text-small r-tabular">
                {now === undefined ? "" : t("links.now", { value: String(Number(now.toFixed(2))) })}
              </span>
              <IconButton
                icon="close"
                label={t("links.unlink", { name: row.name })}
                onClick={() => edit(rows.filter((r) => r.key !== row.key))}
              />
            </div>
          );
        })}
        <div>
          <Button onClick={add} disabled={choices.length === 0}>
            {t("links.add")}
          </Button>
        </div>
        {/* Enter in a field applies. */}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function StaggerDialog({
  store,
  clips,
  onClose,
}: {
  store: ProjectStore;
  clips: string[];
  onClose: () => void;
}) {
  const id = useId();
  const [frames, setFrames] = useState(3);
  const [order, setOrder] = useState<"selection" | "track">("track");
  const [problem, setProblem] = useState<string | null>(null);
  const sequence = sequenceWith(store.project, clips[0] as string);
  if (!sequence) return null;
  const apply = () => {
    const result = store.dispatch({
      type: "clip.stagger",
      payload: { clips, step: frames * flicksPerFrame(sequence.fps), order },
    });
    if (result.ok) onClose();
    else setProblem(result.error.message);
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("links.stagger.title")}
      actions={
        <>
          <Button onClick={onClose}>{t("links.cancel")}</Button>
          <Button variant="primary" onClick={apply}>
            {t("links.stagger.apply")}
          </Button>
        </>
      }
    >
      <p className="r-dialog__text">{t("links.stagger.text", { count: clips.length })}</p>
      <div className="r-form">
        <span className="r-label">{t("links.stagger.step")}</span>
        <NumericField
          label={t("links.stagger.step")}
          value={frames}
          min={0}
          max={10_000}
          unit={t("links.delay.unit")}
          onChange={(next) => {
            setFrames(Math.round(next));
            setProblem(null);
          }}
        />
        <label className="r-label" htmlFor={`${id}-order`}>
          {t("links.stagger.order")}
        </label>
        <Select
          id={`${id}-order`}
          value={order}
          options={[
            { value: "track", label: t("links.stagger.order.track") },
            { value: "selection", label: t("links.stagger.order.selection") },
          ]}
          onChange={setOrder}
        />
      </div>
      {problem && (
        <p className="r-field-message" role="alert">
          <Icon name="warning" />
          {problem}
        </p>
      )}
    </Dialog>
  );
}

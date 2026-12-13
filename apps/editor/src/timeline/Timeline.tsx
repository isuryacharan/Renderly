// The timeline panel: a toolbar, track headers (React, so they are real buttons for keyboard and
// screen readers) and the canvas track area (TimelineView).

import {
  LABEL_COLORS,
  camerasByTrack,
  isCaptionTrack,
  TEXT_STYLE_PRESETS,
  secondsToFlicks,
  type Project,
  type Track,
  type ViewStore,
} from "@renderly/core";
import type { ProjectSession } from "@renderly/storage";
import {
  Icon,
  IconButton,
  MenuButton,
  Splitter,
  localPoint,
  useToast,
  type IconName,
} from "@renderly/ui/react";
import { ActionButton, ActionSegment, actionItem, useActions } from "../actions/react";
import { t } from "../i18n";
import { useEffect, useReducer, useRef, useState } from "react";
import type { MediaStatus } from "../editor/media-status";
import {
  edgeScroll,
  layoutRows,
  RULER_HEIGHT,
  TRACK_MAX_HEIGHT,
  TRACK_MIN_HEIGHT,
} from "./geometry";
import { trackDrop, type TrackDrop } from "./track-order";
import { TimelineView } from "./view";
import { applyEffect, applyOnNewAdjustment, currentSequence } from "../effects/apply";
import { transitionLibrary } from "../effects/transitions";
import { transitionFields } from "../actions/transition-actions";
import { addShapeId, NEW_SHAPES } from "../actions/shape-actions";
import { addStyledId } from "../actions/text-actions";
import { Waveforms } from "./waveforms";
import { analysisCacheFor } from "../editor/analysis";
import { VoiceOverBar } from "../audio/VoiceOverBar";
import { LevelMeter } from "../viewer/LevelMeter";

declare global {
  interface Window {
    /** Dev builds only: the timeline, for the end-to-end checks and the benchmark. */
    renderlyTimeline?: TimelineView;
  }
}

/** A camera moves what these tracks draw; captions and sound stay where they are. */
const drawsUnderCamera = (track: Track) =>
  track.kind !== "audio" && track.kind !== "effect" && !isCaptionTrack(track);

const KIND_ICON: Record<Track["kind"], IconName> = {
  video: "video",
  audio: "audio",
  text: "text",
  effect: "effect",
};

export function Timeline({
  session,
  project,
  readOnly,
  view,
  status,
}: {
  session: ProjectSession;
  project: Project;
  readOnly: boolean;
  view: ViewStore;
  status: MediaStatus;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [timeline, setTimeline] = useState<TimelineView | null>(null);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const toast = useToast();
  const actions = useActions();
  const latest = useRef({ readOnly, toast });
  const [meterLink] = useState(() => () => actions.ctx.link);
  latest.current = { readOnly, toast };

  useEffect(() => {
    if (!host.current) return;
    let draw = () => {};
    const waveforms = new Waveforms(
      analysisCacheFor(session),
      (media) => {
        const state = status.get(media);
        return state?.status === "online" && !state.unsupported ? state.file : null;
      },
      () => draw(),
    );
    const created = new TimelineView(host.current, {
      waveforms,
      store: session.store,
      view,
      status,
      readOnly: () => latest.current.readOnly,
      onError: (message) => latest.current.toast(message, { kind: "danger" }),
      onChange: () => {
        refresh();
        actions.changed();
      },
      onEditMarker: (id) => actions.ctx.dialogs?.editMarker(id),
      onOpenCompound: () => actions.run("compound.open"),
      // A library effect dropped on a clip, or on an effect track's empty stretch (S3.4).
      onEffectDrop: (key, target) => {
        const report = (message: string) => latest.current.toast(message, { kind: "danger" });
        if ("clip" in target) {
          const result = applyEffect(session.store, key, [target.clip]);
          if (result.ok) view.set({ selection: [target.clip] });
          else report(result.message);
          return;
        }
        const sequence = currentSequence(session.store, view);
        if (!sequence) return;
        const result = applyOnNewAdjustment(
          session.store,
          sequence,
          target.track,
          target.time,
          key,
        );
        if (result.ok) view.set({ selection: [result.clip] });
        else report(result.message);
      },
      // A library transition dropped on a cut: `transition.add` on the outgoing clip, replacing
      // one it has (one undo step); the clip is selected so its Transition section shows.
      transitionDefaults: (key) => {
        // From the index when the pack is not here yet (packs load on demand).
        const item = transitionLibrary.info(key);
        return item
          ? { duration: secondsToFlicks(item.defaultDuration), overlap: item.overlap }
          : null;
      },
      onTransitionDrop: (key, clip) => {
        const fields = transitionFields(key);
        if (!fields) return;
        const result = session.store.dispatch({
          type: "transition.add",
          payload: { clips: [clip], ...fields },
        });
        if (result.ok) view.set({ selection: [clip] });
        else latest.current.toast(result.error.message, { kind: "danger" });
      },
    });
    draw = () => created.invalidate();
    setTimeline(created);
    actions.attach({ timeline: created });
    if (import.meta.env.DEV) window.renderlyTimeline = created;
    return () => {
      actions.attach({ timeline: null });
      created.destroy();
      waveforms.close();
      if (window.renderlyTimeline === created) delete window.renderlyTimeline;
    };
  }, [session, view, status, actions]);

  const sequence =
    project.sequences.find((s) => s.id === view.get().sequence) ?? project.sequences[0];
  const rows = timeline?.rows ?? (sequence ? layoutRows(sequence) : []);
  const counts = new Map<string, number>();
  // Tracks a camera moves somewhere say so (S7.4): what it films depends on their order.
  const films = sequence ? camerasByTrack(sequence) : [];
  const filmed = new Set(
    (sequence?.tracks ?? [])
      .filter((tr, i) => (films[i]?.length ?? 0) > 0 && drawsUnderCamera(tr))
      .map((tr) => tr.id),
  );
  const labels = new Map<string, string>();
  for (const track of sequence?.tracks ?? []) {
    const n = (counts.get(track.kind) ?? 0) + 1;
    counts.set(track.kind, n);
    labels.set(track.id, t(`timeline.trackName.${track.kind}`, { n }));
  }

  const setFlags = (
    track: Track,
    flags: Partial<Pick<Track, "locked" | "hidden" | "muted" | "solo" | "magnetic">>,
  ) => {
    const result = session.store.dispatch({
      type: "track.set",
      payload: { tracks: [track.id], ...flags },
    });
    if (!result.ok) toast(result.error.message, { kind: "danger" });
  };

  const scrollY = timeline?.scrollY ?? 0;
  const empty = rows.length === 0;

  // Dragging a header up or down reorders tracks (owner, 2026-12-11): a line shows where the track
  // goes, held inside its own group; Escape cancels; the drop is one `track.move`.
  const headsScroll = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<{ track: string; drop: TrackDrop } | null>(null);
  const startHeadDrag = (event: React.PointerEvent, trackId: string) => {
    const area = headsScroll.current;
    if (event.button !== 0 || readOnly || !timeline || !area) return;
    if ((event.target as Element).closest("button, .r-splitter, [role=separator]")) return;
    event.preventDefault();
    const startY = event.clientY;
    let pointerY = 0;
    let live = false;
    let drop: TrackDrop | null = null;
    let frame = 0;
    const update = () => {
      drop = trackDrop(timeline.rows, trackId, pointerY + timeline.scrollY);
      setDragging(drop ? { track: trackId, drop } : null);
    };
    const tick = () => {
      const dy = edgeScroll(pointerY, 0, area.clientHeight);
      if (dy !== 0) {
        timeline.scrollRowsBy(dy);
        update();
      }
      frame = requestAnimationFrame(tick);
    };
    const end = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      setDragging(null);
    };
    const move = (e: PointerEvent) => {
      pointerY = localPoint(area, e).y;
      if (!live && Math.abs(e.clientY - startY) < 4) return;
      if (!live) {
        live = true;
        frame = requestAnimationFrame(tick);
      }
      update();
    };
    const up = () => {
      const chosen = live ? drop : null;
      end();
      if (chosen?.moves) timeline.moveTrack(trackId, chosen.to);
    };
    const cancel = () => end();
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      end();
    };
    pointerY = localPoint(area, event).y;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
  };
  const stepItem = (track: Track, direction: "up" | "down") => {
    const item = actionItem(
      actions,
      direction === "up" ? "timeline.moveThisTrackUp" : "timeline.moveThisTrackDown",
      { track: track.id },
    );
    return { ...item, disabled: readOnly || !timeline?.canStepTracks([track.id], direction) };
  };

  return (
    <section className="r-panel timeline" aria-label={t("timeline.title")}>
      <div className="r-panel__header timeline__toolbar">
        <h2 className="text-body-strong timeline__title">{t("timeline.title")}</h2>
        <ActionSegment
          ids={["timeline.selectTool", "timeline.bladeTool"]}
          label={t("timeline.tool")}
        />
        <ActionButton id="timeline.split" />
        <ActionButton id="clip.rejoin" />
        <ActionButton id="timeline.deleteLeft" />
        <ActionButton id="timeline.deleteRight" />
        <ActionButton id="clip.freeze" />
        <ActionButton id="clip.mirror" />
        <ActionButton id="clip.rotate" />
        <ActionButton id="clip.detachAudio" />
        <ActionButton id="clip.link" />
        <ActionButton id="clip.stagger" />
        <ActionButton id="audio.crossfade" />
        <ActionButton id="compound.make" />
        <ActionButton id="compound.open" />
        <ActionButton id="compound.expand" />
        <ActionButton id="timeline.delete" />
        <MenuButton
          label={<Icon name="label" />}
          aria-label={t("timeline.label.menu")}
          tooltip={t("timeline.label.tooltip")}
          className="r-button r-button--icon r-button--sm"
          disabled={readOnly || !actions.isEnabled("clip.label.none")}
          items={[...LABEL_COLORS, "none"].map((label) =>
            actionItem(actions, `clip.label.${label}`),
          )}
        />
        <ActionButton id="edit.pasteAttributes" />
        <ActionButton id="marker.add" />
        <ActionButton id="timeline.markIn" />
        <ActionButton id="timeline.markOut" />
        <ActionButton id="timeline.clearRange" />
        <ActionButton id="timeline.snapping" />
        <ActionButton id="timeline.insertMode" />
        <ActionButton id="beats.mark" />
        {/* Shapes (S10.3): at the playhead. */}
        <MenuButton
          label={<Icon name="shape" />}
          aria-label={t("shape.addMenu")}
          tooltip={t("shape.addMenu")}
          className="r-button r-button--icon r-button--sm"
          disabled={!actions.isEnabled(addShapeId("rectangle"))}
          items={NEW_SHAPES.map((kind) => actionItem(actions, addShapeId(kind)))}
        />
        <ActionButton id="voiceOver.open" />
        <ActionButton id="graph.lane" />
        <span className="r-toolbar__spacer" />
        <MenuButton
          label={<Icon name="render" />}
          aria-label={t("prerender.menu")}
          tooltip={t("prerender.menu")}
          className="r-button r-button--icon r-button--sm"
          items={[
            actionItem(actions, "prerender.render"),
            {
              ...actionItem(actions, "prerender.auto"),
              checked: actions.isPressed("prerender.auto") ?? false,
            },
            "separator",
            actionItem(actions, "prerender.clear"),
          ]}
        />
        <ActionButton id="graph.toggle" />
        <ActionButton id="timeline.zoomOut" />
        <ActionButton id="timeline.zoomIn" />
        <ActionButton id="timeline.fit" />
      </div>
      <VoiceOverBar />
      <div className="timeline__body">
        {dragging && (
          <div
            className="timeline__track-drop"
            data-testid="track-drop"
            aria-hidden="true"
            style={{ top: RULER_HEIGHT + dragging.drop.lineY - scrollY }}
          />
        )}
        <div className="timeline__heads">
          <div className="timeline__corner" style={{ height: RULER_HEIGHT }}>
            <ActionButton id="timeline.addVideoTrack" />
            <ActionButton id="timeline.addAudioTrack" />
            <ActionButton id="timeline.addAdjustmentLayer" />
            <ActionButton id="timeline.addNull" />
            <ActionButton id="timeline.addCamera" />
            {/* Text (S4.3): at the playhead, plain or in a style preset. */}
            <ActionButton id="text.add" />
            <MenuButton
              label={<Icon name="chevron-down" />}
              aria-label={t("text.addMenu")}
              tooltip={t("text.addMenu")}
              className="r-button r-button--icon r-button--sm"
              disabled={!actions.isEnabled("text.add")}
              items={TEXT_STYLE_PRESETS.map((preset) =>
                actionItem(actions, addStyledId(preset.id)),
              )}
            />
          </div>
          <div
            className="timeline__heads-scroll"
            ref={headsScroll}
            onWheel={(event) => timeline?.scrollRowsBy(event.deltaY)}
          >
            <ul
              className={`timeline__heads-list${readOnly ? "" : " timeline__heads-list--movable"}`}
              aria-label={t("timeline.tracks")}
              style={{ transform: `translateY(${-scrollY}px)` }}
            >
              {rows.map(({ track, height }) => {
                const label = labels.get(track.id) ?? "";
                const name = track.name || label;
                return (
                  <li
                    key={track.id}
                    className={`timeline__head${track.hidden ? " timeline__head--hidden" : ""}${
                      dragging?.track === track.id ? " timeline__head--dragging" : ""
                    }`}
                    style={{ height }}
                    data-track={track.id}
                    onPointerDown={(event) => startHeadDrag(event, track.id)}
                  >
                    <div className="timeline__head-resize">
                      <Splitter
                        orientation="horizontal"
                        label={t("timeline.track.resize", { name })}
                        value={height}
                        min={TRACK_MIN_HEIGHT}
                        max={TRACK_MAX_HEIGHT}
                        onChange={(value) => timeline?.setTrackHeight(track.id, value)}
                      />
                    </div>
                    <span className="timeline__head-name text-caption" title={name}>
                      <Icon name={KIND_ICON[track.kind]} />
                      {name}
                      {filmed.has(track.id) && (
                        <span
                          className="timeline__head-filmed"
                          role="img"
                          aria-label={t("timeline.track.filmed")}
                          title={t("timeline.track.filmed")}
                        >
                          <Icon name="camera" />
                        </span>
                      )}
                    </span>
                    {(track.kind === "audio" || track.kind === "video") && (
                      <LevelMeter
                        link={meterLink}
                        levels={(state) => [state.track(track.id)]}
                        className="timeline__meter"
                        label={t("timeline.track.level", { name })}
                      />
                    )}
                    <span className="timeline__head-buttons">
                      <MenuButton
                        label={<Icon name="more" />}
                        aria-label={t("timeline.track.moreFor", { name })}
                        tooltip={t("timeline.track.more")}
                        className="r-button r-button--icon r-button--sm"
                        disabled={readOnly}
                        items={[
                          stepItem(track, "up"),
                          stepItem(track, "down"),
                          actionItem(actions, "timeline.deleteTrack", { track: track.id }, true),
                        ]}
                      />
                      <IconButtonPressed
                        icon={track.locked ? "locked" : "unlocked"}
                        label={
                          track.locked
                            ? t("timeline.track.unlock", { name })
                            : t("timeline.track.lock", { name })
                        }
                        pressed={track.locked}
                        disabled={readOnly}
                        onClick={() => setFlags(track, { locked: !track.locked })}
                      />
                      {track.kind !== "audio" && (
                        <IconButtonPressed
                          icon={track.hidden ? "hidden" : "visible"}
                          label={
                            track.hidden
                              ? t("timeline.track.show", { name })
                              : t("timeline.track.hide", { name })
                          }
                          pressed={track.hidden}
                          disabled={readOnly}
                          onClick={() => setFlags(track, { hidden: !track.hidden })}
                        />
                      )}
                      {(track.kind === "audio" || track.kind === "video") && (
                        <IconButtonPressed
                          icon={track.muted ? "muted" : "volume"}
                          label={
                            track.muted
                              ? t("timeline.track.unmute", { name })
                              : t("timeline.track.mute", { name })
                          }
                          pressed={track.muted}
                          disabled={readOnly}
                          onClick={() => setFlags(track, { muted: !track.muted })}
                        />
                      )}
                      {(track.kind === "audio" || track.kind === "video") && (
                        <IconButtonPressed
                          icon="magnetic"
                          label={
                            track.magnetic
                              ? t("timeline.track.magnetOff", { name })
                              : t("timeline.track.magnetOn", { name })
                          }
                          pressed={track.magnetic}
                          disabled={readOnly || track.locked}
                          onClick={() => setFlags(track, { magnetic: !track.magnetic })}
                        />
                      )}
                      {(track.kind === "audio" || track.kind === "video") && (
                        <IconButtonPressed
                          icon="solo"
                          label={
                            track.solo
                              ? t("timeline.track.unsolo", { name })
                              : t("timeline.track.solo", { name })
                          }
                          pressed={track.solo}
                          disabled={readOnly}
                          onClick={() => setFlags(track, { solo: !track.solo })}
                        />
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
        <div className="timeline__tracks" ref={host}>
          {empty && (
            <p className="timeline__empty">
              {readOnly ? t("timeline.empty.readOnly") : t("timeline.empty")}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

function IconButtonPressed({
  pressed,
  ...rest
}: {
  icon: IconName;
  label: string;
  shortcut?: string;
  pressed: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return <IconButton size="sm" aria-pressed={pressed} {...rest} />;
}

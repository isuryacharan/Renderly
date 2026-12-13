// The export dialog: a video, a sound-only file, a GIF or the current frame. Formats and codecs
// are probed on this machine and only what can be encoded is offered; the last choice and which
// encoders worked are remembered in this browser (memory.ts). The file is chosen with the save
// picker (or, in a browser without one, downloaded when it is done: save.ts), then the export
// runs as a job and the dialog closes: editing goes on meanwhile.

import { usePersonModel } from "../ai/inputs";
import {
  flicksToSeconds,
  formatTimecode,
  FLICKS_PER_SECOND,
  snapToFrame,
  type Rate,
} from "@renderly/core";
import { Button, Dialog, Icon, NumericField, Select, Tabs } from "@renderly/ui/react";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import {
  encoderRecord,
  lastChoice,
  probeEncoders,
  rememberChoice,
  usableKbps,
  type Encoders,
} from "./memory";
import {
  ALL_PRESETS,
  applyPreset,
  aspectMismatch,
  chooseCaptions,
  AUDIO_FORMATS,
  AUDIO_KBPS,
  CODEC_NAMES,
  CONTAINER_AUDIO,
  CONTAINER_CODECS,
  CONTAINER_NAMES,
  workingContainers,
  fileName,
  fileType,
  frameCount,
  GIF_FPS,
  GIF_WIDTHS,
  QUALITY_NAMES,
  rateLabel,
  RATES,
  SIZES,
  toSettings,
  type AudioFormat,
  type CaptionsMode,
  type ExportChoice,
  type ExportKind,
  type ExportRange,
  type Sidecar,
  type SoundCodec,
  type VideoContainer,
} from "./options";
import { canChooseWhereToSave, saveTarget } from "./save";
import type { VideoCodec } from "mediabunny";
import { t } from "../i18n";

/** What the dialog needs to know about the sequence. */
export interface DialogSequence {
  id: string;
  /** Its in to out span when it has marks (S2.9): offered first. */
  marked?: ExportRange | undefined;
  width: number;
  height: number;
  fps: Rate;
  duration: number;
  playhead: number;
  /** The selected clips' span, if any. */
  selection: ExportRange | null;
  /** The sequence has captions (S4.8): a subtitle file can be written next to the video. */
  captions?: boolean;
  /** Something in it reads the person mask (S11.1). */
  persons?: boolean;
}

export type { Sidecar } from "./options";
/** The subtitle files chosen, each with where it goes. */
export type SidecarFiles = { format: "srt" | "vtt"; file: FileSystemFileHandle }[];

type RangeMode = "all" | "given" | "selection" | "custom";

const KINDS: { id: ExportKind; label: string }[] = [
  { id: "video", label: t("export.kind.video") },
  { id: "audio", label: t("export.kind.audio") },
  { id: "gif", label: t("export.kind.gif") },
  { id: "frame", label: t("export.kind.frame") },
];

/** GIFs longer than this are large and slow to open: say so. */
const LONG_GIF_SECONDS = 15;

export function ExportDialog({
  open,
  onClose,
  projectName,
  sequence,
  sequences,
  kind: initialKind,
  range: givenRange,
  onStart,
  onError,
}: {
  open: boolean;
  onClose: () => void;
  projectName: string;
  sequence: DialogSequence | null;
  /**
   * The sequences to choose from while a compound clip is open (S7.2): the whole project first,
   * then the compound on screen. Without it there is nothing to choose.
   */
  sequences?: { options: { value: string; label: string }[]; onChoose: (id: string) => void };
  kind?: ExportKind;
  /** A range offered first (the timeline's in/out, once there is one). */
  range?: ExportRange;
  onStart: (
    choice: ExportChoice,
    range: ExportRange | null,
    file: FileSystemFileHandle,
    sidecars?: SidecarFiles,
  ) => void;
  onError: (message: string) => void;
}) {
  const id = useId();
  const [choice, setChoice] = useState<ExportChoice>(lastChoice);
  const [encoders, setEncoders] = useState<Encoders | null>(null);
  const [rangeMode, setRangeMode] = useState<RangeMode>("all");
  const [custom, setCustom] = useState<ExportRange>({ from: 0, to: 0 });
  const [busy, setBusy] = useState(false);
  const person = usePersonModel();
  const record = useMemo(() => (open ? encoderRecord() : {}), [open]);

  // On opening: the kind asked for, and the range offered first.
  useEffect(() => {
    if (!open) return;
    if (initialKind) setChoice((c) => ({ ...c, kind: initialKind }));
  }, [open]);
  useEffect(() => {
    if (!open) return;
    setRangeMode(givenRange ? "given" : "all");
    setCustom(givenRange ?? sequence?.selection ?? { from: 0, to: sequence?.duration ?? 0 });
  }, [open, sequence?.id]);

  // What this machine can encode, at the size being exported.
  const basis = sequence
    ? {
        width: sequence.width,
        height: sequence.height,
        fps: sequence.fps,
        background: undefined,
        luts: undefined,
      }
    : null;
  const preview = basis ? toSettings(choice, basis, null) : null;
  const probeKey = preview ? `${preview.width}x${preview.height}@${preview.fps}` : "";
  useEffect(() => {
    if (!open || !preview) return;
    let current = true;
    void probeEncoders(preview.width, preview.height, preview.fps).then((found) => {
      if (current) setEncoders(found);
    });
    return () => {
      current = false;
    };
  }, [open, probeKey]);

  // Keep the codecs on ones that can be encoded, preferring ones that worked before. Also after a
  // preset sets a codec this browser lacks (AAC in Chrome on Linux): the codecs are dependencies.
  useEffect(() => {
    if (!encoders) return;
    setChoice((c) => {
      const video = CONTAINER_CODECS[c.container].filter((v) => encoders.video.has(v));
      const audio = CONTAINER_AUDIO[c.container].filter((a) => encoders.audio.has(a));
      const prefer = <T extends string>(list: T[], kind: string, now: T) =>
        list.includes(now) && record[`${kind}:${now}`] !== "failed"
          ? now
          : (list.find((x) => record[`${kind}:${x}`] === "worked") ??
            list.find((x) => record[`${kind}:${x}`] !== "failed") ??
            list[0] ??
            now);
      const videoCodec = prefer(video, "video", c.videoCodec);
      const audioCodec = prefer(audio, "audio", c.audioCodec);
      // The bitrate the sound's codec takes: the platform AAC encoder takes only a few.
      const soundCodec =
        c.kind === "audio" ? (AUDIO_FORMATS[c.audioFormat].codec ?? audioCodec) : audioCodec;
      const audioKbps = usableKbps(c.audioKbps, encoders.audioKbps[soundCodec]);
      return videoCodec === c.videoCodec && audioCodec === c.audioCodec && audioKbps === c.audioKbps
        ? c
        : { ...c, videoCodec, audioCodec, audioKbps };
    });
  }, [
    encoders,
    choice.container,
    choice.kind,
    choice.videoCodec,
    choice.audioCodec,
    choice.audioFormat,
    choice.audioKbps,
    record,
  ]);

  if (!sequence || !preview || !basis) return null;
  const frame = FLICKS_PER_SECOND * (sequence.fps[1] / sequence.fps[0]);
  const range: ExportRange | null =
    rangeMode === "given" && givenRange
      ? givenRange
      : rangeMode === "selection" && sequence.selection
        ? sequence.selection
        : rangeMode === "custom"
          ? custom
          : null;
  const span = range ?? { from: 0, to: sequence.duration };
  const seconds = flicksToSeconds(Math.max(0, span.to - span.from));
  const set = (change: Partial<ExportChoice>) =>
    setChoice((c) => ({
      ...c,
      ...change,
      preset: change.preset ?? (c.kind === "video" ? "custom" : c.preset),
    }));
  const kind = choice.kind;
  const preset = ALL_PRESETS.find((p) => p.id === choice.preset);
  const sidecar = choice.sidecar;
  const setSidecar = (value: Sidecar) => setChoice((c) => ({ ...c, sidecar: value }));
  const videoCodecs = CONTAINER_CODECS[choice.container];
  const audioCodecs = CONTAINER_AUDIO[choice.container];
  const canVideo = encoders?.video.has(choice.videoCodec) ?? false;
  const canAudio =
    kind === "audio"
      ? choice.audioFormat === "wav" ||
        (encoders?.audio.has(AUDIO_FORMATS[choice.audioFormat].codec as SoundCodec) ?? false)
      : (encoders?.audio.has(choice.audioCodec) ?? false);
  // Where nothing in this container can be encoded, the containers that work here (R.3).
  const working = encoders ? workingContainers(encoders) : [];
  const elsewhere =
    kind === "video" && encoders && (!canVideo || !canAudio) && !working.includes(choice.container)
      ? working.length > 0
        ? t("export.problem.container", {
            container: CONTAINER_NAMES[choice.container],
            others: working.map((c) => CONTAINER_NAMES[c]).join(", "),
          })
        : t("export.problem.noVideo")
      : null;
  const problem =
    kind !== "frame" && span.to <= span.from
      ? t("export.problem.emptyRange")
      : elsewhere
        ? elsewhere
        : kind === "video" && encoders && !canVideo
          ? t("export.problem.video", {
              codec: CODEC_NAMES[choice.videoCodec] ?? choice.videoCodec,
              width: preview.width,
              height: preview.height,
            })
          : kind === "video" && encoders && !canAudio
            ? t("export.problem.sound", {
                codec: CODEC_NAMES[choice.audioCodec] ?? choice.audioCodec,
              })
            : kind === "audio" && encoders && !canAudio
              ? t("export.problem.audioFormat", { format: AUDIO_FORMATS[choice.audioFormat].label })
              : null;
  const waiting = kind !== "frame" && kind !== "gif" && encoders === null;
  const choosing = canChooseWhereToSave();

  const start = async () => {
    const type = fileType(choice);
    setBusy(true);
    try {
      const handle = await saveTarget({
        id: "renderly-export",
        suggestedName: fileName(projectName, choice),
        types: [{ description: type.description, accept: { [type.mime]: [`.${type.extension}`] } }],
      });
      rememberChoice(choice);
      // Subtitle files (S4.8): asked for next, starting in the video's folder, named after it.
      const sidecars: SidecarFiles = [];
      if (kind === "video" && sequence.captions && sidecar !== "none") {
        const base = handle.name.replace(/\.[^.]+$/, "");
        for (const format of sidecar === "both" ? (["srt", "vtt"] as const) : [sidecar]) {
          const file = await saveTarget({
            id: "renderly-export",
            startIn: handle,
            suggestedName: `${base}.${format}`,
            types: [
              {
                description: format === "srt" ? "SubRip" : "WebVTT",
                accept: {
                  [format === "srt" ? "application/x-subrip" : "text/vtt"]: [`.${format}`],
                },
              },
            ],
          }).catch((error: unknown) => {
            // Closing this picker skips the file; the video still exports.
            if (error instanceof DOMException && error.name === "AbortError") return null;
            throw error;
          });
          if (file) sidecars.push({ format, file });
        }
      }
      onStart(choice, kind === "frame" ? null : range, handle, sidecars);
      onClose();
    } catch (error) {
      // Closing the picker is not an error.
      if (!(error instanceof DOMException && error.name === "AbortError"))
        onError(
          t("export.error.saveThere", {
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
    } finally {
      setBusy(false);
    }
  };

  const select = <T extends string | number>(
    label: string,
    value: T,
    options: { value: T; label: string; disabled?: boolean }[],
    onChange: (value: T) => void,
  ): ReactNode => {
    const field = `${id}-${label.replace(/\W+/g, "-")}`;
    return (
      <>
        <label className="r-label" htmlFor={field}>
          {label}
        </label>
        <Select id={field} value={value} options={options} onChange={onChange} />
      </>
    );
  };
  const unavailable = (codec: string) =>
    encoders !== null &&
    !(encoders.video.has(codec as VideoCodec) || encoders.audio.has(codec as SoundCodec));
  const codecLabel = (kindOf: string, codec: string) => {
    const name = CODEC_NAMES[codec] ?? codec;
    return unavailable(codec)
      ? t("export.codec.unavailable", { codec: name })
      : record[`${kindOf}:${codec}`] === "failed"
        ? t("export.codec.failed", { codec: name })
        : name;
  };

  const rangeRows = (
    <>
      {select<RangeMode>(
        t("export.range"),
        rangeMode,
        [
          { value: "all", label: t("export.range.all") },
          ...(givenRange ? [{ value: "given" as const, label: t("export.range.given") }] : []),
          {
            value: "selection",
            label: t("export.range.selection"),
            disabled: !sequence.selection,
          },
          { value: "custom", label: t("export.range.custom") },
        ],
        setRangeMode,
      )}
      {rangeMode === "custom" && (
        <>
          <span className="r-label">{t("export.range.fromTo")}</span>
          <div className="export__range">
            <NumericField
              label={t("export.range.start")}
              value={flicksToSeconds(custom.from)}
              min={0}
              max={flicksToSeconds(sequence.duration)}
              step={1}
              precision={2}
              unit="s"
              onChange={(s) =>
                setCustom((r) => ({
                  ...r,
                  from: snapToFrame(Math.round(s * FLICKS_PER_SECOND), sequence.fps),
                }))
              }
            />
            <NumericField
              label={t("export.range.end")}
              value={flicksToSeconds(custom.to)}
              min={0}
              max={flicksToSeconds(sequence.duration)}
              step={1}
              precision={2}
              unit="s"
              onChange={(s) =>
                setCustom((r) => ({
                  ...r,
                  to: snapToFrame(Math.round(s * FLICKS_PER_SECOND), sequence.fps),
                }))
              }
            />
          </div>
        </>
      )}
    </>
  );

  const frames = kind === "video" || kind === "gif" ? frameCount(preview, span) : 0;
  const summary =
    kind === "frame"
      ? t("export.summary.frame", {
          width: sequence.width,
          height: sequence.height,
          timecode: formatTimecode(Math.floor(sequence.playhead / frame) * frame, sequence.fps),
        })
      : kind === "audio"
        ? t("export.summary.audio", { duration: formatSeconds(seconds) })
        : t("export.summary.video", {
            width: preview.width,
            height: preview.height,
            fps: rateLabel(preview.frameRate ?? [preview.fps, 1]),
            duration: formatSeconds(seconds),
            frames,
          });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("export.title")}
      actions={
        <>
          <Button onClick={onClose}>{t("export.cancel")}</Button>
          <Button
            variant="primary"
            type="submit"
            form={id}
            disabled={busy || waiting || problem !== null}
          >
            <Icon name="export" />
            {t("export.start")}
          </Button>
        </>
      }
    >
      <Tabs
        label={t("export.kind.label")}
        tabs={KINDS}
        value={kind}
        onChange={(k) => setChoice((c) => ({ ...c, kind: k as ExportKind }))}
      />
      <form
        id={id}
        className="r-form export__form"
        onSubmit={(event) => {
          event.preventDefault();
          void start();
        }}
        onKeyDown={(event) => {
          // Enter in a number field commits the number; it does not start the export.
          if (event.key === "Enter" && (event.target as HTMLElement).closest(".r-field--number"))
            event.preventDefault();
        }}
      >
        {sequences &&
          select<string>(
            t("export.field.sequence"),
            sequence.id,
            sequences.options,
            sequences.onChoose,
          )}
        {kind === "video" && (
          <>
            {select(
              t("export.field.preset"),
              choice.preset,
              [
                ...ALL_PRESETS.map((p) => ({ value: p.id, label: p.label })),
                { value: "custom", label: t("export.preset.custom") },
              ],
              (value) => setChoice((c) => applyPreset(c, value)),
            )}
            {select<VideoContainer>(
              t("export.field.format"),
              choice.container,
              (Object.keys(CONTAINER_NAMES) as VideoContainer[]).map((c) => ({
                value: c,
                label: CONTAINER_NAMES[c],
              })),
              (container) => set({ container }),
            )}
            {select<VideoCodec>(
              t("export.field.videoCodec"),
              choice.videoCodec,
              videoCodecs.map((c) => ({
                value: c,
                label: codecLabel("video", c),
                disabled: unavailable(c),
              })),
              (videoCodec) => set({ videoCodec }),
            )}
            {select<number>(
              t("export.field.resolution"),
              choice.size,
              SIZES.map((size) => {
                const s = toSettings({ ...choice, size }, basis, null);
                return {
                  value: size,
                  label:
                    size === 0
                      ? t("export.resolution.sequence", { width: s.width, height: s.height })
                      : `${s.width} × ${s.height}`,
                };
              }),
              (size) => set({ size }),
            )}
            {select<string>(
              t("export.field.frameRate"),
              choice.rate,
              [
                {
                  value: "sequence",
                  label: t("export.frameRate.sequence", { fps: rateLabel(sequence.fps) }),
                },
                ...RATES,
              ],
              (rate) => set({ rate }),
            )}
            {select<ExportChoice["quality"]>(
              t("export.field.quality"),
              choice.quality,
              (Object.keys(QUALITY_NAMES) as ExportChoice["quality"][]).map((q) => ({
                value: q,
                label: QUALITY_NAMES[q],
              })),
              (quality) => set({ quality }),
            )}
            {choice.quality === "bitrate" && (
              <>
                <span className="r-label">{t("export.field.bitrate")}</span>
                <NumericField
                  label={t("export.videoBitrate")}
                  value={choice.videoMbps}
                  min={0.5}
                  max={200}
                  step={1}
                  precision={1}
                  unit="Mbps"
                  onChange={(videoMbps) => set({ videoMbps })}
                />
              </>
            )}
            {select<SoundCodec>(
              t("export.field.audioCodec"),
              choice.audioCodec,
              audioCodecs.map((c) => ({
                value: c,
                label: codecLabel("audio", c),
                disabled: unavailable(c),
              })),
              (audioCodec) => set({ audioCodec }),
            )}
            {select<number>(
              t("export.field.audioBitrate"),
              choice.audioKbps,
              AUDIO_KBPS.map((k) => ({
                value: k,
                label: `${k} kbps`,
                disabled: encoders !== null && !encoders.audioKbps[choice.audioCodec].includes(k),
              })),
              (audioKbps) => set({ audioKbps }),
            )}
            {rangeRows}
          </>
        )}
        {kind === "audio" && (
          <>
            {select<AudioFormat>(
              t("export.field.format"),
              choice.audioFormat,
              (Object.keys(AUDIO_FORMATS) as AudioFormat[]).map((f) => ({
                value: f,
                label: AUDIO_FORMATS[f].label,
              })),
              (audioFormat) => setChoice((c) => ({ ...c, audioFormat })),
            )}
            {choice.audioFormat !== "wav" &&
              select<number>(
                t("export.field.bitrate"),
                choice.audioKbps,
                AUDIO_KBPS.map((k) => ({
                  value: k,
                  label: `${k} kbps`,
                  disabled:
                    encoders !== null &&
                    !encoders.audioKbps[AUDIO_FORMATS[choice.audioFormat].codec ?? "aac"].includes(
                      k,
                    ),
                })),
                (audioKbps) => setChoice((c) => ({ ...c, audioKbps })),
              )}
            {rangeRows}
          </>
        )}
        {kind === "video" &&
          sequence.captions &&
          select<CaptionsMode>(
            t("captions.export"),
            choice.captions,
            [
              { value: "burn", label: t("captions.export.burn") },
              { value: "off", label: t("captions.export.off") },
            ],
            (captions) => setChoice((c) => chooseCaptions(c, captions)),
          )}
        {kind === "video" &&
          sequence.captions &&
          select<Sidecar>(
            t("captions.sidecar"),
            sidecar,
            [
              { value: "none", label: t("captions.sidecar.none") },
              { value: "srt", label: t("captions.sidecar.srt") },
              { value: "vtt", label: t("captions.sidecar.vtt") },
              { value: "both", label: t("captions.sidecar.both") },
            ],
            setSidecar,
          )}
        {kind === "gif" && (
          <>
            {select<number>(
              t("export.field.width"),
              choice.gifWidth,
              GIF_WIDTHS.map((w) => ({ value: w, label: `${w} px` })),
              (gifWidth) => setChoice((c) => ({ ...c, gifWidth })),
            )}
            {select<number>(
              t("export.field.frameRate"),
              choice.gifFps,
              GIF_FPS.map((f) => ({ value: f, label: `${f} fps` })),
              (gifFps) => setChoice((c) => ({ ...c, gifFps })),
            )}
            {rangeRows}
          </>
        )}
      </form>
      <p className="r-dialog__text export__summary r-tabular" aria-label={t("export.summary")}>
        {summary}
      </p>
      {sequences && (
        <p className="r-field-message export__info" role="note" data-sequence-note="">
          <Icon name="compound" />
          {sequence.id === sequences.options[0]?.value
            ? t("export.note.wholeProject")
            : t("export.note.onlyCompound")}
        </p>
      )}
      {kind === "video" && preset?.hint && (
        <p className="r-dialog__text export__hint">{preset.hint}</p>
      )}
      {kind === "video" && aspectMismatch(preset, sequence.width, sequence.height) && (
        <p className="r-field-message export__note" role="note">
          <Icon name="warning" />
          {t("export.note.aspect", { width: sequence.width, height: sequence.height })}
        </p>
      )}
      {kind === "video" && sequence.captions && choice.captions === "burn" && (
        <p className="r-dialog__text export__hint">{t("captions.burnIn")}</p>
      )}
      {kind === "video" && sequence.captions && choice.captions === "off" && sidecar !== "none" && (
        <p className="r-dialog__text export__hint">{t("captions.export.offHint")}</p>
      )}
      {kind === "video" && sequence.captions && choice.captions === "off" && sidecar === "none" && (
        <p className="r-field-message export__note" role="note">
          <Icon name="warning" />
          {t("captions.export.offNoFile")}
        </p>
      )}
      {(kind === "video" || kind === "gif") && person !== "installed" && sequence.persons && (
        <p className="r-field-message export__note" role="note" data-person-note="">
          <Icon name="warning" />
          {t("ai.person.export")}
        </p>
      )}
      {kind === "gif" && seconds > LONG_GIF_SECONDS && (
        <p className="r-field-message export__note" role="note">
          <Icon name="warning" />
          {t("export.note.longGif", { seconds: LONG_GIF_SECONDS })}
        </p>
      )}
      {!choosing && (
        <p className="r-field-message export__info" role="note" data-download-note="">
          <Icon name="info" />
          {t("browser.download.note")}
        </p>
      )}
      {waiting && <p className="r-dialog__text">{t("export.checking")}</p>}
      {problem && (
        <p className="r-field-message" role="alert">
          <Icon name="error" />
          {problem}
        </p>
      )}
    </Dialog>
  );
}

function formatSeconds(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, "0")}`;
}

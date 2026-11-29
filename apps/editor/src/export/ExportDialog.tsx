// The export dialog: a video, a sound-only file, a GIF or the current frame. Formats and codecs
// are probed on this machine and only what can be encoded is offered; the last choice and which
// encoders worked are remembered in this browser (memory.ts). The file is chosen with the save
// picker, then the export runs as a job and the dialog closes: editing goes on meanwhile.

import {
  flicksToSeconds,
  formatTimecode,
  FLICKS_PER_SECOND,
  snapToFrame,
  type Rate,
} from "@renderly/core";
import { Button, Dialog, Icon, NumericField, Tabs } from "@renderly/ui/react";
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
  applyPreset,
  aspectMismatch,
  AUDIO_FORMATS,
  AUDIO_KBPS,
  CODEC_NAMES,
  CONTAINER_AUDIO,
  CONTAINER_CODECS,
  CONTAINER_NAMES,
  fileName,
  fileType,
  frameCount,
  GIF_FPS,
  GIF_WIDTHS,
  PRESETS,
  QUALITY_NAMES,
  rateLabel,
  RATES,
  SIZES,
  toSettings,
  type AudioFormat,
  type ExportChoice,
  type ExportKind,
  type ExportRange,
  type SoundCodec,
  type VideoContainer,
} from "./options";
import type { VideoCodec } from "mediabunny";

/** What the dialog needs to know about the sequence. */
export interface DialogSequence {
  width: number;
  height: number;
  fps: Rate;
  duration: number;
  playhead: number;
  /** The selected clips' span, if any. */
  selection: ExportRange | null;
}

type RangeMode = "all" | "given" | "selection" | "custom";

const KINDS: { id: ExportKind; label: string }[] = [
  { id: "video", label: "Video" },
  { id: "audio", label: "Audio" },
  { id: "gif", label: "GIF" },
  { id: "frame", label: "Image" },
];

/** GIFs longer than this are large and slow to open: say so. */
const LONG_GIF_SECONDS = 15;

interface SavePicker {
  showSaveFilePicker?(options: object): Promise<FileSystemFileHandle>;
}

export function ExportDialog({
  open,
  onClose,
  projectName,
  sequence,
  kind: initialKind,
  range: givenRange,
  onStart,
  onError,
}: {
  open: boolean;
  onClose: () => void;
  projectName: string;
  sequence: DialogSequence | null;
  kind?: ExportKind;
  /** A range offered first (the timeline's in/out, once there is one). */
  range?: ExportRange;
  onStart: (choice: ExportChoice, range: ExportRange | null, file: FileSystemFileHandle) => void;
  onError: (message: string) => void;
}) {
  const id = useId();
  const [choice, setChoice] = useState<ExportChoice>(lastChoice);
  const [encoders, setEncoders] = useState<Encoders | null>(null);
  const [rangeMode, setRangeMode] = useState<RangeMode>("all");
  const [custom, setCustom] = useState<ExportRange>({ from: 0, to: 0 });
  const [busy, setBusy] = useState(false);
  const record = useMemo(() => (open ? encoderRecord() : {}), [open]);

  // On opening: the kind asked for, and the range offered first.
  useEffect(() => {
    if (!open) return;
    if (initialKind) setChoice((c) => ({ ...c, kind: initialKind }));
    setRangeMode(givenRange ? "given" : "all");
    setCustom(givenRange ?? sequence?.selection ?? { from: 0, to: sequence?.duration ?? 0 });
  }, [open]);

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

  // Keep the codecs on ones that can be encoded, preferring ones that worked before.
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
  }, [encoders, choice.container, choice.kind, choice.audioFormat, choice.audioKbps, record]);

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
  const preset = PRESETS.find((p) => p.id === choice.preset);
  const videoCodecs = CONTAINER_CODECS[choice.container];
  const audioCodecs = CONTAINER_AUDIO[choice.container];
  const canVideo = encoders?.video.has(choice.videoCodec) ?? false;
  const canAudio =
    kind === "audio"
      ? choice.audioFormat === "wav" ||
        (encoders?.audio.has(AUDIO_FORMATS[choice.audioFormat].codec as SoundCodec) ?? false)
      : (encoders?.audio.has(choice.audioCodec) ?? false);
  const problem =
    kind !== "frame" && span.to <= span.from
      ? "The range is empty."
      : kind === "video" && encoders && !canVideo
        ? `This browser cannot encode ${CODEC_NAMES[choice.videoCodec]} video at ${preview.width} × ${preview.height}.`
        : kind === "video" && encoders && !canAudio
          ? `This browser cannot encode ${CODEC_NAMES[choice.audioCodec]} sound.`
          : kind === "audio" && encoders && !canAudio
            ? `This browser cannot encode ${AUDIO_FORMATS[choice.audioFormat].label}.`
            : null;
  const waiting = kind !== "frame" && kind !== "gif" && encoders === null;
  const picker = window as unknown as SavePicker;

  const start = async () => {
    if (!picker.showSaveFilePicker) {
      onError("This browser cannot save files directly. Use a current desktop Chrome or Edge.");
      return;
    }
    const type = fileType(choice);
    setBusy(true);
    try {
      const handle = await picker.showSaveFilePicker({
        id: "renderly-export",
        suggestedName: fileName(projectName, choice),
        types: [{ description: type.description, accept: { [type.mime]: [`.${type.extension}`] } }],
      });
      rememberChoice(choice);
      onStart(choice, kind === "frame" ? null : range, handle);
      onClose();
    } catch (error) {
      // Closing the picker is not an error.
      if (!(error instanceof DOMException && error.name === "AbortError"))
        onError(`Cannot save there: ${error instanceof Error ? error.message : String(error)}`);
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
        <div className="r-field">
          <select
            id={field}
            value={String(value)}
            onChange={(event) => {
              const picked = options.find((o) => String(o.value) === event.target.value);
              if (picked) onChange(picked.value);
            }}
          >
            {options.map((o) => (
              <option key={String(o.value)} value={String(o.value)} disabled={o.disabled}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </>
    );
  };
  const unavailable = (codec: string) =>
    encoders !== null &&
    !(encoders.video.has(codec as VideoCodec) || encoders.audio.has(codec as SoundCodec));
  const codecLabel = (kindOf: string, codec: string) =>
    `${CODEC_NAMES[codec] ?? codec}${unavailable(codec) ? " (not available here)" : record[`${kindOf}:${codec}`] === "failed" ? " (failed last time)" : ""}`;

  const rangeRows = (
    <>
      {select<RangeMode>(
        "Range",
        rangeMode,
        [
          { value: "all", label: "Whole sequence" },
          ...(givenRange ? [{ value: "given" as const, label: "In to out" }] : []),
          { value: "selection", label: "Selected clips", disabled: !sequence.selection },
          { value: "custom", label: "Custom" },
        ],
        setRangeMode,
      )}
      {rangeMode === "custom" && (
        <>
          <span className="r-label">From, to</span>
          <div className="export__range">
            <NumericField
              label="Range start in seconds"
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
              label="Range end in seconds"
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
      ? `${sequence.width} × ${sequence.height} PNG of the frame at ${formatTimecode(Math.floor(sequence.playhead / frame) * frame, sequence.fps)}`
      : kind === "audio"
        ? `${formatSeconds(seconds)} of stereo sound at 48 kHz`
        : `${preview.width} × ${preview.height} · ${rateLabel(preview.frameRate ?? [preview.fps, 1])} fps · ${formatSeconds(seconds)} · ${frames} frames`;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Export"
      actions={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            type="submit"
            form={id}
            disabled={busy || waiting || problem !== null}
          >
            <Icon name="export" />
            Export…
          </Button>
        </>
      }
    >
      <Tabs
        label="What to export"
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
        {kind === "video" && (
          <>
            {select(
              "Preset",
              choice.preset,
              [
                ...PRESETS.map((p) => ({ value: p.id, label: p.label })),
                { value: "custom", label: "Custom" },
              ],
              (value) => setChoice((c) => applyPreset(c, value)),
            )}
            {select<VideoContainer>(
              "Format",
              choice.container,
              (Object.keys(CONTAINER_NAMES) as VideoContainer[]).map((c) => ({
                value: c,
                label: CONTAINER_NAMES[c],
              })),
              (container) => set({ container }),
            )}
            {select<VideoCodec>(
              "Video codec",
              choice.videoCodec,
              videoCodecs.map((c) => ({
                value: c,
                label: codecLabel("video", c),
                disabled: unavailable(c),
              })),
              (videoCodec) => set({ videoCodec }),
            )}
            {select<number>(
              "Resolution",
              choice.size,
              SIZES.map((size) => {
                const s = toSettings({ ...choice, size }, basis, null);
                return {
                  value: size,
                  label:
                    size === 0
                      ? `Sequence size (${s.width} × ${s.height})`
                      : `${s.width} × ${s.height}`,
                };
              }),
              (size) => set({ size }),
            )}
            {select<string>(
              "Frame rate",
              choice.rate,
              [{ value: "sequence", label: `Sequence (${rateLabel(sequence.fps)} fps)` }, ...RATES],
              (rate) => set({ rate }),
            )}
            {select<ExportChoice["quality"]>(
              "Quality",
              choice.quality,
              (Object.keys(QUALITY_NAMES) as ExportChoice["quality"][]).map((q) => ({
                value: q,
                label: QUALITY_NAMES[q],
              })),
              (quality) => set({ quality }),
            )}
            {choice.quality === "bitrate" && (
              <>
                <span className="r-label">Bitrate</span>
                <NumericField
                  label="Video bitrate in megabits a second"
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
              "Audio codec",
              choice.audioCodec,
              audioCodecs.map((c) => ({
                value: c,
                label: codecLabel("audio", c),
                disabled: unavailable(c),
              })),
              (audioCodec) => set({ audioCodec }),
            )}
            {select<number>(
              "Audio bitrate",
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
              "Format",
              choice.audioFormat,
              (Object.keys(AUDIO_FORMATS) as AudioFormat[]).map((f) => ({
                value: f,
                label: AUDIO_FORMATS[f].label,
              })),
              (audioFormat) => setChoice((c) => ({ ...c, audioFormat })),
            )}
            {choice.audioFormat !== "wav" &&
              select<number>(
                "Bitrate",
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
        {kind === "gif" && (
          <>
            {select<number>(
              "Width",
              choice.gifWidth,
              GIF_WIDTHS.map((w) => ({ value: w, label: `${w} px` })),
              (gifWidth) => setChoice((c) => ({ ...c, gifWidth })),
            )}
            {select<number>(
              "Frame rate",
              choice.gifFps,
              GIF_FPS.map((f) => ({ value: f, label: `${f} fps` })),
              (gifFps) => setChoice((c) => ({ ...c, gifFps })),
            )}
            {rangeRows}
          </>
        )}
      </form>
      <p className="r-dialog__text export__summary r-tabular" aria-label="Summary">
        {summary}
      </p>
      {kind === "video" && preset?.hint && (
        <p className="r-dialog__text export__hint">{preset.hint}</p>
      )}
      {kind === "video" && aspectMismatch(preset, sequence.width, sequence.height) && (
        <p className="r-field-message export__note" role="note">
          <Icon name="warning" />
          The sequence is {sequence.width} × {sequence.height}: the export keeps its shape. Change
          the canvas in the inspector first.
        </p>
      )}
      {kind === "gif" && seconds > LONG_GIF_SECONDS && (
        <p className="r-field-message export__note" role="note">
          <Icon name="warning" />
          GIFs longer than {LONG_GIF_SECONDS} s are large. Choose a shorter range.
        </p>
      )}
      {waiting && <p className="r-dialog__text">Checking which encoders this browser has…</p>}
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

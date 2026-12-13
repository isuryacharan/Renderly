// Recording a voice-over while the timeline plays (S8.4, decision 0050).
//
// off → asking → ready → counting → recording → saving → ready
//
// - The microphone is asked for only when the person turns it on, and let go when the bar closes.
// - Recording runs on the preview's own AudioContext, so the take and the playback are counted on
//   one clock; the take's samples go through shared memory to a worker that writes short files
//   into the project folder (take-worker.ts).
// - The sample of the take that belongs at the playhead is worked out from when playback's first
//   sample was played, the output's delay and the microphone's (audio/capture.ts).
// - Whatever ends the recording (Stop, pause, a moved playhead, a device unplugged, a full disk, a
//   preview that restarts), what was recorded is put on the timeline. If the tab itself dies, the
//   next time the project opens does it (recoverTakes).

import { createId, secondsToFlicks, type ProjectStore, type ViewStore } from "@renderly/core";
import {
  openMicrophone,
  outputDelay,
  playingSession,
  takeOffset,
  type Microphone,
} from "@renderly/audio";
import { superviseWorker, type Supervised } from "@renderly/media";
import {
  discardTake,
  finishTake,
  unfinishedTakes,
  withTakeLock,
  type FinishedTake,
  type ProjectSession,
  type TakeInfo,
} from "@renderly/storage";
import type { EngineLink } from "../viewer/link";
import { t } from "../i18n";
import { landTake } from "./voice-over-landing";
import type { FromTakeWriter, ToTakeWriter } from "./take-worker";

export type VoiceOverState = "off" | "asking" | "ready" | "counting" | "recording" | "saving";

/** Seconds counted down before recording. */
export const COUNT_INS = [0, 3, 5] as const;
/** The longest take: a WAV file's size field and the disk are the limits, so this is generous. */
const MAX_TAKE_SECONDS = 4 * 3600;
/** The furthest the manual adjustment goes, ms. */
export const MAX_TRIM_MS = 500;
/** Recorded past the stop, so the last word's tail is in. */
const TAIL_SECONDS = 0.1;
/** The playhead moving further than this between two looks is a jump, not playback. */
const JUMP_SECONDS = 1;

const KEY = "renderly:voice-over:v1";

export interface VoiceOverSettings {
  /** The microphone's device id; "" is the system's choice. */
  device: string;
  countIn: number;
  /** Added to the measured delay, ms: positive moves takes earlier. */
  trimMs: number;
}

export function readSettings(): VoiceOverSettings {
  const settings: VoiceOverSettings = { device: "", countIn: 3, trimMs: 0 };
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Record<string, unknown> | null;
    if (raw?.["version"] === 1) {
      if (typeof raw["device"] === "string") settings.device = raw["device"];
      if ((COUNT_INS as readonly unknown[]).includes(raw["countIn"]))
        settings.countIn = raw["countIn"] as number;
      const trim = raw["trimMs"];
      if (typeof trim === "number" && Math.abs(trim) <= MAX_TRIM_MS) settings.trimMs = trim;
    }
  } catch {
    // storage blocked or garbled: the defaults
  }
  return settings;
}

/** Why the microphone could not be turned on, in words. */
export function microphoneProblem(error: unknown): string {
  const name = (error as { name?: string } | null)?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError") return t("voiceOver.error.refused");
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return t("voiceOver.error.missing");
  if (name === "NotReadableError" || name === "AbortError") return t("voiceOver.error.busy");
  return t("voiceOver.error.other", {
    reason: error instanceof Error ? error.message : String(error),
  });
}

/** What was measured for the last take: shown to nobody, read by the checks. */
export interface TakeMeasure {
  offset: number;
  outputMs: number;
  inputMs: number;
  trimMs: number;
  /** Samples lost because writing fell behind. */
  lost: number;
}

interface Recording {
  info: TakeInfo;
  microphone: Microphone;
  worker: Worker;
  watch: Supervised;
  finished: Promise<FinishedTake | null>;
  /** The playback session before this recording started. */
  before: number | null;
  session: { session: number; start: number } | null;
  delays: number[];
  playhead: number;
  timer: number;
  /** Lets the tab's hold on the take go. */
  release: () => void;
  stopping: boolean;
}

const median = (values: readonly number[]): number =>
  [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Say = (message: string, kind?: "info" | "danger") => void;

export class VoiceOver {
  state: VoiceOverState = "off";
  settings = readSettings();
  devices: { id: string; label: string }[] = [];
  /** Why there is no microphone, in words, or null. */
  problem: string | null = null;
  /** Seconds left of the count-in. */
  count = 0;
  lastMeasure: TakeMeasure | null = null;

  private stream: MediaStream | null = null;
  private microphone: Microphone | null = null;
  private recording: Recording | null = null;
  private attempt = 0;
  private closed = false;
  private readonly listeners = new Set<() => void>();
  private readonly onDevices = () => void this.listDevices();

  constructor(
    private readonly session: ProjectSession,
    private readonly view: ViewStore,
    private readonly link: () => EngineLink | null,
    private readonly say: Say,
  ) {
    navigator.mediaDevices?.addEventListener?.("devicechange", this.onDevices);
  }

  private get store(): ProjectStore {
    return this.session.store;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(state: VoiceOverState): void {
    this.state = state;
    this.changed();
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  get busy(): boolean {
    return this.state === "counting" || this.state === "recording" || this.state === "saving";
  }

  /** The input's loudest sample since the last call, 0 to 1. */
  takeLevel(): number {
    return this.microphone?.takeLevel() ?? 0;
  }

  setSettings(change: Partial<VoiceOverSettings>): void {
    const device = this.settings.device;
    this.settings = { ...this.settings, ...change };
    try {
      localStorage.setItem(KEY, JSON.stringify({ version: 1, ...this.settings }));
    } catch {
      // a choice not kept is not a failure
    }
    this.changed();
    if (this.settings.device !== device && this.state === "ready") void this.turnOn();
  }

  /** Asks for the microphone (the browser shows its own question the first time). */
  async turnOn(): Promise<void> {
    if (this.busy) return;
    const attempt = ++this.attempt;
    this.letGo();
    this.problem = null;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.problem = t("voiceOver.error.unsupported");
      this.set("off");
      return;
    }
    this.set("asking");
    const ask = (device: string) =>
      navigator.mediaDevices.getUserMedia({
        audio: {
          ...(device ? { deviceId: { exact: device } } : {}),
          // The sound as it is: the browser's call processing pumps and thins a voice.
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    try {
      const stream = await ask(this.settings.device).catch((error: unknown) => {
        // The microphone used last time is gone: the system's choice instead.
        if (this.settings.device && (error as { name?: string }).name === "OverconstrainedError")
          return ask("");
        throw error;
      });
      if (attempt !== this.attempt || this.closed) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      this.stream = stream;
      stream.getAudioTracks()[0]?.addEventListener("ended", () => {
        if (this.stream !== stream) return;
        this.deviceLost();
      });
      await this.connect();
      if (attempt !== this.attempt) return;
      await this.listDevices();
      if (attempt === this.attempt) this.set("ready");
    } catch (error) {
      if (attempt !== this.attempt) return;
      this.letGo();
      this.problem = microphoneProblem(error);
      this.set("off");
    }
  }

  /** The microphone on the preview's context as it is now (a restarted preview has a new one). */
  private async connect(): Promise<Microphone> {
    const context = this.link()?.audio.context;
    if (!context || !this.stream) throw new Error(t("voiceOver.error.preview"));
    const now = this.microphone;
    if (now?.context === context && context.state !== "closed") return now;
    now?.close();
    this.microphone = null;
    await context.resume();
    const microphone = await openMicrophone(context, this.stream);
    this.microphone = microphone;
    return microphone;
  }

  private async listDevices(): Promise<void> {
    if (!this.stream) return;
    const found = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    this.devices = found
      .filter((d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "communications")
      .map((d, i) => ({
        id: d.deviceId === "default" ? "" : d.deviceId,
        label: d.label || t("voiceOver.device.unnamed", { n: i + 1 }),
      }));
    if (!this.devices.some((d) => d.id === ""))
      this.devices.unshift({ id: "", label: t("voiceOver.device.default") });
    this.changed();
  }

  private deviceLost(): void {
    const recording = this.recording !== null;
    this.letGo(recording);
    this.problem = t("voiceOver.error.lost");
    if (recording) void this.stop(t("voiceOver.lost.kept"));
    else if (this.state !== "saving") {
      this.attempt++;
      this.set("off");
    }
  }

  /** Lets the microphone go: the browser's recording sign goes out. */
  private letGo(keepNode = false): void {
    const stream = this.stream;
    this.stream = null;
    for (const track of stream?.getTracks() ?? []) track.stop();
    if (keepNode) return;
    this.microphone?.close();
    this.microphone = null;
  }

  /** Why recording cannot start now, in words, or null. */
  blocked(): string | null {
    if (this.session.role !== "writer") return t("voiceOver.error.readOnly");
    if (!this.link()) return t("voiceOver.error.preview");
    return null;
  }

  /** Counts in, then plays from the playhead and records. */
  async record(): Promise<void> {
    if (this.state !== "ready" || this.blocked()) return;
    const attempt = ++this.attempt;
    const link = this.link() as EngineLink;
    try {
      const microphone = await this.connect();
      await link.pause();
      // Back from a library item to the timeline, and no looping back over what is being said.
      this.view.set({ source: null, loop: false });
      const sequence = this.view.get().sequence ?? this.store.project.sequences[0]?.id;
      if (!sequence || !this.store.project.sequences.some((s) => s.id === sequence))
        throw new Error(t("voiceOver.error.sequence"));
      const at = this.view.get().playhead;
      const held = link.holdOpen(at + secondsToFlicks(MAX_TAKE_SECONDS));
      await this.countDown(microphone.context, attempt);
      await held;
      if (attempt !== this.attempt) return void (await link.holdOpen(0));
      if (this.view.get().playhead !== at) this.view.set({ playhead: at });
      await this.begin(link, microphone, sequence, at);
    } catch (error) {
      if (attempt !== this.attempt) return;
      await link.holdOpen(0).catch(() => undefined);
      this.set(this.stream ? "ready" : "off");
      this.say(error instanceof Error ? error.message : String(error), "danger");
    }
  }

  /** One number a second, with a short click each (they end before the recording starts). */
  private async countDown(context: AudioContext, attempt: number): Promise<void> {
    const seconds = this.settings.countIn;
    if (seconds === 0) return;
    for (let left = seconds; left > 0; left--) {
      if (attempt !== this.attempt) return;
      this.count = left;
      this.set("counting");
      const now = context.currentTime;
      const tone = context.createOscillator();
      const gain = context.createGain();
      tone.frequency.value = left === 1 ? 1320 : 880;
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
      tone.connect(gain).connect(context.destination);
      tone.start(now);
      tone.stop(now + 0.07);
      await wait(1000);
    }
    this.count = 0;
  }

  private async begin(
    link: EngineLink,
    microphone: Microphone,
    sequence: string,
    at: number,
  ): Promise<void> {
    const info: TakeInfo = {
      version: 1,
      id: createId(),
      name: this.nextName(),
      rate: microphone.context.sampleRate,
      sequence,
      at,
      offset: null,
    };
    // Held until the take is on the timeline, so another tab does not take it for a lost one.
    const release = await new Promise<() => void>((got) => {
      void withTakeLock(info.id, () => new Promise<void>((done) => got(done)));
    });
    const worker = new Worker(new URL("./take-worker.ts", import.meta.url), {
      type: "module",
      name: "take",
    });
    let failed: (error: Error) => void = () => undefined;
    const watch = superviseWorker(worker, {
      name: "take",
      onFailure: (reason) => failed(new Error(reason)),
    });
    const finished = new Promise<FinishedTake | null>((resolve, reject) => {
      failed = reject;
      worker.addEventListener("message", (event: MessageEvent<FromTakeWriter>) => {
        const message = event.data;
        if (message.type === "finished") resolve(message.take);
        else if (message.type === "failed") reject(new Error(message.message));
      });
    });
    const { ring, capacity } = microphone.record();
    worker.postMessage({
      type: "start",
      project: this.session.dir,
      info,
      ring,
      capacity,
    } satisfies ToTakeWriter);
    const recording: Recording = {
      info,
      microphone,
      worker,
      watch,
      finished,
      before: playingSession(link.audio.clock)?.session ?? null,
      session: null,
      delays: [],
      playhead: at,
      timer: 0,
      release,
      stopping: false,
    };
    this.recording = recording;
    // Writing failed part-way: end now, with what is on disk.
    finished.catch((error: unknown) => {
      if (this.recording === recording)
        void this.stop(
          t("voiceOver.error.writing", {
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
    });
    this.set("recording");
    link.play();
    recording.timer = window.setInterval(() => this.look(link, recording), 50);
  }

  /** Looks at a running recording: measures delays, notices that playback ended or moved. */
  private look(link: EngineLink, recording: Recording): void {
    if (recording.stopping) return;
    const context = recording.microphone.context;
    if (this.link() !== link || context.state === "closed") return void this.stop();
    const session = playingSession(link.audio.clock);
    if (session && session.session !== recording.before) {
      if (!recording.session) recording.session = session;
      // An edit to the sound started the playback afresh: the take no longer runs beside it.
      else if (recording.session.session !== session.session) return void this.stop();
    }
    if (recording.session && recording.delays.length < 100) {
      const delay = outputDelay(context);
      if (delay !== null) recording.delays.push(delay);
      // Written early, for a take that has to be put back after a crash.
      if (recording.delays.length === 10) this.sendOffset(recording);
    }
    const { playing, playhead } = this.view.get();
    const step = playhead - recording.playhead;
    recording.playhead = playhead;
    if (
      !playing ||
      step < 0 ||
      step > secondsToFlicks(JUMP_SECONDS) ||
      recording.microphone.lost() > 0
    )
      void this.stop();
  }

  private measure(recording: Recording): TakeMeasure {
    const { microphone, session, info } = recording;
    const first = microphone.first();
    const output = median(recording.delays);
    const told = this.inputLatency;
    return {
      offset:
        session && first !== null
          ? Math.max(
              0,
              takeOffset({ start: session.start, first, rate: info.rate, output, input: told }),
            )
          : 0,
      outputMs: output * 1000,
      inputMs: told * 1000,
      trimMs: this.settings.trimMs,
      lost: microphone.lost(),
    };
  }

  /** The microphone's own delay as the browser reports it, s (read while the device is there). */
  private get inputLatency(): number {
    const told = (
      this.stream?.getAudioTracks()[0]?.getSettings() as { latency?: number } | undefined
    )?.latency;
    if (told !== undefined && told >= 0 && told < 1) this.lastInputLatency = told;
    return this.lastInputLatency;
  }
  private lastInputLatency = 0;

  private sendOffset(recording: Recording): void {
    const { offset } = this.measure(recording);
    recording.worker.postMessage({ type: "offset", offset } satisfies ToTakeWriter);
  }

  /**
   * Ends the count-in, or the recording: what was recorded is put on the timeline. `note` is said
   * as well (why it ended, when the person did not end it).
   */
  async stop(note?: string): Promise<void> {
    if (this.state === "counting") {
      this.attempt++;
      this.count = 0;
      this.set(this.stream ? "ready" : "off");
      await this.link()?.holdOpen(0);
      return;
    }
    const recording = this.recording;
    if (!recording || recording.stopping) return;
    recording.stopping = true;
    clearInterval(recording.timer);
    const measure = this.measure(recording);
    this.lastMeasure = measure;
    const link = this.link();
    this.set("saving");
    if (link && this.view.get().playing) await link.pause();
    // What was said at the last moment played is still on its way in.
    const tail = (measure.outputMs + measure.inputMs) / 1000 + TAIL_SECONDS;
    if (recording.microphone.context.state === "running" && !this.problem) await wait(tail * 1000);
    recording.microphone.stop();
    let take: FinishedTake | null;
    let problem = note ?? null;
    try {
      // A context that closed never marks the ring's end: the parts on disk are the take then.
      const closed = recording.microphone.context.state === "closed";
      take = closed ? await this.join(recording) : await recording.finished;
    } catch (error) {
      problem ??= error instanceof Error ? error.message : String(error);
      take = await this.join(recording).catch(() => null);
    }
    recording.watch.dispose();
    recording.worker.terminate();
    this.recording = null;
    if (take) take = { ...take, info: { ...take.info, offset: measure.offset } };
    await this.land(take, recording.info.id, problem);
    recording.release();
    await this.link()
      ?.holdOpen(0)
      .catch(() => undefined);
    if (!this.stream) this.letGo();
    if (!this.closed) this.set(this.stream ? "ready" : "off");
  }

  /** Joins the parts on this thread, when the worker cannot. */
  private async join(recording: Recording): Promise<FinishedTake | null> {
    recording.watch.dispose();
    recording.worker.terminate();
    return finishTake(this.session.dir, recording.info.id);
  }

  private async land(take: FinishedTake | null, id: string, note: string | null): Promise<void> {
    if (!take) {
      if (this.session.role === "writer")
        await discardTake(this.session.dir, id).catch(() => undefined);
      this.say(note ?? t("voiceOver.error.empty"), "danger");
      return;
    }
    const landed = await landTake(this.store, take, this.settings.trimMs);
    if (!landed.ok) {
      this.say(t("voiceOver.error.landing", { reason: landed.message }), "danger");
      return;
    }
    if (landed.clip) this.view.set({ selection: [landed.clip] });
    await forget(this.session, id);
    if (note) this.say(note, "danger");
  }

  /** "Voice-over 1", counting on from the takes the project has. */
  private nextName(): string {
    const taken = new Set(this.store.project.media.map((m) => m.name.replace(/\.wav$/i, "")));
    for (let n = 1; ; n++) {
      const name = t("voiceOver.takeName", { n });
      if (!taken.has(name)) return name;
    }
  }

  /** Turns the microphone off (the bar was closed); a running recording is kept first. */
  async turnOff(): Promise<void> {
    if (this.busy) await this.stop();
    this.attempt++;
    this.letGo();
    this.problem = null;
    if (!this.closed) this.set("off");
  }

  /** The project is being left. */
  dispose(): void {
    this.closed = true;
    navigator.mediaDevices?.removeEventListener?.("devicechange", this.onDevices);
    this.listeners.clear();
    const recording = this.recording;
    if (recording) {
      // The parts stay; the next opening puts the take on the timeline.
      recording.stopping = true;
      clearInterval(recording.timer);
      recording.microphone.stop();
      void recording.finished
        .catch(() => undefined)
        .finally(() => {
          recording.watch.dispose();
          recording.worker.terminate();
          recording.release();
        });
    }
    this.attempt++;
    this.letGo(recording !== null);
  }
}

/**
 * Drops a landed take's parts, but only once the project that uses its file is on disk: if it
 * cannot be saved now, the take is found again when the project next opens.
 */
async function forget(session: ProjectSession, id: string): Promise<void> {
  await session.autosave?.flush().catch(() => undefined);
  if (session.autosave?.state.status !== "saved") return;
  await discardTake(session.dir, id).catch(() => undefined);
}

/**
 * Puts takes that a crash cut short on the timeline where they were being recorded. Run by the
 * writer tab when a project opens (or when this tab becomes the writer); takes another tab is
 * still recording or saving are waited for. Returns how many were put back.
 */
export async function recoverTakes(session: ProjectSession): Promise<number> {
  let count = 0;
  for (const id of await unfinishedTakes(session.dir))
    await withTakeLock(id, async () => {
      if (session.role !== "writer") return;
      // Another tab may have finished it while this one waited.
      if (!(await unfinishedTakes(session.dir)).includes(id)) return;
      const take = await finishTake(session.dir, id);
      if (take && !session.store.project.media.some((m) => m.path === take.path)) {
        const landed = await landTake(session.store, take, readSettings().trimMs);
        if (!landed.ok) return;
        count++;
      }
      if (take) await forget(session, id);
      else await discardTake(session.dir, id);
    });
  return count;
}

// The open project's AI inputs (S11.1, S11.2, decision 0059): the service that finds people in the
// footage for cut-outs and for effects that read the person mask, and what the interface says
// about it: whether the model is here, and whether the masks keep up with the picture.
//
// Masks are worked out from the original files, never a proxy, and kept in the project's analysis
// cache. Previews and exporters ask through the port the engine gives them; one made before its
// project's service waits for it.

import { InputService, PERSON_MODEL, type ModelState } from "@renderly/ai";
import { imageOf, remapOf, remapRange, type Clip, type Jobs, type Project } from "@renderly/core";
import { setInputHost, type PersonStats } from "@renderly/engine";
import type { ProjectSession } from "@renderly/storage";
import { useSyncExternalStore } from "react";
import { analysisCacheFor } from "../editor/analysis";
import type { MediaStatus } from "../editor/media-status";
import { effectLibrary } from "../effects/library";
import { t } from "../i18n";
import { speech } from "./speech";

declare global {
  interface Window {
    /** Dev builds only: the open project's AI inputs, for the browser checks. */
    renderlyInputs?: ProjectInputs;
  }
}

interface Component {
  type?: string;
  enabled?: boolean;
  pack?: string;
  item?: string;
  version?: string;
}

/** True when drawing the clip reads the person mask of its footage (images have none). */
export function readsPersons(project: Pick<Project, "media">, clip: Clip): boolean {
  if (!clip.media || !clip.enabled || imageOf(project, clip)) return false;
  return (clip.components as Component[]).some((c) => {
    if (c.type === "cutout") return c.enabled === true;
    if (c.type !== "effect" || c.enabled === false) return false;
    const item = effectLibrary.get(`${c.pack}/${c.item}@${c.version}`)?.item;
    return item !== undefined && item.inputs.includes("personMask");
  });
}

/** Whether anything `sequence` draws, compounds included, reads a person mask. */
export function sequenceReadsPersons(project: Project, sequence: string): boolean {
  // A nested sequence can be used many times over: each is looked at once.
  const seen = new Set<string>();
  const reads = (id: string): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    const clips = project.sequences.find((s) => s.id === id)?.tracks.flatMap((x) => x.clips) ?? [];
    return clips.some(
      (clip) =>
        readsPersons(project, clip) || (clip.enabled && !!clip.sequence && reads(clip.sequence)),
    );
  };
  return reads(sequence);
}

/** The stretch of a clip's file its pictures come from, in the file's own time. */
export function sourceSpan(clip: Clip, mediaDuration: number): [number, number] {
  const remap = remapOf(clip);
  if (remap) {
    const [low, high] = remapRange(remap, clip.duration, mediaDuration);
    return [Math.max(0, low), Math.max(1, high + 1)];
  }
  const length = Math.max(1, Math.round(clip.duration * Math.abs(clip.speed)));
  const reversed = (clip.components as Component[]).some((c) => c.type === "reverse");
  const from = reversed ? mediaDuration - clip.in - length : clip.in;
  return [Math.max(0, from), Math.max(1, from + length)];
}

/** Workers waiting for, or served by, the open project's service. */
const ports = new Map<MessagePort, (() => void) | null>();
let open: ProjectInputs | null = null;
setInputHost({
  connect(port) {
    ports.set(port, open?.service.connect(port) ?? null);
    return () => {
      const end = ports.get(port);
      ports.delete(port);
      if (end) end();
      else port.close();
    };
  },
});

/** Makes `project`'s service the one the workers ask; null: they wait for the next. */
function adopt(project: ProjectInputs | null): void {
  open = project;
  for (const port of ports.keys()) ports.set(port, project?.service.connect(port) ?? null);
}

const NO_STATS: PersonStats = { exact: 0, waiting: 0, now: 0, unavailable: [] };

export class ProjectInputs {
  readonly service: InputService;
  private readonly cleanup: (() => void)[] = [];
  private model: ModelState = speech.state(PERSON_MODEL);

  constructor(
    private readonly session: ProjectSession,
    private readonly status: MediaStatus,
    private readonly jobs: Jobs,
  ) {
    this.service = new InputService({
      media: (id) => {
        const state = status.get(id);
        const item = session.store.project.media.find((m) => m.id === id);
        if (!item || state?.status !== "online" || state.unsupported) return null;
        return { file: state.file, fingerprint: item.fingerprint };
      },
      cache: () => analysisCacheFor(session),
      installed: (model) => speech.state(model) === "installed",
    });
    adopt(this);
    // A model or a file that arrived: ask again for what could not be had.
    this.cleanup.push(
      speech.subscribe(() => {
        const now = speech.state(PERSON_MODEL);
        if (now === this.model) return;
        this.model = now;
        this.service.changed();
      }),
      status.subscribe(() => this.service.changed()),
    );
    speech.refresh().catch(() => undefined);
  }

  /** Works the masks of a clip's footage out ahead, as a job; false when its file is offline. */
  prepare(clip: Clip): boolean {
    const item = this.session.store.project.media.find((m) => m.id === clip.media);
    if (!item || this.status.get(item.id)?.status !== "online") return false;
    const [from, to] = sourceSpan(clip, item.duration);
    this.jobs.start(
      "person-masks",
      t("ai.person.job", { name: item.name }),
      this.service.prepare("personMask", item.id, from, to),
    );
    return true;
  }

  dispose(): void {
    for (const stop of this.cleanup) stop();
    if (open === this) adopt(null);
    this.service.dispose();
    notePersons(NO_STATS);
  }
}

export const projectInputs = (): ProjectInputs | null => open;

// --- what the viewer says ---

/** What the picture on screen is missing: the model, a file, or masks still being worked out. */
export type PersonNotice =
  { kind: "model" } | { kind: "late" } | { kind: "unavailable"; reason: string };

/** The notice for a stats report: what cannot be had first, then masks that trail the picture. */
export function personNotice(stats: PersonStats, model: ModelState): PersonNotice | null {
  if (stats.unavailable.length > 0)
    return model === "installed"
      ? { kind: "unavailable", reason: stats.unavailable[0] as string }
      : { kind: "model" };
  // One late frame now and then is not worth a word.
  const late = stats.now > 0 || stats.waiting > 0.1 * (stats.waiting + stats.exact);
  return late ? { kind: "late" } : null;
}

let notice: PersonNotice | null = null;
const listeners = new Set<() => void>();

/** A stats report of the preview (once a second). */
export function notePersons(stats: PersonStats): void {
  const next = personNotice(stats, speech.state(PERSON_MODEL));
  if (JSON.stringify(next) === JSON.stringify(notice)) return;
  notice = next;
  for (const listener of listeners) listener();
}

export function usePersonNotice(): PersonNotice | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => notice,
  );
}

export function usePersonModel(): ModelState {
  return useSyncExternalStore(
    (listener) => speech.subscribe(listener),
    () => speech.state(PERSON_MODEL),
  );
}

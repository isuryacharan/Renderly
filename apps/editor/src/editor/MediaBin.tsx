// The media bin (library panel): import by picker, folder or drop; a grid or a list of the
// project's media with thumbnail, length, picture size, codec and whether the timeline uses it;
// offline files with reconnect and relink; files this browser cannot decode, with the reason.

import { shownSize, type MediaItem, type Project } from "@renderly/core";
import { playableRate } from "@renderly/engine";
import { createProber, type Prober } from "@renderly/media";
import {
  codecName,
  importMedia,
  mediaInFolder,
  readThumbnail,
  reconnectMedia,
  relinkFromFolder,
  relinkMedia,
  resolveMedia,
  type ImportProgress,
  type ImportSource,
  type OfflineReason,
  type ProjectSession,
} from "@renderly/storage";
import { Button, Dialog, Icon, MenuButton, useToast } from "@renderly/ui/react";
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  ActionButton,
  actionItem,
  ActionSegment,
  ActionTextButton,
  useActions,
} from "../actions/react";
import { formatBytes, formatDuration } from "../format";
import { t } from "../i18n";
import { startMediaDrag } from "../timeline/drag";
import { onProjectProxies, proxyEligible, type ProjectProxies } from "../proxies/proxies";
import {
  useMediaStates,
  useSoundProblems,
  type MediaState,
  type MediaStatus,
} from "./media-status";

const OFFLINE_WORDS: Record<OfflineReason, string> = {
  missing: t("bin.offline.missing"),
  permission: t("bin.offline.permission"),
  changed: t("bin.offline.changed"),
  unlinked: t("bin.offline.unlinked"),
};

interface PickerWindow {
  showOpenFilePicker?(options: object): Promise<FileSystemFileHandle[]>;
  showDirectoryPicker?(options: object): Promise<FileSystemDirectoryHandle>;
}
const picker = globalThis as PickerWindow;
/**
 * Whether files can be linked where they are (a picker or a drop gives handles). Without, every
 * import is copied into the project (decision record 0026), and the bin says so.
 */
const canLinkFiles = () =>
  picker.showOpenFilePicker !== undefined ||
  (typeof DataTransferItem !== "undefined" &&
    "getAsFileSystemHandle" in DataTransferItem.prototype);
const PICKER_TYPES = [
  {
    description: t("bin.picker.types"),
    accept: {
      "video/*": [".mp4", ".m4v", ".mov", ".webm", ".mkv"],
      "audio/*": [".mp3", ".m4a", ".aac", ".wav", ".flac", ".ogg", ".opus"],
      "image/*": [".png", ".jpg", ".jpeg", ".webp", ".avif", ".gif", ".svg"],
    },
  },
];

function remembered<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const value = localStorage.getItem(key);
    return allowed.includes(value as T) ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}
function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // private mode
  }
}

const isAbort = (error: unknown) => error instanceof DOMException && error.name === "AbortError";

export function MediaBin({
  session,
  project,
  readOnly,
  status,
}: {
  session: ProjectSession;
  project: Project;
  readOnly: boolean;
  status: MediaStatus;
}) {
  const toast = useToast();
  const prober = useRef<Prober | null>(null);
  const latestToast = useRef(toast);
  latestToast.current = toast;
  const getProber = () => {
    if (prober.current) return prober.current;
    const created = createProber();
    // A reader that died was started again and its files read again (decision 0022).
    created.onRestart((reason) => latestToast.current(t("app.recover.reader", { reason })));
    if (import.meta.env.DEV) Object.assign(window, { renderlyProber: created });
    return (prober.current = created);
  };
  useEffect(() => () => prober.current?.close(), []);

  const [view, setView] = useState(() =>
    remembered("renderly:bin-view", "grid", ["grid", "list"] as const),
  );
  const [linking] = useState(canLinkFiles);
  const [copy, setCopy] = useState(
    () => remembered("renderly:bin-copy", "link", ["link", "copy"] as const) === "copy",
  );
  const states = useMediaStates(status);
  const sounds = useSoundProblems(status);
  const [thumbs, setThumbs] = useState<Map<string, string>>(new Map());
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const [dropping, setDropping] = useState(false);
  const [removing, setRemoving] = useState<{ item: MediaItem; clips: number } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const checked = useRef(new Set<string>());
  const projectId = project.id;

  const usage = useMemo(() => {
    const count = new Map<string, number>();
    for (const sequence of project.sequences)
      for (const track of sequence.tracks)
        for (const clip of track.clips)
          if (clip.media !== undefined) count.set(clip.media, (count.get(clip.media) ?? 0) + 1);
    return count;
  }, [project.sequences]);

  /** Works out (again) whether each item's file can be read, and whether it can be decoded. */
  const check = useCallback(
    async (items: readonly MediaItem[]) => {
      for (const item of items) {
        const resolved = await resolveMedia(session.dir, projectId, item).catch(
          (): { status: "offline"; reason: OfflineReason } => ({
            status: "offline",
            reason: "missing",
          }),
        );
        let state: MediaState;
        if (resolved.status === "offline") state = resolved;
        else {
          const probed = await getProber().probe(resolved.file, { thumbnail: false });
          const unsupported = !probed.ok
            ? probed.detail
            : probed.video && !probed.video.decodable
              ? t("bin.cannotDecodeVideo", { codec: codecName(probed.video.codec) })
              : !probed.video && probed.audio && !probed.audio.decodable
                ? t("bin.cannotDecodeAudio", { codec: codecName(probed.audio.codec) })
                : undefined;
          state = unsupported
            ? { status: "online", file: resolved.file, unsupported }
            : { status: "online", file: resolved.file };
          // A picture whose sound cannot play still plays, silently: the clip says so.
          const sound = probed.ok ? probed.audio : undefined;
          status.setSoundProblem(
            item.id,
            !sound || unsupported
              ? undefined
              : !sound.decodable
                ? t("bin.sound.codec", { codec: codecName(sound.codec) })
                : !playableRate(sound.sampleRate)
                  ? t("bin.sound.rate", { rate: String(sound.sampleRate) })
                  : undefined,
          );
        }
        status.set(item.id, state);
        if (!thumbs.has(item.id)) {
          const file = await readThumbnail(session.dir, item.id);
          if (file) setThumbs((all) => new Map(all).set(item.id, URL.createObjectURL(file)));
        }
      }
    },
    [session.dir, projectId, thumbs, status],
  );

  // Check items as they appear (on open, and after each import).
  useEffect(() => {
    const fresh = project.media.filter((m) => !checked.current.has(m.id));
    for (const item of fresh) checked.current.add(item.id);
    if (fresh.length > 0) void check(fresh);
  }, [project.media, check]);

  useEffect(() => () => thumbs.forEach((url) => URL.revokeObjectURL(url)), [thumbs]);

  const run = async (sources: ImportSource[]) => {
    if (sources.length === 0) return;
    try {
      const result = await importMedia(session, sources, (file) => getProber().probe(file), {
        copy,
        onProgress: setProgress,
      });
      if (result.imported.length > 0)
        toast(t("bin.toast.imported", { count: result.imported.length }), {
          action: { label: t("bin.toast.undo"), onSelect: () => session.store.undo() },
        });
      for (const failure of result.failed)
        toast(t("bin.toast.importFailed", { name: failure.name, reason: failure.reason }), {
          kind: "danger",
        });
    } catch (error) {
      if (!isAbort(error))
        toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
    } finally {
      setProgress(null);
    }
  };

  const importFiles = async () => {
    if (!picker.showOpenFilePicker) return fileInput.current?.click();
    try {
      const handles = await picker.showOpenFilePicker({
        multiple: true,
        types: PICKER_TYPES,
        id: "renderly-media",
      });
      await run(handles.map((handle) => ({ handle })));
    } catch (error) {
      if (!isAbort(error))
        toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
    }
  };

  const importFolder = async () => {
    try {
      const folder = await picker.showDirectoryPicker?.({ mode: "read", id: "renderly-media" });
      if (folder) await run((await mediaInFolder(folder)).map((handle) => ({ handle })));
    } catch (error) {
      if (!isAbort(error))
        toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
    }
  };

  const onDrop = async (event: DragEvent) => {
    event.preventDefault();
    setDropping(false);
    if (readOnly) return;
    const sources: ImportSource[] = [];
    const entries = [...event.dataTransfer.items].filter((item) => item.kind === "file");
    const handles = await Promise.all(
      entries.map(
        (item) =>
          (
            item as DataTransferItem & {
              getAsFileSystemHandle?(): Promise<FileSystemHandle | null>;
            }
          ).getAsFileSystemHandle?.() ?? null,
      ),
    );
    for (let i = 0; i < entries.length; i++) {
      const handle = handles[i];
      if (handle?.kind === "directory")
        sources.push(
          ...(await mediaInFolder(handle as FileSystemDirectoryHandle)).map((h) => ({ handle: h })),
        );
      else if (handle?.kind === "file") sources.push({ handle: handle as FileSystemFileHandle });
      else {
        const file = entries[i]?.getAsFile();
        if (file) sources.push({ file });
      }
    }
    await run(sources);
  };

  // A picture (or any file) pasted while nothing is being typed and no clips are copied: the paste
  // action leaves the key to the browser then.
  const pasted = useRef(run);
  pasted.current = run;
  useEffect(() => {
    if (readOnly) return;
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.("input, textarea, [contenteditable], dialog")) return;
      const files = [...(event.clipboardData?.files ?? [])];
      if (files.length === 0) return;
      event.preventDefault();
      void pasted.current(files.map((file) => ({ file })));
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [readOnly]);

  const actions = useActions();
  // Proxies (decision 0048): the bin shows which items have one or are having one made.
  const [proxies, setProxies] = useState<ProjectProxies | null>(null);
  const [, setProxyRevision] = useState(0);
  useEffect(() => onProjectProxies(setProxies), []);
  useEffect(() => {
    if (!proxies) return;
    const stop = proxies.subscribe(() => setProxyRevision((n) => n + 1));
    return () => void stop();
  }, [proxies]);
  /** The bin's operations as of the last render, for actions that run between renders. */
  const latest = useRef<{
    importFiles(): void;
    importFolder(): void;
    relinkOne(item: MediaItem): void;
    reconnect(): void;
    removeAsk(item: MediaItem): void;
  } | null>(null);
  useEffect(() => {
    const find = (id: string) => project.media.find((m) => m.id === id);
    actions.attach({
      bin: {
        importFiles: () => latest.current?.importFiles(),
        importFolder: () => latest.current?.importFolder(),
        canImportFolder: picker.showDirectoryPicker !== undefined,
        focused: () =>
          (document.activeElement?.closest("[data-media-id]") as HTMLElement | null)?.dataset[
            "mediaId"
          ] ?? null,
        relink: (id) => {
          const item = find(id);
          if (item) latest.current?.relinkOne(item);
        },
        reconnect: () => latest.current?.reconnect(),
        remove: (id) => {
          const item = find(id);
          if (item) latest.current?.removeAsk(item);
        },
        view,
        setView: (next) => {
          setView(next);
          remember("renderly:bin-view", next);
        },
      },
    });
  }, [actions, project.media, view]);
  useEffect(() => () => actions.attach({ bin: null }), [actions]);

  const offline = project.media.filter((m) => states.get(m.id)?.status === "offline");
  const needPermission = offline.filter((m) => {
    const s = states.get(m.id);
    return s?.status === "offline" && s.reason === "permission";
  });

  const recheck = async (items: readonly MediaItem[]) => {
    for (const item of items) status.set(item.id, { status: "checking" });
    await check(items);
  };

  const reconnect = async () => {
    await reconnectMedia(projectId, needPermission);
    await recheck(needPermission);
  };

  const findInFolder = async () => {
    try {
      const folder = await picker.showDirectoryPicker?.({ mode: "read", id: "renderly-relink" });
      if (!folder) return;
      const relinked = await relinkFromFolder(projectId, offline, folder);
      toast(
        relinked.length > 0
          ? t("bin.toast.relinked", { done: relinked.length, total: offline.length })
          : t("bin.toast.noneInFolder"),
      );
      await recheck(offline);
    } catch (error) {
      if (!isAbort(error))
        toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
    }
  };

  const relinkOne = async (item: MediaItem) => {
    try {
      const [handle] =
        (await picker.showOpenFilePicker?.({ types: PICKER_TYPES, id: "renderly-relink" })) ?? [];
      if (!handle) return;
      const result = await relinkMedia(projectId, item, handle);
      if (!result.ok)
        toast(t("bin.toast.notSameFile", { picked: handle.name, name: item.name }), {
          kind: "danger",
        });
      await recheck([item]);
    } catch (error) {
      if (!isAbort(error))
        toast(error instanceof Error ? error.message : String(error), { kind: "danger" });
    }
  };

  latest.current = {
    importFiles: () => void importFiles(),
    importFolder: () => void importFolder(),
    relinkOne: (item) => void relinkOne(item),
    reconnect: () => void reconnect(),
    removeAsk: (item) => {
      const used = usage.get(item.id) ?? 0;
      if (used > 0) setRemoving({ item, clips: used });
      else remove(item, false);
    },
  };

  const remove = (item: MediaItem, withClips: boolean) => {
    const result = session.store.dispatch({
      type: "media.remove",
      payload: { ids: [item.id], withClips },
    });
    if (result.ok)
      toast(t("bin.toast.removed", { name: item.name }), {
        action: { label: t("bin.toast.undo"), onSelect: () => session.store.undo() },
      });
    else toast(result.error.message, { kind: "danger" });
  };

  return (
    <div
      className={`r-bin${dropping ? " r-bin__drop" : ""}`}
      onDragOver={(event) => {
        if (readOnly || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={(event) => void onDrop(event)}
    >
      <div className="r-bin__toolbar">
        <ActionTextButton id="media.import" />
        {picker.showDirectoryPicker && <ActionButton id="media.importFolder" />}
        <label className="r-choice">
          <input
            type="checkbox"
            className="r-checkbox"
            checked={copy || !linking}
            disabled={!linking}
            onChange={(event) => {
              setCopy(event.target.checked);
              remember("renderly:bin-copy", event.target.checked ? "copy" : "link");
            }}
          />
          {t("bin.copyIntoProject")}
        </label>
        <span className="r-toolbar__spacer" />
        <ActionSegment ids={["media.showGrid", "media.showList"]} label={t("bin.showAs")} />
        <input
          ref={fileInput}
          type="file"
          multiple
          accept="video/*,audio/*,image/*"
          hidden
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            void run(files.map((file) => ({ file })));
          }}
        />
      </div>

      {!linking && !readOnly && (
        <p className="r-bin__notice bin__copy-only" role="note" data-copy-only="">
          <Icon name="info" />
          <span>{t("browser.copyOnly")}</span>
        </p>
      )}

      {progress && (
        <p className="r-bin__notice" role="status">
          {progress.copying
            ? t("bin.progress.copying", {
                name: progress.copying.name,
                percent: Math.round(progress.copying.share * 100),
              })
            : t("bin.progress.importing", { done: progress.done, total: progress.total })}
        </p>
      )}

      {offline.length > 0 && (
        <div className="r-bin__notice" role="status">
          <span className="r-badge r-badge--warning">
            <Icon name="warning" />
            {t("bin.badge.offline")}
          </span>
          <span>{t("bin.offlineCount", { count: offline.length })}</span>
          {needPermission.length > 0 && (
            <Button size="sm" onClick={() => void reconnect()}>
              <Icon name="reconnect" />
              {t("bin.reconnect")}
            </Button>
          )}
          {offline.length > needPermission.length && picker.showDirectoryPicker && !readOnly && (
            <Button size="sm" onClick={() => void findInFolder()}>
              <Icon name="relink" />
              {t("bin.findInFolder")}
            </Button>
          )}
          {offline.length > needPermission.length && !picker.showDirectoryPicker && (
            <span>{t("bin.relinkElsewhere")}</span>
          )}
        </div>
      )}

      {project.media.length === 0 ? (
        <p className="r-panel__empty">{readOnly ? t("bin.empty.readOnly") : t("bin.empty")}</p>
      ) : (
        <ul className={`r-bin__items r-bin__items--${view}`} aria-label={t("bin.list")}>
          {project.media.map((item) => {
            const state = states.get(item.id) ?? { status: "checking" as const };
            const used = usage.get(item.id) ?? 0;
            const codec = item.video
              ? codecName(item.video.codec)
              : item.audio
                ? codecName(item.audio.codec)
                : item.image
                  ? codecName(item.image.format)
                  : "";
            // A still has no length; an animated image has that of one loop.
            const length = item.image ? item.image.animation?.loop : item.duration;
            const shape = shownSize(item);
            const thumb = thumbs.get(item.id);
            const proxyState = proxies?.state(item.id);
            const proxyable = proxies !== null && proxyEligible(item);
            return (
              <li
                key={item.id}
                className="r-bin__item"
                data-media-id={item.id}
                tabIndex={0}
                aria-label={readOnly ? item.name : t("bin.item.label", { name: item.name })}
                draggable={!readOnly}
                onDragStart={(event) => startMediaDrag(event.nativeEvent, item.id)}
                onDoubleClick={() => actions.run("media.preview", { media: item.id })}
              >
                <div className="r-bin__thumb">
                  {thumb && state.status !== "offline" ? (
                    <img src={thumb} alt="" />
                  ) : (
                    <Icon name={item.video ? "video" : item.image ? "image" : "audio"} />
                  )}
                  {view === "grid" && length !== undefined && (
                    <span className="r-bin__duration">{formatDuration(length)}</span>
                  )}
                </div>
                <div className="r-bin__text">
                  <span className="r-bin__name" title={item.name}>
                    {item.name}
                  </span>
                  <span className="r-bin__facts">
                    {view === "list" && length !== undefined && (
                      <span className="r-bin__detail">{formatDuration(length)}</span>
                    )}
                    {shape && (
                      <span className="r-bin__detail">{`${shape.width}×${shape.height}`}</span>
                    )}
                    {codec && <span className="r-badge">{codec}</span>}
                    {used > 0 && (
                      <span className="r-badge" title={t("bin.item.usedBy", { count: used })}>
                        <Icon name="check" />
                        {t("bin.badge.inTimeline")}
                      </span>
                    )}
                    {proxyState?.file && (
                      <span
                        className="r-badge"
                        title={t("bin.proxy.badgeTip", { size: formatBytes(proxyState.file.size) })}
                      >
                        <Icon name="proxy" />
                        {t("bin.proxy.badge")}
                      </span>
                    )}
                    {proxyState?.job != null && (
                      <span className="r-badge">
                        <Icon name="proxy" />
                        {t("bin.proxy.making")}
                      </span>
                    )}
                    {state.status === "offline" && (
                      <span
                        className="r-badge r-badge--warning"
                        title={OFFLINE_WORDS[state.reason]}
                      >
                        <Icon name="warning" />
                        {t("bin.badge.offline")}
                      </span>
                    )}
                    {state.status === "online" && state.unsupported && (
                      <span className="r-badge r-badge--danger" title={state.unsupported}>
                        <Icon name="error" />
                        {t("bin.badge.cannotPlay")}
                      </span>
                    )}
                    {state.status === "online" && sounds.has(item.id) && (
                      <span className="r-badge r-badge--warning" title={sounds.get(item.id)}>
                        <Icon name="warning" />
                        {t("bin.sound.badge")}
                      </span>
                    )}
                  </span>
                </div>
                {!readOnly && (
                  <div className="r-bin__menu">
                    <MenuButton
                      label={<Icon name="more" />}
                      aria-label={t("bin.item.moreFor", { name: item.name })}
                      tooltip={t("bin.item.more")}
                      className="r-button r-button--icon r-button--sm"
                      items={[
                        actionItem(actions, "media.append", { media: item.id }),
                        actionItem(actions, "media.preview", { media: item.id }),
                        ...(item.audio
                          ? [
                              actionItem(actions, "ai.transcribe", { media: item.id }),
                              actionItem(actions, "ai.generateCaptions", { media: item.id }),
                            ]
                          : []),
                        ...(state.status === "offline" && state.reason === "permission"
                          ? [actionItem(actions, "media.reconnect")]
                          : state.status === "offline" && picker.showOpenFilePicker
                            ? [actionItem(actions, "media.relink", { media: item.id })]
                            : []),
                        ...(proxyable && (proxyState?.file || proxyState?.job != null)
                          ? [actionItem(actions, "proxies.remove", { media: item.id })]
                          : proxyable && state.status === "online"
                            ? [actionItem(actions, "proxies.make", { media: item.id })]
                            : []),
                        actionItem(actions, "media.remove", { media: item.id }, true),
                      ]}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <Dialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={t("bin.remove.title")}
        actions={
          <>
            <Button onClick={() => setRemoving(null)}>{t("bin.remove.cancel")}</Button>
            <Button
              variant="primary"
              onClick={() => {
                if (removing) remove(removing.item, true);
                setRemoving(null);
              }}
            >
              {t("bin.remove.confirm")}
            </Button>
          </>
        }
      >
        <p className="r-dialog__text">
          {t("bin.remove.text", { name: removing?.item.name ?? "", count: removing?.clips ?? 0 })}
        </p>
      </Dialog>
    </div>
  );
}

// Home: the projects in one place (browser storage or a disk folder), and what can be done to
// them: find by name, create, open, rename, duplicate, delete to the recycle bin, restore, and
// restore from a backup.

import { newProject } from "@renderly/core";
import {
  clearBrokenImports,
  createProject,
  duplicateProject,
  listBackups,
  listProjects,
  listRecycled,
  purgeProject,
  readCover,
  readQuota,
  recycleProject,
  renameProject,
  restoreFromBackup,
  restoreProject,
  subdir,
  type Backup,
  type ProjectEntry,
} from "@renderly/storage";
import {
  Button,
  Dialog,
  Icon,
  IconButton,
  MenuButton,
  Select,
  Tooltip,
  useToast,
} from "@renderly/ui/react";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { COVER_EVENT } from "../export/cover-event";
import { formatBytes, formatDate, formatDuration } from "../format";
import { diagnostics } from "../diagnostics";
import { DiagnosticsBanner, DiagnosticsDialog } from "../diagnostics/Diagnostics";
import { ReportProblemDialog } from "../diagnostics/ReportProblem";
import { UpdateBanner } from "../update/UpdateBanner";
import { updates } from "../update/updates";
import { BrowserFeaturesBanner, BrowserFeaturesDialog } from "../capabilities/BrowserFeatures";
import { webgl2Available } from "../gpu/webgl";
import { t } from "../i18n";
import {
  chooseFolder,
  lastProject,
  openRoot,
  reconnectFolder,
  savedPlace,
  savePlace,
  type Place,
  type RootState,
} from "../places";
import { navigate } from "../route";
import { applyScale, SCALES, scaleLabel, scaleSupported, useUiScale, type UiScale } from "../scale";
import { OpenArchiveDialog, SaveArchiveDialog } from "./ArchiveDialogs";
import { matchProjects } from "./search";
import { applyTheme, savedTheme, type Theme } from "../theme";

type Ask =
  | { kind: "create" }
  | { kind: "rename"; entry: ProjectEntry }
  | { kind: "bin" }
  /** Saving a project as one file, and opening such a file (S15.2). */
  | { kind: "archive"; entry: ProjectEntry }
  | { kind: "open-archive"; file: File }
  | { kind: "purge"; entry: ProjectEntry }
  /** Its backups, newest first, once read (null while reading). */
  | { kind: "backups"; entry: ProjectEntry; backups: Backup[] | null }
  | null;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function Home() {
  const toast = useToast();
  // Without WebGL 2 projects can be managed here but not edited (decision record 0021).
  const [gpu] = useState(webgl2Available);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [featuresOpen, setFeaturesOpen] = useState(false);
  const [problemOpen, setProblemOpen] = useState(false);
  // No project is open on the home screen: a waiting version may take over here (updates.ts).
  useEffect(() => {
    updates.setHome(true);
    return () => updates.setHome(false);
  }, []);
  const [place, setPlace] = useState<Place>(savedPlace);
  const [root, setRoot] = useState<RootState | null>(null);
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  const [recycled, setRecycled] = useState<ProjectEntry[]>([]);
  const [usage, setUsage] = useState<string>("");
  const [ask, setAsk] = useState<Ask>(null);
  const [query, setQuery] = useState("");
  const archiveInput = useRef<HTMLInputElement>(null);
  const last = lastProject();
  const shown = matchProjects(projects, query, (entry) => entry.meta.name);

  const refresh = useCallback(async () => {
    const state = await openRoot(place);
    setRoot(state);
    if (state.status !== "ready") {
      setProjects([]);
      setRecycled([]);
      return;
    }
    // What a closed tab left of a project file it was opening. Only here: a disk folder may be
    // shared with another computer that is opening one right now.
    if (place === "browser") await clearBrokenImports(state.root).catch(() => undefined);
    setProjects(await listProjects(state.root));
    setRecycled(await listRecycled(state.root));
    if (place === "browser") {
      const quota = await readQuota();
      setUsage(
        t("home.quota", { used: formatBytes(quota.usage), total: formatBytes(quota.quota) }),
      );
    } else setUsage("");
  }, [place]);

  useEffect(() => {
    void refresh().catch((error: unknown) => toast(message(error), { kind: "danger" }));
    const onFocus = () => void refresh().catch(() => undefined);
    addEventListener("focus", onFocus);
    // A project just left draws its cover after the home screen shows (export/cover.ts).
    addEventListener(COVER_EVENT, onFocus);
    return () => {
      removeEventListener("focus", onFocus);
      removeEventListener(COVER_EVENT, onFocus);
    };
  }, [refresh, toast]);

  /** Runs an action on the ready root, then refreshes; failures become an error toast. */
  const act = async (action: (root: FileSystemDirectoryHandle) => Promise<unknown>) => {
    if (root?.status !== "ready") return;
    try {
      await action(root.root);
    } catch (error) {
      toast(message(error), { kind: "danger" });
    }
    await refresh().catch(() => undefined);
  };

  const open = (folder: string) => navigate({ name: "editor", place, folder });

  /** Opens the backups dialog for `entry` and reads its backups. */
  const showBackups = (entry: ProjectEntry) => {
    if (root?.status !== "ready") return;
    setAsk({ kind: "backups", entry, backups: null });
    void (async () => {
      const backups = await listBackups(await subdir(root.root, entry.folder, false));
      setAsk((now) =>
        now?.kind === "backups" && now.entry.folder === entry.folder ? { ...now, backups } : now,
      );
    })().catch((error: unknown) => {
      setAsk(null);
      toast(message(error), { kind: "danger" });
    });
  };

  /** Restores `backup` of `entry`; the version it replaces is kept as a backup first. */
  const restoreBackup = (entry: ProjectEntry, backup: Backup) =>
    void act(async (r) => {
      const done = await restoreFromBackup(r, entry.folder, backup.name);
      if (done.result === "open-elsewhere") {
        toast(t("home.toast.backupOpenElsewhere"), { kind: "danger" });
        return;
      }
      setAsk(null);
      toast(
        t("home.toast.backupRestored", { name: entry.meta.name, time: formatDate(backup.time) }),
      );
    });

  const changePlace = (next: Place) => {
    savePlace(next);
    setPlace(next);
  };

  return (
    <div className="r-app">
      <header className="r-toolbar">
        <h1 className="r-toolbar__title text-body-strong home__brand">Renderly</h1>
        <span className="r-toolbar__spacer" />
        <Button size="sm" onClick={() => navigate({ name: "store", pack: null })}>
          <Icon name="store" />
          {t("home.store")}
        </Button>
        {diagnostics.available && (
          <IconButton
            icon="info"
            size="sm"
            label={t("app.diagnostics.title")}
            onClick={() => setDiagnosticsOpen(true)}
          />
        )}
        <IconButton
          icon="report-problem"
          size="sm"
          label={t("app.problem.title")}
          onClick={() => setProblemOpen(true)}
        />
        <ScaleSelect />
        <ThemeSwitch />
      </header>
      <DiagnosticsBanner onWhat={() => setDiagnosticsOpen(true)} />
      <DiagnosticsDialog open={diagnosticsOpen} onClose={() => setDiagnosticsOpen(false)} />
      <ReportProblemDialog open={problemOpen} onClose={() => setProblemOpen(false)} />
      <UpdateBanner project={false}>
        <Button
          size="sm"
          variant="primary"
          onClick={() =>
            void updates.restart().then((result) => {
              if (result === "blocked") toast(t("app.update.blocked"));
            })
          }
        >
          <Icon name="update" />
          {t("app.update.restart")}
        </Button>
      </UpdateBanner>
      <BrowserFeaturesBanner onWhat={() => setFeaturesOpen(true)} />
      <BrowserFeaturesDialog open={featuresOpen} onClose={() => setFeaturesOpen(false)} />
      {!gpu && (
        <div className="r-banner r-banner--warning" role="alert" data-gpu="unavailable">
          <span className="r-banner__kind">
            <Icon name="warning" />
            {t("app.gpu.kind")}
          </span>
          <span>{t("app.gpu.homeBanner")}</span>
        </div>
      )}

      <main className="home">
        <div className="home__main">
          <div className="home__bar">
            <h2 className="text-heading home__heading">{t("home.projects")}</h2>
            <div className="r-segmented" role="group" aria-label={t("home.place.label")}>
              <button
                type="button"
                aria-pressed={place === "browser"}
                onClick={() => changePlace("browser")}
              >
                <Icon name="storage" />
                {t("home.place.browser")}
              </button>
              <button
                type="button"
                aria-pressed={place === "disk"}
                onClick={() => changePlace("disk")}
              >
                <Icon name="folder" />
                {t("home.place.disk")}
              </button>
            </div>
            {place === "disk" && root?.status === "ready" && (
              <span className="home__folder">{root.label}</span>
            )}
            {place === "disk" && root?.status !== "unsupported" && (
              <Button
                size="sm"
                onClick={() =>
                  void chooseFolder().then(refresh, (e: unknown) =>
                    toast(message(e), { kind: "danger" }),
                  )
                }
              >
                <Icon name="folder" />
                {root?.status === "ready" ? t("home.folder.change") : t("home.folder.choose")}
              </Button>
            )}
            <span className="r-toolbar__spacer" />
            {last && (
              <Button
                onClick={() => navigate({ name: "editor", place: last.place, folder: last.folder })}
              >
                <Icon name="folder-open" />
                {t("home.continue", { name: last.name })}
              </Button>
            )}
            <Button
              disabled={root?.status !== "ready"}
              onClick={() => archiveInput.current?.click()}
            >
              <Icon name="import" />
              {t("home.archive.openButton")}
            </Button>
            <input
              ref={archiveInput}
              type="file"
              accept=".zip"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) setAsk({ kind: "open-archive", file });
              }}
            />
            <Button
              variant="primary"
              disabled={root?.status !== "ready"}
              onClick={() => setAsk({ kind: "create" })}
            >
              <Icon name="add" />
              {t("home.newProject")}
            </Button>
          </div>

          {root?.status === "no-folder" && <p className="home__note">{t("home.note.noFolder")}</p>}
          {root?.status === "unsupported" && (
            <p className="home__note">{t("home.note.unsupported")}</p>
          )}
          {root?.status === "needs-permission" && (
            <div className="home__note">
              <span>{t("home.note.permission", { folder: root.label })}</span>{" "}
              <Button size="sm" onClick={() => void reconnectFolder().then(refresh)}>
                <Icon name="reconnect" />
                {t("home.reconnect")}
              </Button>
            </div>
          )}

          {root?.status === "ready" && projects.length === 0 && (
            <p className="home__note">{t("home.empty")}</p>
          )}

          {projects.length > 0 && (
            <div className="home__search-row">
              <label className="r-field home__search">
                <Icon name="search" />
                <input
                  type="search"
                  aria-label={t("home.search")}
                  placeholder={t("home.search.placeholder")}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <span className="r-visually-hidden" role="status">
                {query.trim() ? t("home.search.count", { count: shown.length }) : ""}
              </span>
            </div>
          )}
          {projects.length > 0 && shown.length === 0 && (
            <p className="home__note">{t("home.search.none", { query: query.trim() })}</p>
          )}

          <ul className="r-card-grid" aria-label={t("home.projects")}>
            {shown.map((entry) => (
              <li key={entry.folder} className="r-card">
                <div className="r-card__cover">
                  {root?.status === "ready" && <Cover root={root.root} entry={entry} />}
                </div>
                <button type="button" className="r-card__open" onClick={() => open(entry.folder)}>
                  <span className="r-card__name">{entry.meta.name}</span>
                  <span className="r-card__meta">
                    <span className="r-tabular">{formatDuration(entry.meta.duration)}</span>
                    {" · "}
                    {t("home.card.edited", { date: formatDate(entry.meta.modified) })}
                  </span>
                </button>
                <div className="r-card__menu">
                  <MenuButton
                    label={<Icon name="more" />}
                    aria-label={t("home.card.moreFor", { name: entry.meta.name })}
                    className="r-button r-button--icon r-button--sm"
                    tooltip={t("home.card.more")}
                    items={[
                      { label: t("home.card.open"), onSelect: () => open(entry.folder) },
                      {
                        label: t("home.card.rename"),
                        onSelect: () => setAsk({ kind: "rename", entry }),
                      },
                      {
                        label: t("home.card.duplicate"),
                        onSelect: () =>
                          void act(async (r) => {
                            await duplicateProject(
                              r,
                              entry.folder,
                              t("home.copyName", { name: entry.meta.name }),
                            );
                            toast(t("home.toast.duplicated"));
                          }),
                      },
                      {
                        label: t("home.card.backups"),
                        onSelect: () => showBackups(entry),
                      },
                      {
                        label: t("home.card.archive"),
                        onSelect: () => setAsk({ kind: "archive", entry }),
                      },
                      "separator",
                      {
                        label: t("home.card.delete"),
                        danger: true,
                        onSelect: () =>
                          void act(async (r) => {
                            await recycleProject(r, entry.folder);
                            toast(t("home.toast.recycled", { name: entry.meta.name }), {
                              action: {
                                label: t("home.toast.undo"),
                                onSelect: () =>
                                  void act((again) => restoreProject(again, entry.folder)),
                              },
                            });
                          }),
                      },
                    ]}
                  />
                </div>
              </li>
            ))}
          </ul>

          <div className="home__footer">
            <Button
              variant="ghost"
              size="sm"
              disabled={root?.status !== "ready"}
              onClick={() => setAsk({ kind: "bin" })}
            >
              <Icon name="recycle-bin" />
              {t("home.recycleBin.button", { count: recycled.length })}
            </Button>
            <span className="home__quota">{usage}</span>
          </div>
        </div>
      </main>

      <NameDialog
        open={ask?.kind === "create"}
        title={t("home.create.title")}
        confirm={t("home.create.confirm")}
        initial={t("home.create.initial")}
        onClose={() => setAsk(null)}
        onConfirm={(name) =>
          void act(async (r) => {
            const folder = await createProject(r, newProject(name));
            setAsk(null);
            open(folder);
          })
        }
      />
      <NameDialog
        open={ask?.kind === "rename"}
        title={t("home.rename.title")}
        confirm={t("home.rename.confirm")}
        initial={ask?.kind === "rename" ? ask.entry.meta.name : ""}
        onClose={() => setAsk(null)}
        onConfirm={(name) =>
          void act(async (r) => {
            if (ask?.kind !== "rename") return;
            setAsk(null);
            const result = await renameProject(r, ask.entry.folder, name);
            if (result === "open-elsewhere")
              toast(t("home.toast.openElsewhere"), { kind: "danger" });
            else toast(t("home.toast.renamed"));
          })
        }
      />
      {ask?.kind === "archive" && root?.status === "ready" && (
        <SaveArchiveDialog
          root={root.root}
          entry={ask.entry}
          onClose={() => setAsk(null)}
          onSaved={(name, size) => {
            setAsk(null);
            toast(t("home.archive.saved", { name, size: formatBytes(size) }));
          }}
        />
      )}
      {ask?.kind === "open-archive" && root?.status === "ready" && (
        <OpenArchiveDialog
          root={root.root}
          place={place}
          file={ask.file}
          onClose={() => {
            setAsk(null);
            void refresh().catch(() => undefined);
          }}
          onOpen={open}
        />
      )}
      <Dialog
        open={ask?.kind === "bin"}
        onClose={() => setAsk(null)}
        title={t("home.recycleBin.title")}
        actions={
          <Button variant="primary" onClick={() => setAsk(null)}>
            {t("home.done")}
          </Button>
        }
      >
        {recycled.length === 0 ? (
          <p className="r-dialog__text">{t("home.recycleBin.empty")}</p>
        ) : (
          <ul className="home__bin" aria-label={t("home.recycleBin.list")}>
            {recycled.map((entry) => (
              <li key={entry.folder} className="home__bin-row">
                <span className="home__bin-name">{entry.meta.name}</span>
                <Button
                  size="sm"
                  onClick={() =>
                    void act((r) => restoreProject(r, entry.folder)).then(() =>
                      toast(t("home.toast.restored", { name: entry.meta.name })),
                    )
                  }
                >
                  <Icon name="restore" />
                  {t("home.recycleBin.restore")}
                </Button>
                <Button size="sm" variant="danger" onClick={() => setAsk({ kind: "purge", entry })}>
                  <Icon name="delete" />
                  {t("home.recycleBin.purge")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Dialog>
      <Dialog
        open={ask?.kind === "backups"}
        onClose={() => setAsk(null)}
        title={t("home.backups.title", {
          name: ask?.kind === "backups" ? ask.entry.meta.name : t("home.purge.theProject"),
        })}
        actions={
          <Button variant="primary" onClick={() => setAsk(null)}>
            {t("home.done")}
          </Button>
        }
      >
        <p className="r-dialog__text">{t("home.backups.text")}</p>
        {ask?.kind === "backups" && ask.backups === null && (
          <p className="r-dialog__text">{t("home.backups.loading")}</p>
        )}
        {ask?.kind === "backups" && ask.backups?.length === 0 && (
          <p className="r-dialog__text">{t("home.backups.empty")}</p>
        )}
        {ask?.kind === "backups" && ask.backups && ask.backups.length > 0 && (
          <ul className="home__bin home__backups" aria-label={t("home.backups.list")}>
            {ask.backups.map((backup) => (
              <li key={backup.name} className="home__bin-row" data-backup={backup.name}>
                <span className="home__bin-name r-tabular">{formatDate(backup.time)}</span>
                <span className="home__backup-revision r-tabular">
                  {t("home.backups.revision", { revision: backup.revision })}
                </span>
                <Button
                  size="sm"
                  aria-label={t("home.backups.restoreLabel", { time: formatDate(backup.time) })}
                  onClick={() => restoreBackup(ask.entry, backup)}
                >
                  <Icon name="restore" />
                  {t("home.backups.restore")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Dialog>
      <Dialog
        open={ask?.kind === "purge"}
        onClose={() => setAsk({ kind: "bin" })}
        title={t("home.purge.title")}
        actions={
          <>
            <Button onClick={() => setAsk({ kind: "bin" })}>{t("home.cancel")}</Button>
            <Button
              variant="primary"
              onClick={() =>
                void act(async (r) => {
                  if (ask?.kind !== "purge") return;
                  await purgeProject(r, ask.entry.folder);
                  setAsk({ kind: "bin" });
                  toast(t("home.toast.deleted"));
                })
              }
            >
              {t("home.purge.confirm")}
            </Button>
          </>
        }
      >
        <p className="r-dialog__text">
          {t("home.purge.text", {
            name: ask?.kind === "purge" ? ask.entry.meta.name : t("home.purge.theProject"),
          })}
        </p>
      </Dialog>
    </div>
  );
}

interface NameDialogProps {
  open: boolean;
  title: string;
  confirm: string;
  initial: string;
  onClose: () => void;
  onConfirm: (name: string) => void;
}

function NameDialog({ open, title, confirm, initial, onClose, onConfirm }: NameDialogProps) {
  const [name, setName] = useState(initial);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  // The dialog stays mounted, so on opening the field may take focus (and select) while it still
  // holds the previous name; putting the new name in then drops the selection, and typing would
  // add to the name instead of replacing it. Select once the name in the field is this one.
  const selectPending = useRef(false);
  useEffect(() => {
    if (!open) return;
    selectPending.current = true;
    setName(initial);
  }, [open, initial]);
  useEffect(() => {
    if (!open || !selectPending.current || name !== initial) return;
    selectPending.current = false;
    if (document.activeElement === input.current) input.current?.select();
  }, [open, initial, name]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) onConfirm(name.trim());
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      actions={
        <>
          <Button onClick={onClose}>{t("home.cancel")}</Button>
          <Button variant="primary" type="submit" form={id} disabled={!name.trim()}>
            {confirm}
          </Button>
        </>
      }
    >
      <form id={id} className="r-form" onSubmit={submit}>
        <label className="r-label" htmlFor={`${id}-name`}>
          {t("home.name")}
        </label>
        <div className="r-field">
          <input
            ref={input}
            id={`${id}-name`}
            autoFocus
            value={name}
            onFocus={(event) => event.target.select()}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
      </form>
    </Dialog>
  );
}

/**
 * The project's cover picture, read from its folder each time the list is read (a cover is
 * redrawn under the same name). Nothing when there is none: the cover's viewer fill shows.
 */
function Cover({ root, entry }: { root: FileSystemDirectoryHandle; entry: ProjectEntry }) {
  const [url, setUrl] = useState<string | null>(null);
  // The previous picture stays on screen until the next one is read, then its URL is let go.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const file = await readCover(await subdir(root, entry.folder, false), entry.meta);
      if (!cancelled) setUrl(file ? URL.createObjectURL(file) : null);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [root, entry]);
  useEffect(() => (url ? () => URL.revokeObjectURL(url) : undefined), [url]);
  return url ? <img src={url} alt="" decoding="async" data-cover="" /> : null;
}

/** The interface size (decision 0025), beside the theme: both are this browser's settings. */
function ScaleSelect() {
  const scale = useUiScale();
  if (!scaleSupported()) return null;
  return (
    <Select<UiScale>
      size="sm"
      aria-label={t("home.scale")}
      value={scale}
      options={SCALES.map((value) => ({ value, label: scaleLabel(value) }))}
      onChange={(value) => applyScale(value)}
    />
  );
}

function ThemeSwitch() {
  const [theme, setTheme] = useState<Theme>(savedTheme);
  const choose = (next: Theme) => {
    applyTheme(next);
    setTheme(next);
  };
  return (
    // Moon, sun and screen read clearly as a theme switch: icons alone, named by their tooltips.
    <div className="r-segmented r-segmented--icons" role="group" aria-label={t("home.theme")}>
      {(["dark", "light", "system"] as const).map((option) => {
        const label = t(`home.theme.${option}`);
        return (
          <Tooltip key={option} label={label}>
            <button
              type="button"
              aria-label={label}
              aria-pressed={theme === option}
              onClick={() => choose(option)}
            >
              <Icon name={`theme-${option}`} />
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}

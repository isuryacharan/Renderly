// The editor route: opens the project in a session (writer or read-only follower), shows its save
// status, and lays out the four panels. The panels are empty frames until M2 fills them.

import { ViewStore, type Project } from "@renderly/core";
import { ProjectSession, subdir, type Role, type SaveEvent } from "@renderly/storage";
import { Button, Icon, IconButton, useToast, type IconName } from "@renderly/ui/react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { EDITOR_ACTIONS } from "../actions/editor-actions";
import { ActionButton, ActionsProvider, ActionTextButton, ShortcutsDialog } from "../actions/react";
import { KeymapDialog } from "../actions/KeymapDialog";
import { KEYMAP_STORAGE_KEY, KeymapStore, resolveKeymap } from "../actions/keymap";
import { CommandPalette } from "../actions/Palette";
import { Actions } from "../actions/registry";
import { openRoot, reconnectFolder, saveLastProject, type Place } from "../places";
import { navigate } from "../route";
import { ProjectLuts } from "../colour/luts";
import { ExportCentre } from "../export/ExportCentre";
import { Exports } from "../export/exports";
import { EditingDialogs } from "./EditingDialogs";
import { Layout } from "./Layout";
import { LayoutMenu, SaveLayoutDialog } from "./LayoutMenu";
import { LAYOUT_PRESETS, LayoutStore, type LayoutPresetId } from "./layouts";
import { MediaStatus } from "./media-status";

type State =
  | { status: "loading" }
  | { status: "ready"; session: ProjectSession }
  | { status: "needs-permission" }
  | { status: "error"; message: string };

export function Editor({ place, folder }: { place: Place; folder: string }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let session: ProjectSession | null = null;
    let cancelled = false;
    (async () => {
      const root = await openRoot(place);
      if (root.status === "needs-permission") return setState({ status: "needs-permission" });
      if (root.status !== "ready")
        return setState({ status: "error", message: "The project's folder is not available." });
      session = await ProjectSession.open(await subdir(root.root, folder, false));
      if (cancelled) return void session.close();
      saveLastProject({ place, folder, name: session.store.project.name });
      setState({ status: "ready", session });
    })().catch((error: unknown) =>
      setState({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    return () => {
      cancelled = true;
      void session?.close();
    };
  }, [place, folder, attempt]);

  if (state.status === "ready")
    return <Frame session={state.session} place={place} folder={folder} />;
  return (
    <div className="r-app">
      <header className="r-toolbar">
        <IconButton icon="home" label="Home" size="sm" onClick={() => navigate({ name: "home" })} />
      </header>
      <main className="editor-message">
        {state.status === "loading" && <p className="r-panel__empty">Opening the project…</p>}
        {state.status === "error" && (
          <p>
            <span className="editor-message__kind">Cannot open the project.</span> {state.message}
          </p>
        )}
        {state.status === "needs-permission" && (
          <p>
            Renderly needs your permission again to open this folder.{" "}
            <Button
              size="sm"
              onClick={() => void reconnectFolder().then(() => setAttempt((n) => n + 1))}
            >
              Reconnect
            </Button>
          </p>
        )}
      </main>
    </div>
  );
}

function useProject(session: ProjectSession): Project {
  return useSyncExternalStore(
    (listener) => session.store.subscribe(listener),
    () => session.store.project,
  );
}

function Frame({
  session,
  place,
  folder,
}: {
  session: ProjectSession;
  place: Place;
  folder: string;
}) {
  const project = useProject(session);
  const toast = useToast();
  const [role, setRole] = useState<Role>(session.role);
  const [save, setSave] = useState<SaveEvent | null>(session.autosave?.state ?? null);

  useEffect(
    () =>
      session.on((event) => {
        if (event.type === "role") {
          setRole(event.role);
          setSave(session.autosave?.state ?? null);
        }
        if (event.type === "save") setSave(event.save);
      }),
    [session],
  );

  useEffect(() => {
    if (session.recovered !== null)
      toast("Recovered edits that were not saved when the page closed");
  }, [session, toast]);

  useEffect(
    () => saveLastProject({ place, folder, name: project.name }),
    [place, folder, project.name],
  );

  // Shared by the panels and never saved: where the user is looking, which files are reachable,
  // and everything the editor can do.
  const view = useMemo(
    () => new ViewStore({ sequence: session.store.project.sequences[0]?.id ?? null }),
    [session],
  );
  const status = useMemo(() => new MediaStatus(), [session]);
  // The project's LUTs, read once per session: the viewer's engine, the inspector and export.
  const luts = useMemo(() => new ProjectLuts(session.dir, session.store), [session]);
  useEffect(() => () => luts.dispose(), [luts]);
  // Exports run in the background from a snapshot; leaving the project cancels them.
  const exports = useMemo(
    () => new Exports(session.store, view, status, luts),
    [session, view, status, luts],
  );
  useEffect(() => {
    if (import.meta.env.DEV) window.renderlyExports = exports;
    return () => {
      exports.dispose();
      if (window.renderlyExports === exports) delete window.renderlyExports;
    };
  }, [exports]);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [keymapOpen, setKeymapOpen] = useState(false);
  const [saveLayoutOpen, setSaveLayoutOpen] = useState(false);
  // The person's keymap and panel layouts: this browser's, for every project (S2.10).
  const keymap = useMemo(() => new KeymapStore(), []);
  const layouts = useMemo(() => new LayoutStore(), []);
  const actions = useMemo(() => {
    const created = new Actions({
      store: session.store,
      view,
      readOnly: session.role !== "writer",
      timeline: null,
      link: null,
      bin: null,
      viewer: null,
      showShortcuts: () => setShortcutsOpen(true),
      showPalette: () => setPaletteOpen(true),
      showKeymap: () => {
        setShortcutsOpen(false);
        setKeymapOpen(true);
      },
      navigateHome: () => navigate({ name: "home" }),
    });
    created.register(EDITOR_ACTIONS);
    if (import.meta.env.DEV) window.renderlyActions = created;
    return created;
  }, [session, view]);

  useEffect(() => actions.attach({ readOnly: role !== "writer" }), [actions, role]);

  // The key handler and every shortcut shown read the keymap in use; another tab saving one
  // reaches this one through the storage event.
  useEffect(() => {
    const apply = () => actions.setBindings(resolveKeymap(actions.list(), keymap.get()));
    apply();
    const stop = keymap.subscribe(apply);
    const onStorage = (event: StorageEvent) => {
      if (event.key === KEYMAP_STORAGE_KEY) keymap.reload();
    };
    addEventListener("storage", onStorage);
    return () => {
      stop();
      removeEventListener("storage", onStorage);
    };
  }, [actions, keymap]);

  // Layouts, for the layout actions.
  useEffect(() => {
    actions.attach({
      layout: {
        apply: (which) => {
          if ("preset" in which) {
            if (which.preset in LAYOUT_PRESETS) layouts.applyPreset(which.preset as LayoutPresetId);
          } else layouts.applySaved(which.saved);
        },
        matching: () => layouts.matching(),
        shown: (panel) =>
          panel === "library" ? layouts.current.showLibrary : layouts.current.showInspector,
        toggle: (panel) =>
          layouts.set(
            panel === "library"
              ? { showLibrary: !layouts.current.showLibrary }
              : { showInspector: !layouts.current.showInspector },
          ),
        saveAs: () => setSaveLayoutOpen(true),
        remove: (name) => layouts.remove(name),
        saved: () => layouts.saved.map((s) => s.name),
      },
    });
    const stop = layouts.subscribe(() => actions.changed());
    return () => {
      stop();
      actions.attach({ layout: null });
    };
  }, [actions, layouts]);

  // Buttons re-read enabled states after edits and selection, tool or transport changes.
  useEffect(() => {
    const refresh = () => actions.changed();
    const stops = [
      session.store.subscribe(refresh),
      view.select((s) => s.selection, refresh),
      view.select((s) => s.playing, refresh),
      view.select((s) => s.loop, refresh),
      view.select((s) => s.source, refresh),
      // Freeze frame, delete either side, rejoin and the marks depend on the playhead: refresh only
      // when one of them changes.
      view.select(
        () =>
          ["clip.freeze", "timeline.deleteLeft", "clip.rejoin", "timeline.markOut", "marker.edit"]
            .map((id) => actions.isEnabled(id))
            .join(),
        refresh,
      ),
    ];
    return () => stops.forEach((stop) => stop());
  }, [actions, session, view]);

  // Shortcuts. Elements that handle a key themselves (a splitter's arrows) prevent the default.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => void actions.handleKey(event);
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [actions]);

  useEffect(() => {
    document.title = `${project.name} · Renderly`;
    return () => {
      document.title = "Renderly";
    };
  }, [project.name]);

  return (
    <ActionsProvider actions={actions}>
      <div className="r-app">
        <header className="r-toolbar">
          <ActionButton id="app.home" />
          <h1 className="r-toolbar__title text-body-strong">{project.name}</h1>
          <ActionButton id="edit.undo" />
          <ActionButton id="edit.redo" />
          <ActionButton id="edit.history" />
          <span className="r-toolbar__spacer" />
          <SaveStatus role={role} save={save} />
          <ExportCentre
            exports={exports}
            store={session.store}
            view={view}
            projectName={project.name}
          />
          <ActionTextButton id="export.open" />
          <LayoutMenu layouts={layouts} />
          <ActionButton id="help.palette" />
          <ActionButton id="help.shortcuts" />
        </header>
        {role === "follower" && (
          <div className="r-banner r-banner--warning" role="status">
            <span className="r-banner__kind">
              <Icon name="locked" />
              Read-only
            </span>
            <span>This project is open in another tab.</span>
            <Button size="sm" onClick={() => void session.takeOver()}>
              Take over editing
            </Button>
          </div>
        )}
        {save?.status === "conflict" && (
          <div className="r-banner r-banner--warning" role="alert">
            <span className="r-banner__kind">
              <Icon name="warning" />
              Changed outside
            </span>
            <span>
              Another program changed this project&apos;s file. Choose which version to keep.
            </span>
            <Button size="sm" onClick={() => void session.autosave?.resolve("mine")}>
              Keep mine
            </Button>
            <Button
              size="sm"
              onClick={() =>
                void session.autosave?.resolve("disk").then((result) => {
                  if (!result.ok)
                    toast("The version on disk is not a valid project. Keep yours.", {
                      kind: "danger",
                    });
                })
              }
            >
              Load the version on disk
            </Button>
          </div>
        )}
        <Layout
          session={session}
          project={project}
          readOnly={role !== "writer"}
          view={view}
          status={status}
          luts={luts}
          layouts={layouts}
        />
        <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
        <KeymapDialog open={keymapOpen} onClose={() => setKeymapOpen(false)} keymap={keymap} />
        <SaveLayoutDialog
          open={saveLayoutOpen}
          onClose={() => setSaveLayoutOpen(false)}
          layouts={layouts}
        />
        <EditingDialogs store={session.store} project={project} view={view} />
      </div>
    </ActionsProvider>
  );
}

function SaveStatus({ role, save }: { role: Role; save: SaveEvent | null }) {
  if (role !== "writer" || !save)
    return (
      <span className="r-status">
        <Icon name="locked" />
        Read-only
      </span>
    );
  const words: Record<SaveEvent["status"], [string, string, IconName | null]> = {
    saved: ["Saved", "", "check"],
    unsaved: ["Unsaved", "", null],
    saving: ["Saving…", "", null],
    error: [
      `Not saved. Retrying${save.retryIn ? ` in ${Math.round(save.retryIn / 1000)} s` : ""}`,
      "r-status--danger",
      "error",
    ],
    conflict: ["Changed outside", "r-status--warning", "warning"],
  };
  const [text, tone, icon] = words[save.status];
  return (
    <span className={`r-status ${tone}`} role="status" title={save.error}>
      {icon && <Icon name={icon} />}
      {text}
    </span>
  );
}

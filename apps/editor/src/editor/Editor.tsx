// The editor route: opens the project in a session (writer or read-only follower), shows its save
// status, and lays out the four panels. The panels are empty frames until M2 fills them.

import { ProjectProxies, setProjectProxies } from "../proxies/proxies";
import { Prerender, setPrerender } from "../prerender/prerender";
import { ReverseCopies, setReverseCopies } from "../reverse/copies";
import { Suggestions, ViewStore, type Project } from "@renderly/core";
import { ProjectSession, RangeStore, subdir, type Role, type SaveEvent } from "@renderly/storage";
import { Button, Icon, IconButton, useToast, type IconName } from "@renderly/ui/react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { FontChoice } from "../actions/registry";
import { faceStates, FontsDialog } from "../fonts/FontsDialog";
import { pickFontFiles } from "../fonts/pick";
import { ProjectFonts } from "../fonts/project-fonts";
import { onTextFontFeed, setTextFontFeed, TextFontFeed } from "../fonts/text-fonts";
import { studio } from "../studio/studio";
import { ALL_ACTION_LISTS } from "../actions/all-actions";
import { configuredGuide } from "../help/guide";
import { ActionButton, ActionsProvider, ActionTextButton, ShortcutsDialog } from "../actions/react";
import { KeymapDialog } from "../actions/KeymapDialog";
import { KEYMAP_STORAGE_KEY, KeymapStore, resolveKeymap } from "../actions/keymap";
import { WHEEL_STORAGE_KEY, wheelStore } from "../timeline/wheel-settings";
import { CommandPalette } from "../actions/Palette";
import { Actions } from "../actions/registry";
import { openRoot, reconnectFolder, saveLastProject, type Place } from "../places";
import { navigate } from "../route";
import { settleNest } from "../compound/navigation";
import { ProjectLuts } from "../colour/luts";
import { effectLibrary } from "../effects/library";
import { transitionLibrary } from "../effects/transitions";
import { itemLibrary } from "../items/library";
import { ProjectPacks } from "../effects/project-packs";
import { packStore } from "../store/store";
import { useStoreRevision } from "../store/StoreBrowser";
import { AttributionsDialog, StoreDialog } from "../store/StoreWindows";
import { ProjectInputs } from "../ai/inputs";
import { speech } from "../ai/speech";
import { SpeechWindows } from "../ai/SpeechDialogs";
import { ExportCentre } from "../export/ExportCentre";
import { CoverKeeper } from "../export/cover";
import { Exports } from "../export/exports";
import { analysisCacheFor } from "./analysis";
import { EditingDialogs } from "./EditingDialogs";
import { LinkWindows } from "../links/LinkWindows";
import { Automation } from "../automation/automation";
import { AutomationCentre } from "../automation/AutomationCentre";
import { SuggestionCentre } from "../suggestion/SuggestionCentre";
import { LoudnessCentre } from "../audio/LoudnessDialog";
import { SoundTools } from "../audio/SoundTools";
import { RecordingCentre } from "../audio/VoiceOverBar";
import { Layout } from "./Layout";
import { LayoutMenu, SaveLayoutDialog } from "./LayoutMenu";
import { LAYOUT_PRESETS, LayoutStore, type LayoutPresetId } from "./layouts";
import { MediaStatus } from "./media-status";
import { t } from "../i18n";
import { registerOpenProject } from "../recovery";
import { diagnostics } from "../diagnostics";
import { DiagnosticsBanner, DiagnosticsDialog } from "../diagnostics/Diagnostics";
import { ReportProblemDialog } from "../diagnostics/ReportProblem";
import { UpdateBanner } from "../update/UpdateBanner";
import { updates } from "../update/updates";
import { BrowserFeaturesDialog } from "../capabilities/BrowserFeatures";
import { Tour, tourPending } from "./Tour";
import { budgets } from "@renderly/media";
import { isOutOfMemory, onStrayError } from "../problems";
import type { Dir } from "@renderly/storage";

declare global {
  interface Window {
    /** Dev builds only: how this tab notices outside changes to the project (decision 0026). */
    renderlyChangeDetection?: () => "live" | "on-return" | "none";
    /** Dev builds only: the session's automation, for the end-to-end checks. */
    renderlyAutomation?: Automation;
  }
}

type State =
  | { status: "loading" }
  | { status: "ready"; session: ProjectSession; root: Dir }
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
        return setState({ status: "error", message: t("editor.folderUnavailable") });
      session = await ProjectSession.open(await subdir(root.root, folder, false));
      if (cancelled) return void session.close();
      saveLastProject({ place, folder, name: session.store.project.name });
      setState({ status: "ready", session, root: root.root });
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
    return <Frame session={state.session} root={state.root} place={place} folder={folder} />;
  return (
    <div className="r-app">
      <header className="r-toolbar">
        <IconButton
          icon="home"
          label={t("editor.home")}
          size="sm"
          onClick={() => navigate({ name: "home" })}
        />
      </header>
      <main className="editor-message">
        {state.status === "loading" && <p className="r-panel__empty">{t("editor.opening")}</p>}
        {state.status === "error" && (
          <p>
            <span className="editor-message__kind">{t("editor.cannotOpen")}</span> {state.message}
          </p>
        )}
        {state.status === "needs-permission" && (
          <p>
            {t("editor.needsPermission")}{" "}
            <Button
              size="sm"
              onClick={() => void reconnectFolder().then(() => setAttempt((n) => n + 1))}
            >
              {t("editor.reconnect")}
            </Button>
          </p>
        )}
      </main>
    </div>
  );
}

/** The space the browser says is left for this site, in bytes. */
async function freeSpace(): Promise<number | null> {
  const { quota, usage } = (await navigator.storage?.estimate?.()) ?? {};
  return quota === undefined || usage === undefined ? null : Math.max(0, quota - usage);
}

function useProject(session: ProjectSession): Project {
  return useSyncExternalStore(
    (listener) => session.store.subscribe(listener),
    () => session.store.project,
  );
}

function Frame({
  session,
  root,
  place,
  folder,
}: {
  session: ProjectSession;
  root: Dir;
  place: Place;
  folder: string;
}) {
  const project = useProject(session);
  const toast = useToast();
  const [role, setRole] = useState<Role>(session.role);
  const [save, setSave] = useState<SaveEvent | null>(session.autosave?.state ?? null);

  // Low memory (decision 0022): said once, in plain words, on a low-spec device or when something
  // ran out of memory; the budgets already keep the app inside what the machine has.
  useEffect(() => {
    let said = false;
    const say = () => {
      if (said) return;
      said = true;
      toast(t("app.memory.low"));
    };
    if (budgets().tier === "low") say();
    return onStrayError((problem) => {
      if (isOutOfMemory(problem.message)) say();
    });
  }, [toast]);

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
    if (session.recovered !== null) toast(t("editor.recovered"));
  }, [session, toast]);

  // The error screen saves a copy of this project when the interface fails (recovery.ts).
  useEffect(
    () => registerOpenProject({ root, folder, project: () => session.store.project }),
    [root, folder, session],
  );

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
  // The home screen's cover (export/cover.ts) is drawn when the project is left. This effect is
  // declared before the panels' and fonts' so its clean-up runs first, while they are still there.
  const cover = useRef<CoverKeeper | null>(null);
  useEffect(() => () => void cover.current?.leave(), [session]);
  // The analysis cache's index is written when the project is left (decision 0049).
  useEffect(
    () => () =>
      void analysisCacheFor(session)
        .close()
        .catch(() => undefined),
    [session],
  );
  const status = useMemo(() => new MediaStatus(), [session]);
  // The project's LUTs, read once per session: the viewer's engine, the inspector and export.
  const luts = useMemo(() => new ProjectLuts(session.dir, session.store), [session]);
  useEffect(() => () => luts.dispose(), [luts]);
  // The project's packs (S3.5): found in its folder, the cache or the store, and copied into the
  // folder when first used; the inspector, the engine and export run the copies it pins.
  const packs = useMemo(
    () =>
      new ProjectPacks(
        session.dir,
        session.store,
        effectLibrary,
        () => session.role === "writer",
        packStore.shelf,
      ),
    [session],
  );
  useEffect(() => {
    if (import.meta.env.DEV) window.renderlyProjectPacks = packs;
    return () => {
      packs.dispose();
      if (window.renderlyProjectPacks === packs) delete window.renderlyProjectPacks;
    };
  }, [packs]);
  // The project's fonts (S4.2): read from its fonts/ folder, the font cache or the source; the
  // text engine's provider. Copies found elsewhere are written into the folder by the writer.
  const fonts = useMemo(
    () => new ProjectFonts(session.dir, session.store, () => session.role === "writer"),
    [session],
  );
  useEffect(() => {
    if (import.meta.env.DEV) window.renderlyFonts = fonts;
    // The fonts text clips are drawn with, for the render and export workers (S4.3).
    const feed = new TextFontFeed(
      fonts,
      () => view.get().suggestion?.project ?? session.store.project,
      (listener) => {
        const stops = [
          session.store.subscribe(listener),
          view.select((s) => s.suggestion, listener),
        ];
        return () => stops.forEach((stop) => stop());
      },
    );
    setTextFontFeed(feed);
    return () => {
      setTextFontFeed(null);
      feed.dispose();
      fonts.dispose();
      if (window.renderlyFonts === fonts) delete window.renderlyFonts;
    };
  }, [fonts, session, view]);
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
  // Automation (S16.1, decision 0062): off until the person turns it on, and off again on leaving.
  // A script's suggestion (S16.2) lives beside the project, never in it, until it is accepted.
  const suggestions = useMemo(() => new Suggestions(session.store), [session]);
  const automation = useMemo(
    () => new Automation(session.store, view, exports, suggestions, packs),
    [session, view, exports, suggestions, packs],
  );
  useEffect(() => {
    if (import.meta.env.DEV) window.renderlyAutomation = automation;
    return () => {
      void automation.stop();
      if (window.renderlyAutomation === automation) delete window.renderlyAutomation;
    };
  }, [automation]);
  // Person masks for cut-outs and effects (S11.1, decision 0059): read by previews and exports.
  useEffect(() => {
    const inputs = new ProjectInputs(session, status, exports.jobs);
    if (import.meta.env.DEV) window.renderlyInputs = inputs;
    return () => {
      inputs.dispose();
      if (window.renderlyInputs === inputs) delete window.renderlyInputs;
    };
  }, [session, status, exports]);
  // Proxies (S9.1, decision 0048): made in the session's jobs list, read by the preview only.
  const proxies = useMemo(
    () =>
      new ProjectProxies(
        session.dir,
        session.store,
        status,
        exports.jobs,
        () => session.role === "writer",
      ),
    [session, status, exports],
  );
  useEffect(() => {
    setProjectProxies(proxies);
    return () => {
      setProjectProxies(null);
      proxies.dispose();
    };
  }, [proxies]);
  // Copies of reversed footage for playback (S9.5, decision 0052), in the same jobs list.
  const copies = useMemo(
    () =>
      new ReverseCopies(
        analysisCacheFor(session),
        session.store,
        status,
        exports.jobs,
        () => session.role === "writer",
        (media) => proxies.pictureFile(media) !== null,
      ),
    [session, status, exports, proxies],
  );
  useEffect(() => {
    setReverseCopies(copies);
    const unsubscribe = proxies.subscribe(() => copies.later());
    return () => {
      unsubscribe();
      setReverseCopies(null);
      copies.dispose();
    };
  }, [copies, proxies]);
  // Ranges rendered ahead for playback (S9.3, decision 0055), in the same jobs list.
  const prerenders = useMemo(
    () =>
      new Prerender(
        new RangeStore(session.dir, { writable: () => session.role === "writer", free: freeSpace }),
        session.store,
        view,
        status,
        exports,
        () => session.role === "writer",
        [
          (listener) => luts.subscribe(listener),
          (listener) => luts.pictures.subscribe(listener),
          (listener) => effectLibrary.subscribe(listener),
          (listener) => transitionLibrary.subscribe(listener),
          (listener) => itemLibrary.subscribe(listener),
          (listener) => speech.subscribe(listener),
          (listener) => {
            let stop: (() => void) | undefined;
            const off = onTextFontFeed((feed) => {
              stop?.();
              stop = feed?.subscribe(listener);
              listener();
            });
            return () => {
              off();
              stop?.();
            };
          },
        ],
      ),
    [session, view, status, exports, luts],
  );
  useEffect(() => {
    setPrerender(prerenders);
    return () => {
      setPrerender(null);
      prerenders.dispose();
    };
  }, [prerenders]);
  useEffect(() => {
    // Low-spec devices: proxy jobs wait while the preview plays (decision 0048).
    const lowTier = budgets().tier === "low";
    if (!lowTier) return;
    let playing = view.get().playing;
    proxies.playing(playing, lowTier);
    copies.playing(playing, lowTier);
    return view.subscribe(() => {
      if (view.get().playing === playing) return;
      playing = view.get().playing;
      proxies.playing(playing, lowTier);
      copies.playing(playing, lowTier);
    });
  }, [proxies, copies, view]);
  useEffect(() => {
    // Dev builds only: how outside changes are noticed (decision 0026), for the checks.
    if (!import.meta.env.DEV) return;
    window.renderlyChangeDetection = () => session.changeDetection;
    return () => {
      delete window.renderlyChangeDetection;
    };
  }, [session]);
  useEffect(() => {
    const keeper = new CoverKeeper(
      session.dir,
      folder,
      session.store,
      view,
      exports,
      () => session.role === "writer",
    );
    cover.current = keeper;
    return () => {
      void keeper.leave();
      if (cover.current === keeper) cover.current = null;
    };
  }, [session, folder, view, exports]);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [keymapOpen, setKeymapOpen] = useState(false);
  const [saveLayoutOpen, setSaveLayoutOpen] = useState(false);
  // Pack Studio (S3.6): a developer mode in the inspector's place.
  const [studioOpen, setStudioOpen] = useState(false);
  // The pack store and the attributions panel (S3.8): the page shown, null for the list.
  const [storeOpen, setStoreOpen] = useState(false);
  const [storePack, setStorePack] = useState<string | null>(null);
  const [creditsOpen, setCreditsOpen] = useState(false);
  // The fonts dialog and the font chosen in it (S4.2).
  const [fontsOpen, setFontsOpen] = useState(false);
  const [fontChoice, setFontChoice] = useState<FontChoice | null>(null);
  // The person's keymap and panel layouts: this browser's, for every project (S2.10).
  const keymap = useMemo(() => new KeymapStore(), []);
  const layouts = useMemo(() => new LayoutStore(), []);
  // The first-run tour opens by itself once, and again from Help.
  const [tourOpen, setTourOpen] = useState(tourPending);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [featuresOpen, setFeaturesOpen] = useState(false);
  const [problemOpen, setProblemOpen] = useState(false);
  // While this tab has a project open, a new version is only offered (update/updates.ts); a
  // restart the person chooses saves the project first.
  useEffect(() => updates.projectOpen(), []);
  useEffect(
    () =>
      updates.onBeforeRestart(async () => {
        await session.autosave?.flush();
      }),
    [session],
  );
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
      openTour: () => setTourOpen(true),
      openDiagnostics: () => setDiagnosticsOpen(true),
      openBrowserFeatures: () => setFeaturesOpen(true),
      openReportProblem: () => setProblemOpen(true),
    });
    created.onRun((id) => diagnostics.countAction(id));
    for (const list of ALL_ACTION_LISTS) created.register(list);
    if (import.meta.env.DEV) window.renderlyActions = created;
    return created;
  }, [session, view]);

  useEffect(() => actions.attach({ readOnly: role !== "writer" }), [actions, role]);
  // Proxy states change what the proxy actions can do (made, being made, on or off).
  useEffect(() => proxies.subscribe(() => actions.changed()), [proxies, actions]);
  useEffect(() => prerenders.subscribe(() => actions.changed()), [prerenders, actions]);
  useEffect(() => speech.subscribe(() => actions.changed()), [actions]);
  // A tab that becomes the writer copies the packs it found elsewhere into the project folder.
  useEffect(() => packs.sync(), [packs, role]);
  useEffect(() => {
    actions.attach({ packs });
    return () => actions.attach({ packs: null });
  }, [actions, packs]);
  useEffect(() => {
    actions.attach({
      storeUi: {
        open: (pack) => {
          setStorePack(pack ?? null);
          setStoreOpen(true);
        },
        openAttributions: () => setCreditsOpen(true),
      },
    });
    return () => actions.attach({ storeUi: null });
  }, [actions]);
  // Fonts: the picker, adding and removing project fonts, looking for missing ones again.
  useEffect(() => {
    actions.attach({
      fonts: {
        open: () => setFontsOpen(true),
        chosen: fontChoice,
        add: async (choice, then) => {
          const result = await fonts.addCatalogueFace(choice.family, choice, then ? { then } : {});
          if (!result.ok) return t("fonts.addFailed", { problem: result.reason });
          toast(t("fonts.added", { family: choice.family }));
          return null;
        },
        addLocal: () =>
          void pickFontFiles().then(async (files) => {
            for (const file of files) {
              const result = await fonts.addLocalFile(file);
              if (result.ok) toast(t("fonts.added", { family: file.name }));
              else toast(t("fonts.addFailed", { problem: result.reason }), { kind: "danger" });
            }
          }),
        remove: (id) => {
          const result = fonts.remove([id]);
          return result.ok ? null : result.reason;
        },
        retry: () => {
          fonts.library.retry();
          toast(t("fonts.retried"));
        },
        provider: fonts.provider,
      },
    });
    return () => actions.attach({ fonts: null });
  }, [actions, fonts, fontChoice, toast]);
  // A font the project names that cannot be loaded: say so once per face and session, with the
  // font shown in its place.
  const [warnedFonts] = useState(() => new Set<string>());
  useEffect(() => {
    let cancelled = false;
    void fonts.ready().then(async () => {
      const states = await faceStates(fonts, project.fonts);
      if (cancelled) return;
      for (const face of project.fonts) {
        const state = states.get(face.id);
        if (state?.status !== "missing" || warnedFonts.has(face.id)) continue;
        warnedFonts.add(face.id);
        toast(
          state.substitute
            ? t("fonts.missingNotice", { family: face.family, substitute: state.substitute })
            : t("fonts.missingNoticeNone", { family: face.family }),
          { kind: "danger" },
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [fonts, project.fonts, toast, warnedFonts]);
  // Packs the project uses (pinned) and their credits, for the store and the attributions panel.
  const [, setPacksSeen] = useState(0);
  useEffect(() => packs.subscribe(() => setPacksSeen((n) => n + 1)), [packs]);
  const usedPacks = useMemo(() => new Set(project.packs.map((p) => p.id)), [project.packs]);
  // A pinned version the store has yanked (spec §8.1): say so once per version and session. The
  // project keeps rendering with its own copy; the store page offers the other versions.
  const storeRevision = useStoreRevision();
  const [warnedYanked] = useState(() => new Set<string>());
  useEffect(() => {
    for (const pin of project.packs) {
      const pack = packStore.index?.packs.find(
        (p) => p.id === pin.id && p.version === pin.version && p.hash === pin.hash,
      );
      const key = `${pin.id}@${pin.version}`;
      if (!pack?.yanked || warnedYanked.has(key)) continue;
      warnedYanked.add(key);
      toast(
        t("store.yanked.project", {
          name: pack.name,
          version: pack.version,
          reason: pack.yankedReason ?? t("store.yanked.noReason"),
        }),
        { kind: "danger" },
      );
    }
  }, [project.packs, storeRevision, toast, warnedYanked]);

  // The key handler and every shortcut shown read the keymap in use; another tab saving one
  // reaches this one through the storage event.
  useEffect(() => {
    const apply = () => actions.setBindings(resolveKeymap(actions.list(), keymap.get()));
    apply();
    const stop = keymap.subscribe(apply);
    const onStorage = (event: StorageEvent) => {
      if (event.key === KEYMAP_STORAGE_KEY) keymap.reload();
      if (event.key === WHEEL_STORAGE_KEY) wheelStore().reload();
    };
    addEventListener("storage", onStorage);
    return () => {
      stop();
      removeEventListener("storage", onStorage);
    };
  }, [actions, keymap]);

  // Pack Studio's panel, and its state for the Studio actions' enabled and pressed states.
  useEffect(() => {
    actions.attach({ studio: { open: studioOpen, setOpen: setStudioOpen } });
    return () => actions.attach({ studio: null });
  }, [actions, studioOpen]);
  useEffect(() => studio.subscribe(() => actions.changed()), [actions]);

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
        shown: (panel) => layouts.current[SHOW_KEY[panel]],
        toggle: (panel) => layouts.set({ [SHOW_KEY[panel]]: !layouts.current[SHOW_KEY[panel]] }),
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

  // A compound clip is open (S7.2): every panel reads the sequence on screen, so all draw again
  // when it changes; when an edit, an undo or a version from disk takes it away, the view goes
  // back to the nearest sequence still there.
  useSyncExternalStore(
    (listener) => view.subscribe(listener),
    () => view.get().sequence,
  );
  useEffect(() => {
    const settle = () => {
      const { nest } = view.get();
      const back = settleNest(session.store.project, view.get());
      if (!back) return;
      void actions.ctx.link?.pause();
      view.set(back);
      const name = session.store.project.sequences.find((s) => s.id === back.sequence)?.name;
      if (nest.length > 0 && name) toast(t("compound.gone", { name }));
    };
    settle();
    return session.store.subscribe(settle);
  }, [actions, session, view, toast]);

  // Buttons re-read enabled states after edits and selection, tool or transport changes.
  useEffect(() => {
    const refresh = () => actions.changed();
    const stops = [
      session.store.subscribe(refresh),
      view.select((s) => s.selection, refresh),
      view.select((s) => s.playing, refresh),
      view.select((s) => s.loop, refresh),
      view.select((s) => s.source, refresh),
      view.select((s) => s.sequence, refresh),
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
    document.title = t("editor.documentTitle", { name: project.name });
    return () => {
      document.title = t("editor.appTitle");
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
          <ActionButton id="fonts.open" />
          <ActionButton id="store.open" />
          <ActionButton id="store.attributions" />
          <ActionButton id="ai.models" />
          <LayoutMenu layouts={layouts} />
          <ActionButton id="studio.toggle" />
          <ActionButton id="help.palette" />
          <ActionButton id="help.tour" />
          <ActionButton id="help.reportProblem" />
          <ActionButton id="help.shortcuts" />
          {/* Hidden only in a build that turned the guide links off; the palette always lists it. */}
          {configuredGuide() && <ActionButton id="help.guide" />}
        </header>
        <DiagnosticsBanner onWhat={() => setDiagnosticsOpen(true)} />
        <UpdateBanner project>
          <ActionTextButton id="app.update" />
        </UpdateBanner>
        <AutomationCentre service={automation} writer={role === "writer"} />
        <SuggestionCentre
          suggestions={suggestions}
          store={session.store}
          view={view}
          writer={role === "writer"}
        />
        {role === "follower" && (
          <div className="r-banner r-banner--warning" role="status">
            <span className="r-banner__kind">
              <Icon name="locked" />
              {t("editor.readOnly")}
            </span>
            <span>{t("editor.openElsewhere")}</span>
            <Button size="sm" onClick={() => void session.takeOver()}>
              {t("editor.takeOver")}
            </Button>
          </div>
        )}
        {save?.status === "conflict" && (
          <div className="r-banner r-banner--warning" role="alert">
            <span className="r-banner__kind">
              <Icon name="warning" />
              {t("editor.changedOutside")}
            </span>
            <span>{t("editor.changedOutsideBody")}</span>
            <Button size="sm" onClick={() => void session.autosave?.resolve("mine")}>
              {t("editor.keepMine")}
            </Button>
            <Button
              size="sm"
              onClick={() =>
                void session.autosave?.resolve("disk").then((result) => {
                  if (!result.ok)
                    toast(t("editor.diskInvalid"), {
                      kind: "danger",
                    });
                })
              }
            >
              {t("editor.loadDisk")}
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
          studioOpen={studioOpen}
        />
        <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
        <KeymapDialog open={keymapOpen} onClose={() => setKeymapOpen(false)} keymap={keymap} />
        <SaveLayoutDialog
          open={saveLayoutOpen}
          onClose={() => setSaveLayoutOpen(false)}
          layouts={layouts}
        />
        <Tour open={tourOpen} onClose={() => setTourOpen(false)} />
        <DiagnosticsDialog open={diagnosticsOpen} onClose={() => setDiagnosticsOpen(false)} />
        <BrowserFeaturesDialog open={featuresOpen} onClose={() => setFeaturesOpen(false)} />
        <ReportProblemDialog open={problemOpen} onClose={() => setProblemOpen(false)} />
        <StoreDialog
          open={storeOpen}
          pack={storePack}
          onPack={setStorePack}
          onClose={() => setStoreOpen(false)}
          used={usedPacks}
        />
        {creditsOpen && (
          <AttributionsDialog
            open
            onClose={() => setCreditsOpen(false)}
            project={packStore.credits(project.packs, packs.credits())}
          />
        )}
        <FontsDialog
          open={fontsOpen}
          onClose={() => setFontsOpen(false)}
          fonts={fonts}
          faces={project.fonts}
          choice={fontChoice}
          onChoice={setFontChoice}
        />
        <EditingDialogs store={session.store} project={project} view={view} />
        <LinkWindows store={session.store} project={project} view={view} />
        <LoudnessCentre exports={exports} store={session.store} view={view} />
        <SoundTools session={session} view={view} status={status} exports={exports} />
        <RecordingCentre
          session={session}
          project={project}
          view={view}
          status={status}
          jobs={exports.jobs}
          writer={role === "writer"}
        />
        <SpeechWindows
          store={session.store}
          view={view}
          status={status}
          jobs={exports.jobs}
          cache={analysisCacheFor(session)}
        />
      </div>
    </ActionsProvider>
  );
}

function SaveStatus({ role, save }: { role: Role; save: SaveEvent | null }) {
  if (role !== "writer" || !save)
    return (
      <span className="r-status">
        <Icon name="locked" />
        {t("editor.readOnly")}
      </span>
    );
  const words: Record<SaveEvent["status"], [string, string, IconName | null]> = {
    saved: [t("editor.save.saved"), "", "check"],
    unsaved: [t("editor.save.unsaved"), "", null],
    saving: [t("editor.save.saving"), "", null],
    error: [
      save.retryIn
        ? t("editor.save.retryingIn", { seconds: Math.round(save.retryIn / 1000) })
        : t("editor.save.retrying"),
      "r-status--danger",
      "error",
    ],
    conflict: [t("editor.changedOutside"), "r-status--warning", "warning"],
  };
  const [text, tone, icon] = words[save.status];
  return (
    <span className={`r-status ${tone}`} role="status" title={save.error}>
      {icon && <Icon name={icon} />}
      {text}
    </span>
  );
}

/** The layout field that shows or hides each panel. */
const SHOW_KEY = {
  library: "showLibrary",
  inspector: "showInspector",
  scopes: "showScopes",
} as const;

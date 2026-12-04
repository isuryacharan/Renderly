// Where the store shows (S3.8): a wide dialog in the editor, the `#/store` screen (from home and
// the web store's "Open in Renderly" link), and the attributions panel.

import { creditsText, type Credit } from "@renderly/packs";
import { Button, Dialog, Icon, IconButton, useToast } from "@renderly/ui/react";
import { useEffect, useMemo, type ReactNode } from "react";
import { useActions } from "../actions/react";
import { actionLabel } from "../i18n";
import { runStoreAction, STORE_ACTIONS } from "../actions/store-actions";
import { t } from "../i18n";
import { navigate } from "../route";
import { packStore } from "./store";
import {
  StoreActionButton,
  StoreActsProvider,
  StoreBrowser,
  useStoreRevision,
  type StoreActs,
} from "./StoreBrowser";

/** Store actions through the editor's registry. */
export function EditorStoreActs({ children }: { children: ReactNode }) {
  const actions = useActions();
  const acts: StoreActs = {
    run: (id, args) => void actions.run(id, args),
    label: (id) => actions.get(id).label,
    enabled: (id) => actions.isEnabled(id),
  };
  return <StoreActsProvider acts={acts}>{children}</StoreActsProvider>;
}

export function StoreDialog({
  open,
  pack,
  onPack,
  onClose,
  used,
}: {
  open: boolean;
  pack: string | null;
  onPack: (id: string | null) => void;
  onClose: () => void;
  used: ReadonlySet<string>;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("store.title")}
      wide
      actions={<Button onClick={onClose}>{t("store.close")}</Button>}
    >
      <EditorStoreActs>
        <StoreBrowser pack={pack} onPack={onPack} used={used} />
      </EditorStoreActs>
    </Dialog>
  );
}

/** The store as a screen of its own: `#/store` and `#/store/<pack id>`. */
export function StoreScreen({ pack }: { pack: string | null }) {
  const toast = useToast();
  useStoreRevision();
  const acts = useMemo<StoreActs>(
    () => ({
      run: (id, args) =>
        runStoreAction(id, args, {
          notify: (message) => toast(message),
          storeUi: {
            open: (p) => navigate({ name: "store", pack: p ?? null }),
            openAttributions: () => undefined,
          },
        }),
      label: (id) => actionLabel(id, STORE_ACTIONS.find((a) => a.id === id)?.label ?? id),
      enabled: (id) => {
        const action = STORE_ACTIONS.find((a) => a.id === id);
        return action?.enabled?.({} as never) ?? true;
      },
    }),
    [toast],
  );
  useEffect(() => {
    document.title = `${t("store.title")} · ${t("editor.appTitle")}`;
    return () => {
      document.title = t("editor.appTitle");
    };
  }, []);
  return (
    <div className="r-app">
      <header className="r-toolbar">
        <IconButton
          icon="home"
          label={t("store.home")}
          size="sm"
          onClick={() => navigate({ name: "home" })}
        />
        <h1 className="r-toolbar__title text-body-strong">{t("store.title")}</h1>
      </header>
      <main className="r-store-screen">
        <StoreActsProvider acts={acts}>
          <StoreBrowser pack={pack} onPack={(p) => navigate({ name: "store", pack: p })} />
        </StoreActsProvider>
      </main>
    </div>
  );
}

function CreditList({ credits, empty }: { credits: readonly Credit[]; empty: string }) {
  if (credits.length === 0) return <p className="r-store__empty text-small">{empty}</p>;
  return (
    <ul className="r-store__credits">
      {credits.map((c) => (
        <li key={`${c.pack}@${c.version}`} className="r-store__credit" data-pack={c.pack}>
          <span className="text-body-strong">{c.attribution ?? c.name}</span>
          <span className="r-store__meta text-small">
            {c.name} {c.version} · {c.license}
          </span>
          {c.items.map((i) => (
            <span key={i.name} className="r-store__meta text-small">
              {i.name}: {i.attribution ?? i.license}
            </span>
          ))}
        </li>
      ))}
    </ul>
  );
}

/** The attributions panel: what the project's packs (and other installed ones) ask credit for. */
export function AttributionsDialog({
  open,
  onClose,
  project,
}: {
  open: boolean;
  onClose: () => void;
  /** The credits of the packs the open project uses. */
  project: readonly Credit[];
}) {
  useStoreRevision();
  const inProject = new Set(project.map((c) => c.pack));
  const others = packStore.installedCredits().filter((c) => !inProject.has(c.pack));
  const text = creditsText(project);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("store.credits.title")}
      wide
      actions={
        <>
          <Button onClick={onClose}>{t("store.close")}</Button>
          <EditorStoreActs>
            <StoreActionButton id="store.copyCredits" args={{ text }} variant="primary" />
          </EditorStoreActs>
        </>
      }
    >
      <p className="text-small">{t("store.credits.intro")}</p>
      <section aria-labelledby="credits-project">
        <h3 id="credits-project" className="r-store__heading text-body-strong">
          <Icon name="credits" /> {t("store.credits.project")}
        </h3>
        <CreditList credits={project} empty={t("store.credits.none")} />
      </section>
      {text && (
        <label className="r-store__creditsText">
          <span className="text-small">{t("store.credits.text")}</span>
          <textarea
            className="r-field"
            readOnly
            rows={Math.min(8, text.split("\n").length)}
            value={text}
          />
        </label>
      )}
      <section aria-labelledby="credits-installed">
        <h3 id="credits-installed" className="r-store__heading text-body-strong">
          {t("store.credits.installed")}
        </h3>
        <CreditList credits={others} empty={t("store.credits.noneInstalled")} />
      </section>
    </Dialog>
  );
}

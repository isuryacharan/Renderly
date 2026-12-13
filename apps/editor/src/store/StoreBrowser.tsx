// The in-app store's interface (S3.8): browse by kind and category, search, a page per pack
// (stills and previews of its items, author, licence and credit line, versions), install, update
// and uninstall, the installed list, "used in this project" and "unreviewed" marks, and
// sideloading. Used in two places: a dialog in the editor (which knows the open project) and the
// `#/store` screen (the web store's "Open in Renderly" link lands there).
//
// Every button is an action (store-actions.ts); the host says how to run them (`StoreActs`).

import type { CataloguePack, ItemType, StorePack } from "@renderly/packs";
import { packCategories, searchStore } from "@renderly/packs";
import { Button, Icon, IconButton, Select, Tabs, type IconName } from "@renderly/ui/react";
import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { STORE_ACTIONS } from "../actions/store-actions";
import { categoryLabel } from "../effects/EffectsLibrary";
import {
  previewUrl,
  previewsVersion,
  requestPreview,
  subscribePreviews,
} from "../effects/previews";
import { t } from "../i18n";
import type { InstalledPack } from "./pack-store";
import { packStore } from "./store";

/** How the host runs store actions: the editor's registry, or the store screen's own. */
export interface StoreActs {
  run(id: string, args?: Record<string, unknown>): void;
  label(id: string): string;
  enabled(id: string): boolean;
}

const ActsContext = createContext<StoreActs | null>(null);

export function StoreActsProvider({ acts, children }: { acts: StoreActs; children: ReactNode }) {
  return <ActsContext.Provider value={acts}>{children}</ActsContext.Provider>;
}

function useActs(): StoreActs {
  const acts = useContext(ActsContext);
  if (!acts) throw new Error("useActs needs a StoreActsProvider");
  return acts;
}

const iconOf = (id: string): IconName | undefined => STORE_ACTIONS.find((a) => a.id === id)?.icon;

/** A text button for a store action. */
export function StoreActionButton({
  id,
  args,
  variant,
  children,
  label,
}: {
  id: string;
  args?: Record<string, unknown>;
  variant?: "primary" | "danger";
  children?: ReactNode;
  /** An accessible name that says more than the words shown (which pack). */
  label?: string;
}) {
  const acts = useActs();
  const icon = iconOf(id);
  return (
    <Button
      size="sm"
      {...(variant ? { variant } : {})}
      disabled={!acts.enabled(id)}
      {...(label ? { "aria-label": label } : {})}
      onClick={() => acts.run(id, args)}
    >
      {icon && <Icon name={icon} />}
      {children ?? acts.label(id)}
    </Button>
  );
}

export function useStoreRevision(): number {
  return useSyncExternalStore(
    (listener) => packStore.subscribe(listener),
    () => packStore.revision,
  );
}

const KINDS: ItemType[] = ["effect", "generator", "transition", "filter"];
const kindLabel = (kind: string) =>
  kind === "effect"
    ? t("store.kind.effect")
    : kind === "generator"
      ? t("store.kind.generator")
      : kind === "transition"
        ? t("store.kind.transition")
        : kind === "filter"
          ? t("store.kind.filter")
          : kind;

function bytes(size: number): string {
  return size < 1024 * 1024
    ? `${Math.max(1, Math.round(size / 1024))} KB`
    : `${(size / 1024 / 1024).toFixed(1)} MB`;
}

export function StoreBrowser({
  pack,
  onPack,
  used = new Set(),
}: {
  /** The pack whose page shows, or null for the list. */
  pack: string | null;
  onPack: (id: string | null) => void;
  /** Ids of packs the open project uses (none outside the editor). */
  used?: ReadonlySet<string>;
}) {
  useStoreRevision();
  const [tab, setTab] = useState("browse");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<string>("all");
  const [category, setCategory] = useState<string>("all");

  const banner = !packStore.configured ? (
    <div className="r-banner" role="status">
      <span className="r-banner__kind">
        <Icon name="info" />
      </span>
      <span>{t("store.notConfigured")}</span>
    </div>
  ) : packStore.offline ? (
    <div className="r-banner r-banner--warning" role="status">
      <span className="r-banner__kind">
        <Icon name="warning" />
      </span>
      <span>{t("store.offline")}</span>
    </div>
  ) : packStore.problem ? (
    <div className="r-banner r-banner--danger" role="alert">
      <span className="r-banner__kind">
        <Icon name="error" />
      </span>
      <span>{t("store.problem", { problem: packStore.problem })}</span>
    </div>
  ) : null;

  if (pack !== null)
    return (
      <div className="r-store">
        {banner}
        <PackPage id={pack} used={used} onBack={() => onPack(null)} />
      </div>
    );

  const all = packStore.packs();
  const categories = [...new Set(all.flatMap(packCategories))].sort();
  const found = searchStore(all, {
    query,
    kind: kind === "all" ? null : (kind as ItemType),
    category: category === "all" ? null : category,
  });

  return (
    <div className="r-store">
      {banner}
      <div className="r-store__bar">
        <Tabs
          label={t("store.tabs")}
          tabs={[
            { id: "browse", label: t("store.tab.browse") },
            { id: "installed", label: t("store.tab.installed") },
          ]}
          value={tab}
          onChange={setTab}
        />
        <span className="r-store__spacer" />
        <span className="r-store__sideload text-small">{t("store.sideload")}</span>
        <StoreActionButton id="store.sideloadFolder" />
        <StoreActionButton id="store.sideloadZip" />
      </div>
      {tab === "browse" ? (
        <>
          <div className="r-store__bar">
            <label className="r-field r-field--sm r-store__search">
              <Icon name="search" />
              <input
                type="search"
                aria-label={t("store.search")}
                placeholder={t("store.searchPlaceholder")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <Select
              size="sm"
              aria-label={t("store.kind")}
              value={kind}
              options={[
                { value: "all", label: t("store.kind.all") },
                ...KINDS.map((k) => ({ value: k, label: kindLabel(k) })),
              ]}
              onChange={setKind}
            />
            <Select
              size="sm"
              aria-label={t("store.category")}
              value={category}
              options={[
                { value: "all", label: t("store.category.all") },
                ...categories.map((c) => ({ value: c, label: categoryLabel(c) })),
              ]}
              onChange={setCategory}
            />
          </div>
          {found.length === 0 ? (
            <p className="r-store__empty text-small" role="status">
              {all.length === 0 ? t("store.empty.store") : t("store.empty")}
            </p>
          ) : (
            <ul className="r-store__grid" aria-label={t("store.title")}>
              {found.map((p) => (
                <PackCard key={p.id} pack={p} used={used.has(p.id)} onOpen={() => onPack(p.id)} />
              ))}
            </ul>
          )}
        </>
      ) : (
        <InstalledList used={used} onOpen={onPack} />
      )}
    </div>
  );
}

/** The state badge of a store pack (with an icon and a word). */
function StateBadge({ id }: { id: string }) {
  const state = packStore.state(id);
  if (state.state === "available") return null;
  const [icon, words]: [IconName, string] =
    state.state === "downloading"
      ? ["download", t("store.state.downloading")]
      : state.state === "included"
        ? ["check", t("store.state.included")]
        : ["check", t("store.state.installedVersion", { version: state.version })];
  return (
    <span className="r-badge" data-state={state.state}>
      <Icon name={icon} />
      {words}
    </span>
  );
}

function Marks({
  unreviewed,
  used,
  yanked,
}: {
  unreviewed?: boolean | undefined;
  used?: boolean | undefined;
  yanked?: CataloguePack | undefined;
}) {
  return (
    <>
      {unreviewed && (
        <span className="r-badge r-badge--warning" title={t("store.unreviewed.why")}>
          <Icon name="unreviewed" />
          {t("store.unreviewed")}
        </span>
      )}
      {used && (
        <span className="r-badge">
          <Icon name="linked" />
          {t("store.used")}
        </span>
      )}
      {yanked && (
        <span
          className="r-badge r-badge--danger"
          title={
            yanked.yankedReason
              ? t("store.yanked.why", { reason: yanked.yankedReason })
              : t("store.yanked.noReason")
          }
        >
          <Icon name="warning" />
          {t("store.yanked")}
        </span>
      )}
    </>
  );
}

const stillOf = (pack: StorePack) => pack.items.find((i) => i.thumbnail)?.thumbnail;

function PackCard({ pack, used, onOpen }: { pack: StorePack; used: boolean; onOpen: () => void }) {
  const still = stillOf(pack);
  return (
    <li className="r-store__card" data-pack={pack.id}>
      <button type="button" className="r-store__open" onClick={onOpen}>
        <span className="r-store__cover">
          {still ? (
            <img src={packStore.url(still)} alt="" loading="lazy" crossOrigin="anonymous" />
          ) : (
            <Icon name="pack" />
          )}
        </span>
        <span className="r-store__name text-body-strong">{pack.latest.name}</span>
        <span className="r-store__meta text-small">
          {pack.latest.author ? t("store.by", { author: pack.latest.author.name }) : pack.id}
        </span>
        <span className="r-store__meta text-small">{pack.kinds.map(kindLabel).join(", ")}</span>
      </button>
      <span className="r-store__marks">
        <StateBadge id={pack.id} />
        <Marks used={used} />
      </span>
    </li>
  );
}

function InstalledList({
  used,
  onOpen,
}: {
  used: ReadonlySet<string>;
  onOpen: (id: string) => void;
}) {
  const installed = packStore.installedPacks();
  if (installed.length === 0)
    return (
      <p className="r-store__empty text-small" role="status">
        {t("store.empty.installed")}
      </p>
    );
  return (
    <ul className="r-store__rows" aria-label={t("store.tab.installed")}>
      {installed.map((p) => (
        <InstalledRow key={`${p.pin.id}@${p.pin.version}`} pack={p} used={used} onOpen={onOpen} />
      ))}
    </ul>
  );
}

function InstalledRow({
  pack,
  used,
  onOpen,
}: {
  pack: InstalledPack;
  used: ReadonlySet<string>;
  onOpen: (id: string) => void;
}) {
  const state = packStore.state(pack.pin.id);
  const update = state.state === "installed" ? state.update : undefined;
  return (
    <li className="r-store__row" data-pack={pack.pin.id}>
      <button
        type="button"
        className="r-store__rowname text-body-strong"
        onClick={() => onOpen(pack.pin.id)}
      >
        {pack.name}
      </button>
      <span className="r-store__meta text-small">
        {pack.pin.version} · {pack.kinds.map(kindLabel).join(", ")}
      </span>
      <span className="r-store__marks">
        <Marks unreviewed={pack.unreviewed} used={used.has(pack.pin.id)} />
      </span>
      <span className="r-store__spacer" />
      {update && (
        <StoreActionButton id="store.update" args={{ id: pack.pin.id }} variant="primary">
          {t("store.state.update", { version: update.version })}
        </StoreActionButton>
      )}
      <StoreActionButton
        id="store.uninstall"
        args={{ id: pack.pin.id }}
        label={t("store.uninstallNamed", { name: pack.name })}
      />
    </li>
  );
}

function PackPage({
  id,
  used,
  onBack,
}: {
  id: string;
  used: ReadonlySet<string>;
  onBack: () => void;
}) {
  const pack = packStore.pack(id);
  const installed = packStore.installedVersions(id);
  const newest = installed.at(-1);
  const state = packStore.state(id);
  const header = (
    <div className="r-store__bar">
      <IconButton icon="chevron-left" label={t("store.back")} size="sm" onClick={onBack} />
    </div>
  );
  if (!pack && !newest)
    return (
      <>
        {header}
        <p className="r-store__empty" role="status">
          {t("store.page.notFound", { id })}
        </p>
      </>
    );
  const info = pack?.latest;
  const name = info?.name ?? newest?.name ?? id;
  const author = info?.author?.name ?? newest?.credit.author;
  const licence = info?.license ?? newest?.credit.license;
  const credit = info?.attribution ?? newest?.credit.attribution;
  const yanked = pack?.versions.find((v) => v.yanked && v.version === newest?.pin.version);
  return (
    <article className="r-store__page" aria-labelledby="store-page-title" data-pack={id}>
      {header}
      <header className="r-store__head">
        <h3 id="store-page-title" className="text-heading">
          {name}
        </h3>
        {author && <p className="r-store__meta">{t("store.by", { author })}</p>}
        <div className="r-store__marks">
          <StateBadge id={id} />
          <Marks unreviewed={newest?.unreviewed} used={used.has(id)} yanked={yanked} />
        </div>
        <div className="r-store__bar">
          {state.state === "available" && pack && (
            <StoreActionButton id="store.install" args={{ id }} variant="primary" />
          )}
          {state.state === "downloading" && (
            <Button size="sm" disabled>
              <Icon name="download" />
              {t("store.state.downloading")}
            </Button>
          )}
          {state.state === "installed" && state.update && (
            <StoreActionButton id="store.update" args={{ id }} variant="primary">
              {t("store.state.update", { version: state.update.version })}
            </StoreActionButton>
          )}
          {state.state === "installed" && <StoreActionButton id="store.uninstall" args={{ id }} />}
        </div>
      </header>
      {info?.description && <p className="r-store__description">{info.description}</p>}
      <dl className="r-store__facts">
        {licence && (
          <>
            <dt>{t("store.page.licence")}</dt>
            <dd>{licence}</dd>
          </>
        )}
        {credit && (
          <>
            <dt>{t("store.page.credit")}</dt>
            <dd>{credit}</dd>
          </>
        )}
        <dt>{t("store.page.version")}</dt>
        <dd className="text-timecode">{info?.version ?? newest?.pin.version}</dd>
        {info && (
          <>
            <dt>{t("store.page.size")}</dt>
            <dd className="text-timecode">{bytes(info.size)}</dd>
          </>
        )}
        {info?.published && (
          <>
            <dt>{t("store.page.published")}</dt>
            <dd className="text-timecode">{info.published}</dd>
          </>
        )}
        <dt>{t("store.page.id")}</dt>
        <dd className="text-timecode">{id}</dd>
      </dl>
      {pack && pack.items.length > 0 && (
        <section aria-labelledby="store-page-items">
          <h4 id="store-page-items" className="r-store__heading text-body-strong">
            {t("store.page.items")}
          </h4>
          <ul className="r-store__items">
            {pack.items.map((item) => (
              <ItemPreview
                key={item.key}
                name={item.name}
                kind={item.kind}
                {...(item.thumbnail ? { still: packStore.url(item.thumbnail) } : {})}
                {...(item.preview ? { preview: packStore.url(item.preview) } : {})}
              />
            ))}
          </ul>
        </section>
      )}
      {pack && (
        <section aria-labelledby="store-page-versions">
          <h4 id="store-page-versions" className="r-store__heading text-body-strong">
            {t("store.page.versions")}
          </h4>
          <ul className="r-store__rows">
            {pack.versions.map((v) => {
              const here = installed.some((i) => i.pin.version === v.version);
              return (
                <li key={v.version} className="r-store__row" data-version={v.version}>
                  <span className="text-timecode">{v.version}</span>
                  {v.published && <span className="r-store__meta text-small">{v.published}</span>}
                  <span className="r-store__meta text-small">{bytes(v.size)}</span>
                  <Marks yanked={v.yanked ? v : undefined} />
                  <span className="r-store__spacer" />
                  {here ? (
                    <span className="r-badge">
                      <Icon name="check" />
                      {t("store.state.installed")}
                    </span>
                  ) : (
                    !v.yanked &&
                    state.state !== "included" && (
                      <StoreActionButton id="store.install" args={{ id, version: v.version }}>
                        {t("store.page.installVersion", { version: v.version })}
                      </StoreActionButton>
                    )
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </article>
  );
}

/** An item's still; pointing at or focusing it plays its preview over the still (fetched once). */
function ItemPreview({
  name,
  kind,
  still,
  preview,
}: {
  name: string;
  kind: string;
  still?: string;
  preview?: string;
}) {
  const [shown, setShown] = useState(false);
  useSyncExternalStore(subscribePreviews, previewsVersion);
  const playing = shown && preview ? previewUrl(preview) : undefined;
  const show = (on: boolean) => {
    setShown(on);
    if (on && preview) void requestPreview(preview);
  };
  return (
    <li
      className="r-store__item"
      tabIndex={preview ? 0 : undefined}
      aria-label={preview ? t("store.page.previewOf", { name }) : undefined}
      onPointerEnter={() => show(true)}
      onPointerLeave={() => show(false)}
      onFocus={() => show(true)}
      onBlur={() => show(false)}
    >
      <span className="r-store__cover">
        {still ? (
          <img src={still} alt="" loading="lazy" crossOrigin="anonymous" />
        ) : (
          <Icon name="effect" />
        )}
        {playing && <video src={playing} autoPlay loop muted playsInline aria-hidden="true" />}
      </span>
      <span className="r-store__name text-small">{name}</span>
      <span className="r-store__meta text-small">{kindLabel(kind)}</span>
    </li>
  );
}

// The browser features dialog (R.3, decision record 0026): each feature that depends on the
// browser, available or not, with what happens instead when it is not; then the codecs this
// browser says it can decode and encode. Opened from Help in the editor and from the home
// screen's banner when something is missing.

import { Button, Dialog, Icon } from "@renderly/ui/react";
import { useEffect, useState } from "react";
import { t } from "../i18n";
import { features, type Feature, type FeatureId } from "./features";
import {
  AUDIO_CODECS,
  measureCapabilities,
  quickCapabilities,
  VIDEO_CODECS,
  type Capabilities,
} from "./measure";

export const FEATURE_NAMES: Record<FeatureId, string> = {
  diskFolders: t("browser.feature.diskFolders"),
  linkFiles: t("browser.feature.linkFiles"),
  chooseSaveLocation: t("browser.feature.chooseSaveLocation"),
  liveChanges: t("browser.feature.liveChanges"),
  videoExport: t("browser.feature.videoExport"),
  soundExport: t("browser.feature.soundExport"),
  speechGpu: t("browser.feature.speechGpu"),
  interfaceScale: t("browser.feature.interfaceScale"),
  fullscreen: t("browser.feature.fullscreen"),
};

const INSTEAD: Record<FeatureId, string> = {
  diskFolders: t("browser.feature.diskFolders.missing"),
  linkFiles: t("browser.feature.linkFiles.missing"),
  chooseSaveLocation: t("browser.feature.chooseSaveLocation.missing"),
  liveChanges: t("browser.feature.liveChanges.missing"),
  videoExport: t("browser.feature.videoExport.missing"),
  soundExport: t("browser.feature.soundExport.missing"),
  speechGpu: t("browser.feature.speechGpu.missing"),
  interfaceScale: t("browser.feature.interfaceScale.missing"),
  fullscreen: t("browser.feature.fullscreen.missing"),
};

declare global {
  interface Window {
    /** Dev builds only: measures this browser (scripts/browser-matrix.mjs reads it). */
    renderlyCapabilities?: () => Promise<Capabilities>;
  }
}
if (import.meta.env.DEV) window.renderlyCapabilities = measureCapabilities;

function Status({ available }: { available: boolean | null }) {
  if (available === null) return <span className="r-badge">{t("browser.checking")}</span>;
  return available ? (
    <span className="r-badge" data-available="">
      <Icon name="check" />
      {t("browser.available")}
    </span>
  ) : (
    <span className="r-badge r-badge--warning" data-missing="">
      <Icon name="warning" />
      {t("browser.missing")}
    </span>
  );
}

function Answer({ value }: { value: unknown }) {
  return value === true ? (
    <>{t("browser.yes")}</>
  ) : value === false ? (
    <span className="browser-features__no">{t("browser.no")}</span>
  ) : (
    <span className="browser-features__no">{t("browser.unknown")}</span>
  );
}

export function BrowserFeaturesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [caps, setCaps] = useState<Capabilities | null>(null);
  useEffect(() => {
    if (!open || caps) return;
    let current = true;
    void measureCapabilities().then((measured) => current && setCaps(measured));
    return () => {
      current = false;
    };
  }, [open, caps]);
  const list: Feature[] = features(caps ?? quickCapabilities());
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("browser.title")}
      wide
      actions={
        <Button variant="primary" onClick={onClose}>
          {t("browser.close")}
        </Button>
      }
    >
      <p className="r-dialog__text">{t("browser.intro")}</p>
      <h3 className="text-body-strong">{t("browser.features")}</h3>
      <ul className="browser-features" aria-label={t("browser.features")}>
        {list.map((feature) => (
          <li key={feature.id} className="browser-features__row" data-feature={feature.id}>
            <span className="browser-features__name">{FEATURE_NAMES[feature.id]}</span>
            <Status available={feature.available} />
            {feature.available === false && (
              <span className="browser-features__instead">{INSTEAD[feature.id]}</span>
            )}
          </li>
        ))}
      </ul>
      <h3 className="text-body-strong">{t("browser.codecs")}</h3>
      {caps ? (
        <table className="browser-features__codecs">
          <thead>
            <tr>
              <th scope="col">{t("browser.codec")}</th>
              <th scope="col">{t("browser.decode")}</th>
              <th scope="col">{t("browser.decode4k")}</th>
              <th scope="col">{t("browser.encode")}</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(VIDEO_CODECS).map(([key, codec]) => (
              <tr key={key}>
                <th scope="row">{codec.name}</th>
                <td>
                  <Answer value={caps[`decode.${key}.1080p`]} />
                </td>
                <td>
                  <Answer value={caps[`decode.${key}.2160p`]} />
                </td>
                <td>
                  <Answer value={caps[`encode.${key}.1080p`]} />
                </td>
              </tr>
            ))}
            {Object.entries(AUDIO_CODECS).map(([key, codec]) => (
              <tr key={key}>
                <th scope="row">{codec.name}</th>
                <td>
                  <Answer value={caps[`decode.${key}`]} />
                </td>
                <td>–</td>
                <td>{codec.encode ? <Answer value={caps[`encode.${key}`]} /> : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="r-dialog__text" role="status">
          {t("browser.codecs.checking")}
        </p>
      )}
    </Dialog>
  );
}

/**
 * The home screen's note when this browser lacks a feature, with a way to the list. Asked once
 * from the quick checks (no waiting); the list itself measures the rest.
 */
export function BrowserFeaturesBanner({ onWhat }: { onWhat: () => void }) {
  const [missing] = useState(() =>
    features(quickCapabilities()).some((f) => f.available === false),
  );
  if (!missing) return null;
  return (
    <div className="r-banner" role="status" data-browser-features="">
      <span className="r-banner__kind">
        <Icon name="info" />
        {t("browser.banner.kind")}
      </span>
      <span>{t("browser.banner.text")}</span>
      <Button size="sm" onClick={onWhat}>
        {t("browser.banner.what")}
      </Button>
    </div>
  );
}

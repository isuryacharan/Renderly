// The proxies' place in the viewer (decision 0048): a toggle beside the quality menu, shown once the
// project has footage large enough to need a proxy, and the suggestion to make them.

import { Icon } from "@renderly/ui/react";
import { useEffect, useState } from "react";
import { ActionButton, ActionTextButton } from "../actions/react";
import { t } from "../i18n";
import { onProjectProxies, type ProjectProxies } from "./proxies";

/** The project's proxies, re-rendering the caller when they change. */
function useProxies(): ProjectProxies | null {
  const [proxies, setProxies] = useState<ProjectProxies | null>(null);
  const [, setRevision] = useState(0);
  useEffect(() => onProjectProxies(setProxies), []);
  useEffect(() => {
    if (!proxies) return;
    const stop = proxies.subscribe(() => setRevision((n) => n + 1));
    return () => void stop();
  }, [proxies]);
  return proxies;
}

/** "Play proxies", only when some footage in the project could have one. */
export function ProxyToggle() {
  const proxies = useProxies();
  if (!proxies || proxies.eligible().length === 0) return null;
  return <ActionButton id="proxies.toggle" />;
}

/** The suggestion, when footage on the timeline is long-GOP or playback lags. */
export function ProxySuggestionBanner() {
  const proxies = useProxies();
  const why = proxies?.suggestion() ?? null;
  if (!why) return null;
  return (
    <div className="r-banner" role="status" data-proxy-suggestion={why}>
      <span className="r-banner__kind">
        <Icon name="proxy" />
        {t("bin.proxy.badge")}
      </span>
      <span>
        {why === "long-gop" ? t("bin.proxy.suggest.longGop") : t("bin.proxy.suggest.lagging")}
      </span>
      <ActionTextButton id="proxies.accept" />
      <ActionTextButton id="proxies.dismiss" />
    </div>
  );
}

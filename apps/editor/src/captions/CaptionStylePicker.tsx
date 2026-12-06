// The caption style picker (S4.8), in the Captions tab: the app's caption styles and those of
// packs this browser has, as tiles. Pointing at (or focusing) a tile shows the caption clip in that
// style through the engine's hover preview (no command, no undo step, never saved or exported);
// a click applies it to the clip (`captions.setStyle`, one undo step); "Apply to all captions"
// gives every caption clip of the sequence the clip's style in one step. The style's base and
// emphasis styles draw in the viewer, so emphasised words show as the style marks them.

import { captionStyleKey, type Clip, type ProjectStore } from "@renderly/core";
import { Icon, useToast } from "@renderly/ui/react";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { ActionButton, useActionsRegistry } from "../actions/react";
import { catalogue } from "../effects/catalogue";
import { t } from "../i18n";
import { itemLibrary } from "../items/library";
import { applyCaptionStyle, captionStyleRefOf, captionStyles } from "./caption-styles";

export function CaptionStylePicker({
  store,
  clip,
  readOnly,
}: {
  store: ProjectStore;
  /** The caption clip the picker shows and changes (the selected page's, else the first). */
  clip: Clip | undefined;
  readOnly: boolean;
}) {
  const actions = useActionsRegistry();
  const toast = useToast();
  const revision = useSyncExternalStore(
    useCallback((listener) => itemLibrary.subscribe(listener), []),
    () => itemLibrary.revision,
  );
  // The catalogue's list arrives once it has loaded: draw again then.
  const ready = useSyncExternalStore(
    useCallback((listener) => {
      let live = true;
      void catalogue.ready.then(() => live && listener());
      return () => (live = false);
    }, []),
    () => catalogue.items().length,
  );
  void revision;
  void ready;
  const tiles = captionStyles.tiles();
  const ref = captionStyleRefOf(clip);
  const current = ref ? captionStyleKey(ref) : null;
  const clipId = clip?.id;

  // The hover preview ends when the pointer leaves, the clip changes, or the picker goes.
  const hovered = useRef<string | null>(null);
  const preview = useCallback(
    (key: string | null) => {
      hovered.current = key;
      const link = actions.ctx.link;
      link?.previewCaptionStyle(key && clipId ? { clip: clipId, key } : null);
    },
    [actions, clipId],
  );
  useEffect(() => () => preview(null), [preview]);

  const apply = async (key: string | null) => {
    if (!clipId) return;
    preview(null);
    const result = await applyCaptionStyle(store, { clips: [clipId] }, key);
    if (!result.ok) toast(result.message, { kind: "danger" });
  };

  const tile = (key: string | null, name: string, description: string, thumbnail?: string) => (
    <li key={key ?? "default"} className="r-library__item">
      <button
        type="button"
        className="r-library__apply"
        aria-pressed={current === key}
        disabled={readOnly || !clipId}
        title={description || name}
        data-style={key ?? "default"}
        onPointerEnter={() => key && preview(key)}
        onPointerLeave={() => preview(null)}
        onFocus={() => key && preview(key)}
        onBlur={() => preview(null)}
        onClick={() => void apply(key)}
      >
        <span className="r-library__thumb">
          {thumbnail ? (
            <img src={thumbnail} alt="" loading="lazy" crossOrigin="anonymous" />
          ) : (
            <Icon name="text" />
          )}
        </span>
        <span className="r-library__name">{name}</span>
      </button>
    </li>
  );

  return (
    <section className="captions__styles" aria-label={t("captions.style.title")}>
      <div className="captions__styles-header">
        <h3 className="text-caption captions__styles-title">{t("captions.style.title")}</h3>
        <ActionButton id="captions.styleAll" />
      </div>
      <ul className="r-library__items captions__style-tiles">
        {tile(null, t("captions.style.default"), t("captions.style.defaultHint"))}
        {tiles.map((s) => tile(s.key, s.name, s.description, s.thumbnail))}
      </ul>
    </section>
  );
}

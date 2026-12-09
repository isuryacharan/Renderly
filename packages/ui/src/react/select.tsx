// Select (docs/design-system/components/select.md): a field that opens a list of options, drawn
// by the design system instead of the browser. The button is a combobox (select-only, as the ARIA
// authoring practices describe it): focus stays on it while the list is open, and the
// highlighted option is its active descendant. The list is a manual popover, so it sits in the
// top layer above panels and dialogs; it closes on Escape, on a choice and when focus leaves.
//
// Keys: Down, Up, Enter, Space or Alt+Down open it; then Up and Down move, Home and End go to
// the ends, Page Up and Page Down jump ten, typing jumps to a matching option, Enter or Space
// chooses, Escape closes without a change, Tab closes and moves on.

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "./icons";
import { place } from "./overlays";
import { moveHighlight, typeahead, TYPEAHEAD_MS } from "./select-keys";
import { cssZoom } from "./zoom";

export interface SelectOption<T extends string | number = string> {
  value: T;
  label: string;
  disabled?: boolean | undefined;
  /** A still of the option (a library item's), shown before its label. */
  thumbnail?: string | undefined;
  /** A short looping video of the option, played over the still while it is highlighted. */
  preview?: string | undefined;
}

export interface SelectProps<T extends string | number = string> {
  /** The chosen value; one no option has (or null) shows `placeholder`. */
  value: T | null;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
  /** For a `<label htmlFor>`; the list's options get ids from it. */
  id?: string | undefined;
  /** Accessible name when no label points at it. */
  "aria-label"?: string | undefined;
  /** Shown when the value is none of the options: "Mixed" for a multi-selection, "Choose…". */
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  /** "sm" inside the inspector and track headers. */
  size?: "sm" | "md";
  className?: string | undefined;
  /**
   * Called with the highlighted option's value while the list is open (by pointer or keys), and
   * with null when it closes: a hover preview of the option, which must change nothing.
   */
  onHighlight?: ((value: T | null) => void) | undefined;
}

export function Select<T extends string | number = string>({
  value,
  options,
  onChange,
  onHighlight,
  id,
  placeholder = "–",
  disabled = false,
  size = "md",
  className,
  ...rest
}: SelectProps<T>) {
  const own = useId();
  const buttonId = id ?? own;
  const listId = `${buttonId}-list`;
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const search = useRef({ text: "", at: 0 });
  const chosen = options.findIndex((o) => o.value === value);
  const current = chosen >= 0 ? options[chosen] : undefined;

  // The hover preview follows the highlighted option, and ends when the list closes.
  const highlighted = open && highlight >= 0 ? (options[highlight]?.value ?? null) : null;
  const onHighlightRef = useRef(onHighlight);
  onHighlightRef.current = onHighlight;
  const reported = useRef<T | null>(null);
  useEffect(() => {
    if (highlighted === reported.current) return;
    reported.current = highlighted;
    onHighlightRef.current?.(highlighted);
  }, [highlighted]);
  useEffect(
    () => () => {
      if (reported.current !== null) onHighlightRef.current?.(null);
    },
    [],
  );

  // Keep the highlighted option in view while moving through a long list.
  useEffect(() => {
    if (!open || highlight < 0) return;
    // Scrolls the list only: scrollIntoView would also scroll the panel under the field.
    const scroller = list.current?.querySelector<HTMLElement>(".r-select__list");
    const option = scroller?.querySelector(`[data-index="${highlight}"]`);
    if (!scroller || !option) return;
    const box = scroller.getBoundingClientRect();
    const at = option.getBoundingClientRect();
    if (at.top < box.top) scroller.scrollTop -= box.top - at.top;
    else if (at.bottom > box.bottom) scroller.scrollTop += at.bottom - box.bottom;
  }, [open, highlight]);

  const show = (at: number) => {
    const el = list.current;
    const anchor = button.current;
    if (!el || !anchor || disabled) return;
    el.style.minWidth = `${anchor.getBoundingClientRect().width / cssZoom(anchor)}px`;
    if (!el.matches(":popover-open")) el.showPopover();
    place(anchor, el);
    setOpen(true);
    setHighlight(at);
  };
  const hide = () => {
    const el = list.current;
    if (el?.matches(":popover-open")) el.hidePopover();
    setOpen(false);
    search.current = { text: "", at: 0 };
  };
  const choose = (index: number) => {
    const option = options[index];
    hide();
    if (option && !option.disabled && option.value !== value) onChange(option.value);
  };
  // The list follows its field when the page or a panel the field is in scrolls (focusing a
  // field half out of view scrolls it in), and closes once the field is out of sight.
  useEffect(() => {
    if (!open) return;
    const follow = (event: Event) => {
      const anchor = button.current;
      const el = list.current;
      if (!anchor || !el) return;
      const target = event.target;
      if (event.type === "scroll" && target instanceof Node && !target.contains(anchor)) return;
      const box = anchor.getBoundingClientRect();
      if (box.bottom < 0 || box.top > innerHeight || box.width === 0) hide();
      else place(anchor, el);
    };
    addEventListener("resize", follow);
    addEventListener("scroll", follow, true);
    return () => {
      removeEventListener("resize", follow);
      removeEventListener("scroll", follow, true);
    };
  });

  const start = chosen >= 0 ? chosen : (moveHighlight(options, -1, "Home") ?? -1);
  const searching = () => performance.now() - search.current.at < TYPEAHEAD_MS;
  const find = (letter: string) => {
    const text = (searching() ? search.current.text : "") + letter;
    search.current = { text, at: performance.now() };
    return typeahead(options, open ? highlight : chosen, text);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const key = event.key;
    if (event.ctrlKey || event.metaKey) return;
    if (!open) {
      if (
        key === "ArrowDown" ||
        key === "ArrowUp" ||
        key === "Enter" ||
        key === " " ||
        key === "Home" ||
        key === "End"
      ) {
        event.preventDefault();
        event.stopPropagation();
        const at =
          key === "Home" || key === "End" ? (moveHighlight(options, start, key) ?? start) : start;
        show(at);
      } else if (key.length === 1 && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        const found = find(key);
        show(found ?? start);
      }
      return;
    }
    if (key === "Tab") {
      hide();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (key === "Escape") hide();
    else if (key === "Enter" || (key === " " && !searching())) choose(highlight);
    else if (key === "ArrowUp" && event.altKey) choose(highlight);
    else {
      const moved = moveHighlight(options, highlight, key);
      if (moved !== null) {
        // Moving by keys starts a new search.
        search.current = { text: "", at: 0 };
        setHighlight(moved);
      } else if (key.length === 1 && !event.altKey) {
        const found = find(key);
        if (found !== null) setHighlight(found);
      }
    }
  };
  const classes = ["r-field", "r-select"];
  if (size === "sm") classes.push("r-field--sm");
  if (disabled) classes.push("r-field--disabled");
  if (className) classes.push(className);
  return (
    <>
      <button
        ref={button}
        id={buttonId}
        type="button"
        role="combobox"
        className={classes.join(" ")}
        aria-label={rest["aria-label"]}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && highlight >= 0 ? `${listId}-${highlight}` : undefined}
        disabled={disabled}
        onClick={() => (open ? hide() : show(start))}
        onKeyDown={onKeyDown}
        onBlur={hide}
      >
        <span className={`r-select__value${current ? "" : " r-select__value--placeholder"}`}>
          {current?.label ?? placeholder}
        </span>
        <Icon name="chevron-down" />
      </button>
      <div
        ref={list}
        id={listId}
        popover="manual"
        className="r-popover r-popover--menu"
        // Choosing with the pointer must not take focus from the field (that would close it).
        onMouseDown={(event) => event.preventDefault()}
      >
        <div className="r-menu r-select__list" role="listbox" aria-labelledby={buttonId}>
          {options.map((option, i) => (
            <div
              key={String(option.value)}
              id={`${listId}-${i}`}
              data-index={i}
              data-value={String(option.value)}
              role="option"
              aria-selected={i === chosen}
              aria-disabled={option.disabled ? true : undefined}
              data-highlighted={i === highlight ? "" : undefined}
              className="r-menu__item"
              onPointerMove={() => !option.disabled && i !== highlight && setHighlight(i)}
              onClick={() => choose(i)}
            >
              {(option.thumbnail || option.preview) && (
                <span className="r-select__media" aria-hidden="true">
                  {option.thumbnail && <img src={option.thumbnail} alt="" />}
                  {option.preview && i === highlight && (
                    <video src={option.preview} autoPlay muted loop playsInline />
                  )}
                </span>
              )}
              {option.label}
              {i === chosen && (
                <span className="r-menu__shortcut">
                  <Icon name="check" />
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

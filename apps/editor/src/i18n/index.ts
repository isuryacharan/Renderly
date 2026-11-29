// Localisation: one typed message catalogue and a `t()` helper. No dependency.
//
// - English is the source catalogue (`en/`), split by area so edits in different panels do not
//   touch the same file. Keys are flat, dotted strings: "home.create", "export.title".
// - A message is a string with `{name}` placeholders, or a plural form `{ one, other }` chosen by
//   the `count` parameter through `Intl.PluralRules` (`{count}` is also substituted).
// - `t()` is typed: the key must exist, and its placeholders must be given.
// - Another locale is a partial catalogue of the same keys; anything it lacks falls back to
//   English. `setLocale()` swaps it in before the app renders (nothing ships but English yet).
// - Action labels are not here: each action's `label` in the registry is its English text, and a
//   locale translates it under the key `action.<id>` (see `actionLabel`).

import { en } from "./en";

export type Plural = { readonly one: string; readonly other: string };
type Catalogue = typeof en;
export type MessageKey = keyof Catalogue;

/** The `{name}` placeholders of a message. */
type Placeholders<S extends string> = S extends `${string}{${infer Name}}${infer Rest}`
  ? Name | Placeholders<Rest>
  : never;
type ParamsOf<M> = M extends Plural
  ? { count: number } & Record<
      Exclude<Placeholders<M["one"] | M["other"]>, "count">,
      string | number
    >
  : M extends string
    ? Record<Placeholders<M>, string | number>
    : never;

/** The arguments `t(key, …)` takes: params only when the message has placeholders or plurals. */
type Args<K extends MessageKey> = [Placeholders<Extract<Catalogue[K], string>>] extends [never]
  ? Catalogue[K] extends Plural
    ? [params: ParamsOf<Catalogue[K]>]
    : []
  : [params: ParamsOf<Catalogue[K]>];

export type Locale = { tag: string; messages: Partial<Record<string, string | Plural>> };

let current: Locale = { tag: "en", messages: {} };
let rules = new Intl.PluralRules("en");

/** Uses `locale` for every message from now on (call before rendering). */
export function setLocale(locale: Locale): void {
  current = locale;
  rules = new Intl.PluralRules(locale.tag);
  document.documentElement.lang = locale.tag;
}

export function localeTag(): string {
  return current.tag;
}

function fill(text: string, params: Record<string, string | number> | undefined): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in params ? String(params[name]) : whole,
  );
}

function resolve(message: string | Plural, params?: Record<string, string | number>): string {
  if (typeof message === "string") return fill(message, params);
  const count = Number(params?.count ?? 0);
  const form = rules.select(count) === "one" ? message.one : message.other;
  return fill(form, params);
}

/** The message `key` in the current locale, with its placeholders filled. */
export function t<K extends MessageKey>(key: K, ...args: Args<K>): string {
  const message = current.messages[key] ?? (en[key] as string | Plural);
  return resolve(message, args[0] as Record<string, string | number> | undefined);
}

/** An action's label: the locale's `action.<id>` if it has one, else the English label. */
export function actionLabel(id: string, english: string): string {
  const message = current.messages[`action.${id}`];
  return message === undefined ? english : resolve(message);
}

/** Every English key (for tests). */
export const englishKeys = Object.keys(en) as MessageKey[];

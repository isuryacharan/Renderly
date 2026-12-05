// Script itemisation (UAX #24, Script property) and emoji presentation (UTS #51), from the
// JavaScript engine's own Unicode property tables (`\p{…}` in regular expressions), so no data
// files ship with the app.

/** ISO 15924 codes looked for, most common first. Others resolve to "Zyyy" (common). */
const SCRIPTS = [
  "Latn",
  "Arab",
  "Cyrl",
  "Hani",
  "Hira",
  "Kana",
  "Hang",
  "Deva",
  "Hebr",
  "Thai",
  "Grek",
  "Taml",
  "Beng",
  "Telu",
  "Knda",
  "Mlym",
  "Gujr",
  "Guru",
  "Orya",
  "Sinh",
  "Mymr",
  "Khmr",
  "Laoo",
  "Tibt",
  "Geor",
  "Armn",
  "Ethi",
  "Syrc",
  "Thaa",
  "Nkoo",
  "Tfng",
  "Mong",
  "Bopo",
  "Cher",
  "Cans",
  "Java",
  "Bali",
  "Sund",
  "Lana",
  "Tavt",
  "Copt",
  "Yiii",
  "Adlm",
  "Olck",
  "Zinh",
] as const;

const tests = SCRIPTS.map((s) => [s, new RegExp(`^\\p{Script=${s}}$`, "u")] as const);
const cache = new Map<number, string>();

/** The Script property of a code point ("Zyyy" common, "Zinh" inherited). */
export function scriptOf(codePoint: number): string {
  if (codePoint < 0x80) {
    if ((codePoint | 0x20) >= 0x61 && (codePoint | 0x20) <= 0x7a) return "Latn";
    return "Zyyy";
  }
  let script = cache.get(codePoint);
  if (script === undefined) {
    const s = String.fromCodePoint(codePoint);
    script = "Zyyy";
    for (const [name, re] of tests)
      if (re.test(s)) {
        script = name;
        break;
      }
    cache.set(codePoint, script);
  }
  return script;
}

/** Scripts whose line breaks need a dictionary (UAX #14 class SA). */
export const DICTIONARY_SCRIPTS = new Set(["Thai", "Laoo", "Khmr", "Mymr", "Lana", "Tavt"]);

const OPEN = "([{‘“«‹「『〈《【（";
const CLOSE = ")]}’”»›」』〉》】）";

/**
 * The resolved script of every UTF-16 unit of `text`: common and inherited characters take the
 * script of the text around them (the preceding script, or the following one at the start), and
 * a closing bracket takes the script of its opening bracket.
 */
export function resolveScripts(text: string): string[] {
  const out = new Array<string>(text.length);
  let current = "";
  const stack: { bracket: number; script: string }[] = [];
  const unresolved: number[] = [];
  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i) as number;
    const size = cp > 0xffff ? 2 : 1;
    let script = scriptOf(cp);
    if (script === "Zinh") script = "Zyyy";
    const ch = String.fromCodePoint(cp);
    const open = OPEN.indexOf(ch);
    const close = CLOSE.indexOf(ch);
    if (script === "Zyyy" && close >= 0) {
      for (let k = stack.length - 1; k >= 0; k--)
        if ((stack[k] as { bracket: number; script: string }).bracket === close) {
          script = (stack[k] as { bracket: number; script: string }).script || "Zyyy";
          stack.length = k;
          break;
        }
    }
    if (script === "Zyyy") {
      if (current) script = current;
      else unresolved.push(i);
    } else {
      if (!current) for (const j of unresolved) fill(out, j, text, script);
      unresolved.length = 0;
      current = script;
    }
    if (open >= 0) stack.push({ bracket: open, script: current });
    out[i] = script;
    if (size === 2) out[i + 1] = script;
    i += size;
  }
  for (const j of unresolved) fill(out, j, text, "Zyyy");
  return out;
}

function fill(out: string[], i: number, text: string, script: string) {
  out[i] = script;
  if ((text.codePointAt(i) as number) > 0xffff) out[i + 1] = script;
}

/** The real scripts (not common or inherited) used in `text`. */
export function scriptsIn(text: string): Set<string> {
  const set = new Set<string>();
  for (const ch of text) {
    const s = scriptOf(ch.codePointAt(0) as number);
    if (s !== "Zyyy" && s !== "Zinh") set.add(s);
  }
  return set;
}

const EMOJI_ANY = /\p{Emoji_Presentation}|️|\p{Regional_Indicator}|⃣|\p{Emoji_Modifier}/u;
const EMOJI_PRESENTATION = /^\p{Emoji_Presentation}/u;
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;

/** Whether `text` may contain a cluster drawn as emoji. */
export function hasEmoji(text: string): boolean {
  return EMOJI_ANY.test(text);
}

/** Whether a grapheme cluster is drawn as emoji (colour) rather than as text. */
export function isEmojiCluster(cluster: string): boolean {
  if (cluster.includes("︎")) return false;
  if (cluster.includes("️") || cluster.includes("⃣")) return true;
  if (EMOJI_PRESENTATION.test(cluster)) return true;
  if (/\p{Regional_Indicator}/u.test(cluster)) return true;
  if (/\p{Emoji_Modifier}/u.test(cluster) && PICTOGRAPHIC.test(cluster)) return true;
  return cluster.includes("‍") && PICTOGRAPHIC.test(cluster);
}

/** Default-ignorable characters that need no glyph of their own when choosing a font. */
export function isIgnorable(cp: number): boolean {
  return (
    cp === 0x200c ||
    cp === 0x200d ||
    cp === 0x200b ||
    cp === 0x2060 ||
    cp === 0xfeff ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef) ||
    (cp >= 0x200e && cp <= 0x200f) ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069) ||
    (cp >= 0xe0020 && cp <= 0xe007f)
  );
}

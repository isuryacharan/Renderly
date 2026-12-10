// Field paths: how the keyframe commands and `component.setMany` reach a value inside a
// component. A path is field names and list indices joined by dots: "opacity" (a plain field, as
// before), "style.size", "style.strokes.0.width". Keys sit on the component under the whole path.

//
// Paths can come from a project file (the text component's `keys`) and from command payloads, so
// they are untrusted: a path only ever walks a value's own fields, and the names that reach an
// object's prototype ("__proto__", "constructor", "prototype") lead nowhere. Without that, a key
// named "style.__proto__.x" in a shared project wrote into `Object.prototype` of every page and
// worker that drew the text (docs/release/security-review.md, finding H1).

type Container = Record<string, unknown> | unknown[];

const isContainer = (value: unknown): value is Container =>
  typeof value === "object" && value !== null;

/** Names a path may never use: they reach an object's prototype instead of its data. */
const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

/** Whether a path's parts are all names it may use. */
export const safePath = (path: string): boolean =>
  pathParts(path).every((part) => part !== "" && !FORBIDDEN.has(part));

/** The parts of a path; a path is never empty and has no empty part. */
export function pathParts(path: string): string[] {
  return path.split(".");
}

/** The container holding the path's last part, and that part; null when the path leads nowhere. */
function parentOf(root: unknown, path: string): { parent: Container; last: string } | null {
  if (!safePath(path)) return null;
  const parts = pathParts(path);
  let node: unknown = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i] as string;
    if (!isContainer(node) || !Object.prototype.hasOwnProperty.call(node, part)) return null;
    node = (node as Record<string, unknown>)[part];
  }
  const last = parts[parts.length - 1] as string;
  if (!isContainer(node) || last === "") return null;
  if (Array.isArray(node) && !/^\d+$/.test(last)) return null;
  return { parent: node, last };
}

/** True when the path names a value that is there (own fields and list elements only). */
export function hasPath(root: unknown, path: string): boolean {
  const found = parentOf(root, path);
  return (
    found !== null &&
    Object.prototype.hasOwnProperty.call(found.parent, found.last) &&
    (found.parent as Record<string, unknown>)[found.last] !== undefined
  );
}

/** The value at a path, or undefined. */
export function getPath(root: unknown, path: string): unknown {
  const found = parentOf(root, path);
  if (!found || !Object.prototype.hasOwnProperty.call(found.parent, found.last)) return undefined;
  return (found.parent as Record<string, unknown>)[found.last];
}

/** Sets the value at a path whose container exists; false (and nothing changed) otherwise. */
export function setPath(root: unknown, path: string, value: unknown): boolean {
  const found = parentOf(root, path);
  if (!found) return false;
  (found.parent as Record<string, unknown>)[found.last] = value;
  return true;
}

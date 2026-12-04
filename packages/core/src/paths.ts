// Field paths: how the keyframe commands and `component.setMany` reach a value inside a
// component. A path is field names and list indices joined by dots: "opacity" (a plain field, as
// before), "style.size", "style.strokes.0.width". Keys sit on the component under the whole path.

type Container = Record<string, unknown> | unknown[];

const isContainer = (value: unknown): value is Container =>
  typeof value === "object" && value !== null;

/** The parts of a path; a path is never empty and has no empty part. */
export function pathParts(path: string): string[] {
  return path.split(".");
}

/** The container holding the path's last part, and that part; null when the path leads nowhere. */
function parentOf(root: unknown, path: string): { parent: Container; last: string } | null {
  const parts = pathParts(path);
  let node: unknown = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i] as string;
    if (!isContainer(node) || !(part in node)) return null;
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

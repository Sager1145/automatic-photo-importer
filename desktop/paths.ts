/** Pure path-string helpers shared by the main process and the renderer: one implementation of
 * containment, naming and drive labels, with no node:path (the window has none) and no Electron.
 * Both separators are understood; segments are compared after resolving `.` and `..` lexically.
 * Windows-style paths (backslashes or a drive prefix) compare case-insensitively, POSIX ones exactly. */

interface Split { parts: string[]; absolute: boolean; win: boolean; }

function splitPath(value: string): Split {
  const win = value.includes('\\') || /^[a-zA-Z]:/.test(value);
  const absolute = value.startsWith('/') || value.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(value);
  const parts: string[] = [];
  for (const part of value.split(/[\\/]+/)) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length && parts.at(-1) !== '..') parts.pop();
      else if (!absolute) parts.push('..');
      continue;
    }
    parts.push(part);
  }
  return { parts, absolute, win };
}

const equal = (a: string, b: string, win: boolean) => win ? a.toLowerCase() === b.toLowerCase() : a === b;

/** `child` is `root` itself or inside it. Absolute and relative paths never contain each other;
 * an empty root contains every relative path that does not climb out of it. */
export function within(child: string, root: string): boolean {
  const c = splitPath(child), r = splitPath(root);
  if (c.absolute !== r.absolute) return false;
  if (!r.parts.length) return c.parts[0] !== '..';
  if (c.parts.length < r.parts.length) return false;
  const win = c.win || r.win;
  return r.parts.every((part, index) => equal(part, c.parts[index]!, win));
}

/** The last non-empty part of a path (the path itself when it has none). */
export const basename = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** The folder holding `path`, in the separator style the path itself uses. */
export function parentOf(path: string): string {
  const parts = path.split(/[\\/]/);
  parts.pop();
  return parts.join(path.includes('\\') ? '\\' : '/');
}

/** "/Volumes/A006/photobackup" → "A006"; anything else keeps its fallback, or its last segment when none is given. */
export function driveName(location: string, fallback?: string): string {
  const parts = location.split(/[\\/]+/).filter(Boolean);
  if (parts[0] === 'Volumes' && parts[1]) return parts[1];
  return fallback ?? parts.at(-1) ?? location;
}

/** The nearest folder holding both `first` and `second` (their parent folders' common prefix):
 * "/" when only the root is common to two absolute paths, undefined when they share no folder. */
export function commonParent(first: string, second: string): string | undefined {
  const a = splitPath(first), b = splitPath(second);
  if (a.absolute !== b.absolute) return undefined;
  const da = a.parts.slice(0, -1), db = b.parts.slice(0, -1), win = a.win || b.win;
  let shared = 0;
  while (shared < da.length && shared < db.length && equal(da[shared]!, db[shared]!, win)) shared++;
  if (!shared) return a.absolute ? '/' : undefined;
  const joined = da.slice(0, shared).join('/');
  return a.absolute ? `/${joined}` : joined;
}

// Pure parsing of `git worktree list --porcelain` and POSIX-style path normalization.
// No Node, React Native, or relative imports.

export interface WorktreeEntry {
  path: string;
  head: string | null;
  /** Full ref such as `refs/heads/main`, or null when detached or bare. */
  branch: string | null;
  bare: boolean;
  detached: boolean;
}

/**
 * Normalizes an absolute path string for use as a map key: collapses repeated slashes, resolves
 * `.` and `..` segments, and removes a trailing slash. Windows drive paths keep their drive and use `/`.
 * Relative input is returned with the same cleanup but stays relative.
 */
export function normalizePath(path: string): string {
  if (!path) return path;
  let value = path;
  let prefix = "";
  const drive = /^([A-Za-z]:)[\\/]/.exec(value);
  if (drive) {
    prefix = drive[1].toUpperCase();
    value = value.slice(2).replace(/\\/g, "/");
  }
  const absolute = value.startsWith("/");
  const out: string[] = [];
  for (const segment of value.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (!absolute) out.push("..");
      continue;
    }
    out.push(segment);
  }
  const body = out.join("/");
  if (absolute) return `${prefix}/${body}`;
  return body === "" ? "." : body;
}

/** Parses `git worktree list --porcelain`. The first entry is the main worktree. */
export function parseWorktreeList(text: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\0+$/, "");
    if (line === "") {
      if (current) entries.push(current);
      current = null;
      continue;
    }
    if (line.startsWith("worktree ")) {
      if (current) entries.push(current);
      current = { path: line.slice("worktree ".length), head: null, branch: null, bare: false, detached: false };
      continue;
    }
    if (!current) continue;
    if (line.startsWith("HEAD ")) current.head = line.slice("HEAD ".length);
    else if (line.startsWith("branch ")) current.branch = line.slice("branch ".length);
    else if (line === "bare") current.bare = true;
    else if (line === "detached") current.detached = true;
  }
  if (current) entries.push(current);
  return entries;
}

/** `refs/heads/feat/x` becomes `feat/x`. Other refs are returned unchanged. */
export function shortBranchName(ref: string | null): string | null {
  if (!ref) return null;
  return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
}

export interface SourceCheckoutResolution {
  sourceCheckout: string;
  worktree: WorktreeEntry;
}

/**
 * Finds the main checkout to copy from for the linked worktree at `directory`. Returns null when
 * `directory` is the main checkout itself, is not listed, or the main checkout is bare (it has no
 * working files to copy). `directory` can be any of several spellings of the same path, such as the
 * path as given and its real path.
 */
export function resolveSourceCheckout(
  porcelain: string,
  directory: string | readonly string[],
): SourceCheckoutResolution | null {
  const entries = parseWorktreeList(porcelain);
  if (entries.length < 2) return null;
  const main = entries[0];
  const wanted = new Set((typeof directory === "string" ? [directory] : directory).map(normalizePath));
  if (wanted.has(normalizePath(main.path))) return null;
  const match = entries.slice(1).find((entry) => wanted.has(normalizePath(entry.path)));
  if (!match || main.bare) return null;
  return { sourceCheckout: main.path, worktree: match };
}

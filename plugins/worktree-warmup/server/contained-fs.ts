// Opens files below a root directory without following a symlink in any path component, so a
// directory swapped for a symlink between a check and the open cannot redirect the read or write
// outside the root. `root` must be a canonical real path (no symlinks in it).
//
// Strategies:
// - macOS: O_NOFOLLOW_ANY makes the kernel refuse a symlink in any component atomically (ELOOP).
//   It must be used without O_NOFOLLOW: macOS rejects the combination with EINVAL.
// - Linux: each directory is opened with O_DIRECTORY | O_NOFOLLOW and the next component is
//   reached through /proc/self/fd/<fd>/<name>, so every step is anchored to an already opened,
//   verified directory.
//   Node has no mkdirat on macOS, so a missing parent can be created only when it sits directly
//   in the root: `mkdir(root/name)` has no intermediate component to follow, and mkdir never follows
//   a symlink in its final component. Deeper missing parents are refused, never created by path.
// - Elsewhere: root-level files are opened with O_NOFOLLOW, which guards the only component below
//   the root. Nested writes are refused before any open or mkdir, because an intermediate
//   directory could be swapped. Nested reads are opened with O_NOFOLLOW and then verified: the
//   parent's real path must be inside the root and the handle must be the file at the path.
import { constants, existsSync } from "node:fs";
import { lstat, mkdir, open, realpath, unlink, type FileHandle } from "node:fs/promises";
import { dirname, join, sep } from "node:path";

/** `O_NOFOLLOW_ANY` from macOS `<sys/fcntl.h>`. Node does not export it. */
export const O_NOFOLLOW_ANY_DARWIN = 0x20000000;
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const DIRECTORY = constants.O_DIRECTORY ?? 0;

export type ContainmentStrategy = "nofollow-any" | "proc-fd" | "verify";

export function defaultStrategy(): ContainmentStrategy {
  if (process.platform === "darwin") return "nofollow-any";
  if (process.platform === "linux" && existsSync("/proc/self/fd")) return "proc-fd";
  return "verify";
}

export type ContainmentKind = "symlink" | "escape" | "not-directory" | "missing-parent" | "unsupported";

export const MISSING_PARENT_MESSAGE = "Parent directory does not exist in the worktree";
export const NESTED_WRITE_MESSAGE = "Nested file writes require platform ancestor containment";

const WRITE_FLAGS = constants.O_CREAT | constants.O_WRONLY | constants.O_RDWR;

export class ContainmentError extends Error {
  readonly kind: ContainmentKind;
  constructor(kind: ContainmentKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export function isInside(root: string, candidate: string): boolean {
  if (candidate === root) return true;
  const prefix = root.endsWith(sep) ? root : root + sep;
  return candidate.startsWith(prefix);
}

function errnoCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

/** Turns symlink and directory errors from open or mkdir into ContainmentError; rethrows the rest. */
function rethrow(error: unknown): never {
  const code = errnoCode(error);
  if (code === "ELOOP" || code === "EMLINK") throw new ContainmentError("symlink", "Path contains a symlink");
  if (code === "ENOTDIR") throw new ContainmentError("not-directory", "A parent path is not a directory");
  throw error;
}

export interface ContainedOptions {
  /** Creation mode when `flags` include O_CREAT. */
  mode?: number;
  /** Create missing parent directories inside the root. */
  createParents?: boolean;
  strategy?: ContainmentStrategy;
}

/** Runs `use` with the parent directory opened through anchored, non-following steps (Linux). */
async function withAnchoredParent<T>(
  root: string,
  parents: readonly string[],
  createParents: boolean,
  use: (directory: string) => Promise<T>,
): Promise<T> {
  const handles: FileHandle[] = [];
  try {
    let current = await open(root, constants.O_RDONLY | DIRECTORY).catch(rethrow);
    handles.push(current);
    for (const segment of parents) {
      const next = `/proc/self/fd/${current.fd}/${segment}`;
      if (createParents) {
        await mkdir(next).catch((error) => {
          if (errnoCode(error) !== "EEXIST") rethrow(error);
        });
      }
      current = await open(next, constants.O_RDONLY | DIRECTORY | NOFOLLOW).catch(rethrow);
      handles.push(current);
    }
    return await use(`/proc/self/fd/${current.fd}`);
  } finally {
    await Promise.allSettled(handles.map((handle) => handle.close()));
  }
}

/**
 * Creates `root/name`, a directory directly inside the canonical root. There is no intermediate
 * component to follow, and mkdir does not follow a symlink in its final component (EEXIST).
 */
async function createTopLevelDirectory(root: string, name: string): Promise<void> {
  const path = join(root, name);
  await mkdir(path).catch((error) => {
    if (errnoCode(error) !== "EEXIST") rethrow(error);
  });
  const info = await lstat(path);
  if (info.isSymbolicLink()) throw new ContainmentError("symlink", "Path contains a symlink");
  if (!info.isDirectory()) throw new ContainmentError("not-directory", "A parent path is not a directory");
}

/** Confirms an already opened handle is the file at `path`, below a parent that is inside `root`. */
async function verifyOpened(root: string, path: string, handle: FileHandle): Promise<void> {
  const [opened, atPath, parent] = await Promise.all([handle.stat(), lstat(path), realpath(dirname(path))]);
  if (atPath.isSymbolicLink()) throw new ContainmentError("symlink", "Path contains a symlink");
  if (!isInside(root, parent) || opened.dev !== atPath.dev || opened.ino !== atPath.ino) {
    throw new ContainmentError("escape", "Path leaves the root");
  }
}

/**
 * Opens `root/segments` without following symlinks below `root`. Throws ContainmentError for a
 * symlink, escape, or non-directory parent, and the usual errno errors (such as EEXIST) otherwise.
 */
export async function openContained(
  root: string,
  segments: readonly string[],
  flags: number,
  options: ContainedOptions = {},
): Promise<FileHandle> {
  if (segments.length === 0) throw new ContainmentError("escape", "Path names the root itself");
  const strategy = options.strategy ?? defaultStrategy();
  const parents = segments.slice(0, -1);
  const name = segments[segments.length - 1];
  const createParents = options.createParents === true;

  if (strategy === "proc-fd") {
    return withAnchoredParent(root, parents, createParents, (directory) =>
      open(`${directory}/${name}`, flags | NOFOLLOW, options.mode).catch(rethrow),
    );
  }

  const path = join(root, ...segments);
  if (strategy === "nofollow-any") {
    const openPath = () => open(path, flags | O_NOFOLLOW_ANY_DARWIN, options.mode);
    try {
      // Parents usually exist already (tracked directories), so this is normally the only call.
      return await openPath();
    } catch (error) {
      if (errnoCode(error) !== "ENOENT" || !createParents || parents.length === 0) rethrow(error);
    }
    if (parents.length > 1) throw new ContainmentError("missing-parent", MISSING_PARENT_MESSAGE);
    await createTopLevelDirectory(root, parents[0]);
    return openPath().catch(rethrow);
  }

  // Fallback strategy: refuse nested writes before touching the file system.
  if (parents.length > 0 && (flags & WRITE_FLAGS) !== 0) {
    throw new ContainmentError("unsupported", NESTED_WRITE_MESSAGE);
  }
  const handle = await open(path, flags | NOFOLLOW, options.mode).catch(rethrow);
  try {
    await verifyOpened(root, path, handle);
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
  return handle;
}

/** Removes `root/segments` only when it is still the file identified by `expected`. Never throws. */
export async function unlinkContained(
  root: string,
  segments: readonly string[],
  expected: { dev: number; ino: number },
  strategy: ContainmentStrategy = defaultStrategy(),
): Promise<void> {
  const parents = segments.slice(0, -1);
  const name = segments[segments.length - 1];
  try {
    if (strategy === "proc-fd") {
      await withAnchoredParent(root, parents, false, async (directory) => {
        const info = await lstat(`${directory}/${name}`);
        if (info.dev === expected.dev && info.ino === expected.ino) await unlink(`${directory}/${name}`);
      });
      return;
    }
    const path = join(root, ...segments);
    const [info, parent] = await Promise.all([lstat(path), realpath(dirname(path))]);
    if (isInside(root, parent) && info.dev === expected.dev && info.ino === expected.ino) await unlink(path);
  } catch {
    // Best effort cleanup of a partial file.
  }
}

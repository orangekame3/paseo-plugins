// Copies ignored local files (such as .env) from a source checkout into a new worktree.
//
// Safety rules:
// - Only paths named by validated relative patterns are read. `.git` is never read or written.
// - Glob patterns scan exactly one directory: the pattern's parent. Nothing is walked recursively.
// - Symlinks are never followed: symlinked files are skipped, and a symlinked parent directory on
//   either side stops that file. Real paths are checked to stay inside each root as a second guard.
// - Every read and write goes through `openContained`, which refuses a symlink in ANY path component
//   below the canonical root at open time (O_NOFOLLOW_ANY on macOS, fd-anchored traversal on Linux).
//   A file or parent directory swapped for a symlink between the checks and the open is refused,
//   not followed. See contained-fs.ts.
// - Without overwrite, the destination is created with O_EXCL, so an existing file is never replaced.
//   With overwrite, the existing regular file is opened through the same contained open, checked to
//   be a regular file with a single link, then truncated and rewritten. No rename is involved.
// - Opens use O_NONBLOCK so a file swapped for a FIFO cannot hang the copy.
import { constants } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { CopiedFile, CopyError, SkippedFile } from "../shared/contracts";
import { isExcluded, matchSegment, validatePattern } from "../shared/patterns";
import { ContainmentError, isInside, openContained, unlinkContained, type ContainmentStrategy } from "./contained-fs";

export const DEFAULT_MAX_FILES = 50;

export const SKIP_REASONS = {
  symlink: "Symlinks are skipped for safety",
  exists: "Already exists",
  excluded: "Excluded by pattern",
  notFile: "Not a regular file",
  limit: "File limit reached",
  sourceEscape: "Source path leaves the source checkout",
  destinationEscape: "Destination path leaves the worktree",
  destinationSymlink: "Destination path contains a symlink",
  destinationNotFile: "Destination exists and is not a regular file",
  destinationHardLink: "Destination has other hard links",
  destinationParent: "A parent path in the worktree is not a directory",
} as const;

export interface CopyFilesOptions {
  sourceCheckout: string;
  worktreePath: string;
  patterns: readonly string[];
  excludePatterns?: readonly string[];
  overwriteExisting?: boolean;
  maxFileBytes: number;
  maxFiles?: number;
  signal?: AbortSignal;
  /** Overrides the platform's containment strategy. For tests. */
  strategy?: ContainmentStrategy;
}

export interface CopyFilesResult {
  copied: CopiedFile[];
  skipped: SkippedFile[];
  errors: CopyError[];
  cancelled: boolean;
}

const NONBLOCK = constants.O_NONBLOCK ?? 0;

class Skip extends Error {}

function errorMessage(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  const message = error instanceof Error ? error.message : String(error);
  return code && !message.includes(code) ? `${code}: ${message}` : message;
}

function errnoCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

async function lstatOrNull(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (errnoCode(error) === "ENOENT" || errnoCode(error) === "ENOTDIR") return null;
    throw error;
  }
}

/**
 * Checks that every directory between `root` and the file is a real directory, not a symlink.
 * Returns "missing" when one does not exist, so missing optional files stay quiet.
 */
async function checkSourceParents(root: string, parents: readonly string[]): Promise<"ok" | "missing"> {
  let current = root;
  for (const segment of parents) {
    current = join(current, segment);
    const info = await lstatOrNull(current);
    if (!info) return "missing";
    if (info.isSymbolicLink()) throw new Skip(SKIP_REASONS.symlink);
    if (!info.isDirectory()) return "missing";
  }
  const real = await realpath(current);
  if (!isInside(root, real)) throw new Skip(SKIP_REASONS.sourceEscape);
  return "ok";
}

const SOURCE_CONTAINMENT: Record<string, string> = {
  symlink: SKIP_REASONS.symlink,
  escape: SKIP_REASONS.sourceEscape,
  "not-directory": SKIP_REASONS.notFile,
};
const DESTINATION_CONTAINMENT: Record<string, string> = {
  symlink: SKIP_REASONS.destinationSymlink,
  escape: SKIP_REASONS.destinationEscape,
  "not-directory": SKIP_REASONS.destinationParent,
};

async function readSourceFile(
  root: string,
  segments: readonly string[],
  maxBytes: number,
  maxKbLabel: string,
  strategy: ContainmentStrategy | undefined,
) {
  let handle;
  try {
    handle = await openContained(root, segments, constants.O_RDONLY | NONBLOCK, { strategy });
  } catch (error) {
    if (error instanceof ContainmentError) throw new Skip(SOURCE_CONTAINMENT[error.kind] ?? error.message);
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Skip(SKIP_REASONS.notFile);
    if (info.size > maxBytes) throw new Skip(`Larger than the ${maxKbLabel} limit`);
    const data = await handle.readFile();
    if (data.length > maxBytes) throw new Skip(`Larger than the ${maxKbLabel} limit`);
    return { data, mode: info.mode & 0o777 };
  } finally {
    await handle.close();
  }
}

async function writeDestinationFile(
  root: string,
  segments: readonly string[],
  data: Buffer,
  mode: number,
  overwrite: boolean,
  strategy: ContainmentStrategy | undefined,
): Promise<void> {
  const base = constants.O_WRONLY | constants.O_CREAT | NONBLOCK;
  let handle;
  try {
    handle = await openContained(root, segments, overwrite ? base : base | constants.O_EXCL, {
      mode,
      createParents: true,
      strategy,
    });
  } catch (error) {
    if (error instanceof ContainmentError) throw new Skip(DESTINATION_CONTAINMENT[error.kind] ?? error.message);
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "EEXIST") throw new Skip(SKIP_REASONS.exists);
    if (code === "EISDIR") throw new Skip(SKIP_REASONS.destinationNotFile);
    throw error;
  }
  let identity: { dev: number; ino: number } | null = null;
  let written = false;
  try {
    const info = await handle.stat();
    identity = { dev: info.dev, ino: info.ino };
    if (!info.isFile()) throw new Skip(SKIP_REASONS.destinationNotFile);
    // Truncating a file with other links would change it wherever else it is linked.
    if (overwrite && info.nlink > 1) throw new Skip(SKIP_REASONS.destinationHardLink);
    if (overwrite) await handle.truncate(0);
    for (let offset = 0; offset < data.length; ) {
      const { bytesWritten } = await handle.write(data, offset, data.length - offset, offset);
      offset += bytesWritten;
    }
    // The umask can narrow the creation mode; set it exactly.
    await handle.chmod(mode);
    written = true;
  } finally {
    await handle.close();
    // Only a file this call created is removed, and only if it is still the same file.
    if (!written && !overwrite && identity) await unlinkContained(root, segments, identity, strategy);
  }
}

interface Candidate {
  /** Relative path with `/` separators. */
  path: string;
  segments: string[];
}

/** Expands one validated pattern into candidates. Globs list only their parent directory. */
async function expandPattern(
  sourceRoot: string,
  segments: string[],
  hasWildcard: boolean,
): Promise<{ candidates: Candidate[]; skipped: SkippedFile[] }> {
  if (!hasWildcard) return { candidates: [{ path: segments.join("/"), segments }], skipped: [] };
  const parents = segments.slice(0, -1);
  const glob = segments[segments.length - 1];
  try {
    if ((await checkSourceParents(sourceRoot, parents)) === "missing") return { candidates: [], skipped: [] };
  } catch (error) {
    if (error instanceof Skip) return { candidates: [], skipped: [{ path: segments.join("/"), reason: error.message }] };
    throw error;
  }
  const entries = await readdir(join(sourceRoot, ...parents), { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.name.toLowerCase() !== ".git" && !entry.isDirectory() && matchSegment(glob, entry.name))
    .map((entry) => entry.name)
    .sort();
  return { candidates: names.map((name) => ({ path: [...parents, name].join("/"), segments: [...parents, name] })), skipped: [] };
}

export async function copyLocalFiles(options: CopyFilesOptions): Promise<CopyFilesResult> {
  const result: CopyFilesResult = { copied: [], skipped: [], errors: [], cancelled: false };
  const maxFiles = Math.max(0, options.maxFiles ?? DEFAULT_MAX_FILES);
  const maxKbLabel = `${Math.round(options.maxFileBytes / 1024)} KB`;
  const excludes = options.excludePatterns ?? [];

  let sourceRoot: string;
  let destinationRoot: string;
  try {
    sourceRoot = await realpath(options.sourceCheckout);
  } catch (error) {
    result.errors.push({ path: options.sourceCheckout, message: `Source checkout is not readable: ${errorMessage(error)}` });
    return result;
  }
  try {
    destinationRoot = await realpath(options.worktreePath);
  } catch (error) {
    result.errors.push({ path: options.worktreePath, message: `Worktree is not readable: ${errorMessage(error)}` });
    return result;
  }
  if (sourceRoot === destinationRoot) {
    result.errors.push({ path: options.worktreePath, message: "The source checkout and the worktree are the same directory" });
    return result;
  }

  const seen = new Set<string>();
  const candidates: Candidate[] = [];
  for (const pattern of options.patterns) {
    const validation = validatePattern(pattern);
    if (!validation.ok) {
      result.errors.push({ path: pattern, message: `Invalid pattern: ${validation.error}` });
      continue;
    }
    try {
      const expanded = await expandPattern(sourceRoot, validation.segments, validation.hasWildcard);
      result.skipped.push(...expanded.skipped);
      for (const candidate of expanded.candidates) {
        if (seen.has(candidate.path)) continue;
        seen.add(candidate.path);
        candidates.push(candidate);
      }
    } catch (error) {
      result.errors.push({ path: pattern, message: errorMessage(error) });
    }
  }

  for (const candidate of candidates) {
    if (options.signal?.aborted) {
      result.cancelled = true;
      break;
    }
    const { path } = candidate;
    if (isExcluded(path, excludes)) {
      result.skipped.push({ path, reason: SKIP_REASONS.excluded });
      continue;
    }
    try {
      const parents = candidate.segments.slice(0, -1);
      if ((await checkSourceParents(sourceRoot, parents)) === "missing") continue;
      const sourcePath = join(sourceRoot, ...candidate.segments);
      const sourceInfo = await lstatOrNull(sourcePath);
      // Missing optional files are not worth reporting: most defaults do not exist in most repos.
      if (!sourceInfo) continue;
      if (sourceInfo.isSymbolicLink()) throw new Skip(SKIP_REASONS.symlink);
      if (!sourceInfo.isFile()) throw new Skip(SKIP_REASONS.notFile);
      if (sourceInfo.size > options.maxFileBytes) throw new Skip(`Larger than the ${maxKbLabel} limit`);

      const destinationPath = join(destinationRoot, ...candidate.segments);
      // Check before creating directories so a skipped file leaves no trace.
      const existing = await lstatOrNull(destinationPath);
      if (existing) {
        if (existing.isSymbolicLink()) throw new Skip(SKIP_REASONS.destinationSymlink);
        if (!existing.isFile()) throw new Skip(SKIP_REASONS.destinationNotFile);
        if (!options.overwriteExisting) throw new Skip(SKIP_REASONS.exists);
      }
      if (result.copied.length >= maxFiles) throw new Skip(`${SKIP_REASONS.limit} (${maxFiles} per run)`);

      const { data, mode } = await readSourceFile(
        sourceRoot,
        candidate.segments,
        options.maxFileBytes,
        maxKbLabel,
        options.strategy,
      );
      await writeDestinationFile(
        destinationRoot,
        candidate.segments,
        data,
        mode,
        options.overwriteExisting === true,
        options.strategy,
      );
      result.copied.push({ path, bytes: data.length });
    } catch (error) {
      if (error instanceof Skip) result.skipped.push({ path, reason: error.message });
      else result.errors.push({ path, message: errorMessage(error) });
    }
  }
  return result;
}

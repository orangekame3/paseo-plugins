// Real dependencies for the coordinator: file copier, shell, git, and repo inspection.
import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { OUTPUT_TAIL_MAX_CHARS } from "../shared/contracts";
import { SETUP_DETECTION_FILES, truncateOutputTail } from "../shared/detect-setup";
import { normalizePath, resolveSourceCheckout, shortBranchName } from "../shared/git-worktree";
import type { WarmupRecord } from "../shared/contracts";
import { copyLocalFiles } from "./copy-files";
import { createWarmupCoordinator, type WarmupRequest } from "./coordinator";
import { runShellCommand } from "./exec";

const GIT_TIMEOUT_MS = 15_000;

interface GitResult {
  ok: boolean;
  stdout: string;
}

function git(cwd: string, args: string[], signal?: AbortSignal): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, signal, windowsHide: true },
      (error, stdout) => resolve({ ok: !error, stdout: typeof stdout === "string" ? stdout : String(stdout ?? "") }),
    );
  });
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Lockfiles and manifests present in the worktree root. Never throws. */
export async function inspectRoot(path: string): Promise<ReadonlySet<string>> {
  const present = await Promise.all(SETUP_DETECTION_FILES.map(async (name) => [name, await isFile(join(path, name))] as const));
  return new Set(present.filter(([, exists]) => exists).map(([name]) => name));
}

export interface WorktreeLocation {
  /** Top level of the checkout that contains `cwd`. */
  worktreePath: string;
  /** Main checkout when `cwd` is inside a linked worktree, else null. */
  sourceCheckout: string | null;
  branch: string | null;
}

/** Finds the checkout containing `cwd` and, for a linked worktree, its main checkout. Null outside git. */
export async function locateWorktree(cwd: string, signal?: AbortSignal): Promise<WorktreeLocation | null> {
  const top = await git(cwd, ["rev-parse", "--show-toplevel"], signal);
  if (!top.ok) return null;
  const worktreePath = top.stdout.trim();
  if (!worktreePath) return null;
  const list = await git(worktreePath, ["worktree", "list", "--porcelain"], signal);
  if (!list.ok) return { worktreePath, sourceCheckout: null, branch: null };
  let real = worktreePath;
  try {
    real = await realpath(worktreePath);
  } catch {
    // Keep the path git printed.
  }
  const resolution = resolveSourceCheckout(list.stdout, [worktreePath, real, cwd]);
  return {
    worktreePath,
    sourceCheckout: resolution?.sourceCheckout ?? null,
    branch: shortBranchName(resolution?.worktree.branch ?? null),
  };
}

/**
 * The one spelling of a path used as a key everywhere: its real path when it exists, otherwise the
 * resolved absolute path. Trailing slashes, `.` and `..` segments, and symlinked parents all collapse,
 * so `/tmp/x/`, `/private/tmp/x`, and a symlink to it name the same worktree.
 */
export async function canonicalPath(path: string): Promise<string> {
  const resolved = resolve(path);
  try {
    return normalizePath(await realpath(resolved));
  } catch {
    return normalizePath(resolved);
  }
}

export interface WarmupTarget {
  workspaceId?: string | null;
  path?: string | null;
}

async function canonicalTarget(target: WarmupTarget): Promise<WarmupTarget> {
  return target.path ? { ...target, path: await canonicalPath(target.path) } : target;
}

/**
 * The coordinator with real dependencies. Every path is canonicalized before it reaches the
 * coordinator, so hooks and RPCs that spell the same directory differently share one record.
 */
export function createWarmupRunner(onUpdate: (record: WarmupRecord) => void) {
  const coordinator = createWarmupCoordinator({
    copyFiles: copyLocalFiles,
    exec: (options) => runShellCommand(options),
    inspectRoot,
    formatOutput: (raw, alreadyTruncated) => truncateOutputTail(raw, OUTPUT_TAIL_MAX_CHARS, alreadyTruncated),
    onUpdate,
  });

  return {
    async start(request: WarmupRequest) {
      return coordinator.start({
        ...request,
        worktreePath: await canonicalPath(request.worktreePath),
        sourceCheckout: request.sourceCheckout ? await canonicalPath(request.sourceCheckout) : null,
      });
    },
    async link(workspaceId: string, path: string) {
      return coordinator.link(workspaceId, await canonicalPath(path));
    },
    async cancel(target: WarmupTarget) {
      return coordinator.cancel(await canonicalTarget(target));
    },
    async record(target: WarmupTarget) {
      return coordinator.record(await canonicalTarget(target));
    },
    async history(target: WarmupTarget) {
      return coordinator.history(await canonicalTarget(target));
    },
    async isRunning(target: WarmupTarget) {
      return coordinator.isRunning(await canonicalTarget(target));
    },
    summaries: () => coordinator.summaries(),
    dispose: () => coordinator.dispose(),
  };
}

export type WarmupRunner = ReturnType<typeof createWarmupRunner>;

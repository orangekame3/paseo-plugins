/// <reference types="node" />
import { stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { type CommandResult, runCommand } from "./exec";
import { describeError } from "./log";

const GIT_TIMEOUT_MS = 15_000;
const REMOTE_REF_PREFIX = "refs/remotes/";

export function runGit(cwd: string, args: readonly string[], signal?: AbortSignal): Promise<CommandResult> {
  return runCommand("git", ["-C", cwd, ...args], {
    timeoutMs: GIT_TIMEOUT_MS,
    signal,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
  });
}

function parseCount(stdout: string): number | null {
  const trimmed = stdout.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return Number.parseInt(trimmed, 10);
}

// ---------------------------------------------------------------------------
// git status parsing

export interface StatusEntry {
  /** Two status letters from `git status --porcelain`, such as " M", "R ", "??". */
  code: string;
  path: string;
  /** Source path of a rename or copy. */
  origPath?: string;
}

/**
 * Parses `git status --porcelain -z`. Paths are NUL terminated and never quoted;
 * a rename or copy is followed by an extra entry with the original path.
 */
export function parsePorcelainZ(stdout: string): StatusEntry[] {
  const parts = stdout.split("\0");
  const entries: StatusEntry[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part || part.length < 4) continue;
    const code = part.slice(0, 2);
    const entry: StatusEntry = { code, path: part.slice(3) };
    if (code[0] === "R" || code[0] === "C") {
      entry.origPath = parts[index + 1] ?? "";
      index += 1;
    }
    entries.push(entry);
  }
  return entries;
}

/**
 * True when an untracked path matches one of the ignore patterns. A pattern is a
 * path relative to the worktree root; a pattern that ends in "/" matches every
 * file under that directory. No globbing, so a pattern never matches more than written.
 */
export function isIgnoredUntracked(path: string, patterns: readonly string[]): boolean {
  for (const raw of patterns) {
    const pattern = raw.trim().replace(/^\.\/+/, "");
    if (!pattern) continue;
    if (pattern.endsWith("/")) {
      if (path.startsWith(pattern)) return true;
    } else if (path === pattern) {
      return true;
    }
  }
  return false;
}

export interface StatusSummary {
  /** Staged, unstaged, deleted, renamed, type-changed, unmerged, or dirty submodule paths. */
  tracked: string[];
  /** Untracked paths that are not ignored. */
  untracked: string[];
  /** Untracked paths dropped by the ignore list. */
  ignoredUntracked: string[];
}

export function summarizeStatus(entries: readonly StatusEntry[], ignored: readonly string[]): StatusSummary {
  const summary: StatusSummary = { tracked: [], untracked: [], ignoredUntracked: [] };
  for (const entry of entries) {
    if (entry.code === "??") {
      if (isIgnoredUntracked(entry.path, ignored)) summary.ignoredUntracked.push(entry.path);
      else summary.untracked.push(entry.path);
      continue;
    }
    // "!!" only appears with --ignored, which the cleaner never passes; treat it as tracked to fail closed.
    summary.tracked.push(entry.path);
  }
  return summary;
}

// ---------------------------------------------------------------------------
// Directory and repository helpers

type DirectoryState = { kind: "present" } | { kind: "missing" } | { kind: "error"; message: string };

async function inspectDirectory(path: string): Promise<DirectoryState> {
  try {
    await stat(path);
    return { kind: "present" };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Only a definite absence counts as missing; anything else fails closed.
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "missing" };
    return { kind: "error", message: describeError(error) };
  }
}

/** Current branch name, or null for a detached HEAD or any git error. */
export async function readCurrentBranch(cwd: string, signal?: AbortSignal): Promise<string | null> {
  const result = await runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"], signal);
  if (!result.ok) return null;
  const branch = result.stdout.trim();
  return branch && branch !== "HEAD" ? branch : null;
}

/**
 * Directory of the main checkout that owns this worktree, from the common git
 * directory. A bare repository's common directory is returned as is.
 */
export async function resolveMainRepoRoot(cwd: string, signal?: AbortSignal): Promise<string | null> {
  const result = await runGit(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal);
  if (!result.ok) return null;
  const commonDir = result.stdout.trim();
  if (!commonDir) return null;
  return basename(commonDir) === ".git" ? dirname(commonDir) : commonDir;
}

export async function readRemoteUrl(cwd: string, remote = "origin", signal?: AbortSignal): Promise<string | null> {
  const result = await runGit(cwd, ["remote", "get-url", remote], signal);
  if (!result.ok) return null;
  return result.stdout.trim() || null;
}

/** Removes administrative data for worktrees whose directories are gone. */
export async function pruneWorktrees(
  repoRoot: string,
  signal?: AbortSignal,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const result = await runGit(repoRoot, ["worktree", "prune"], signal);
  return result.ok ? { ok: true } : { ok: false, message: result.message };
}

// ---------------------------------------------------------------------------
// Safety check

export type WorktreeSafety = { safe: true; note?: string } | { safe: false; reason: string };

export interface MergedPrContext {
  number: number;
  /** Head commit of the merged pull request, when GitHub reported it. */
  headRefOid: string | null;
}

export interface WorktreeSafetyOptions {
  signal?: AbortSignal;
  /** Untracked paths that never count as local work. */
  ignoredUntrackedFiles?: readonly string[];
  /**
   * The merged pull request for the checked out branch. Its squash or rebase
   * merge leaves the branch commits off every remote branch, so they may count
   * as pushed when they are contained in the pull request head.
   */
  mergedPr?: MergedPrContext | null;
}

async function countCommitsNotOn(
  cwd: string,
  base: string,
  signal: AbortSignal | undefined,
): Promise<{ ok: true; count: number } | { ok: false; reason: string }> {
  const result = await runGit(cwd, ["rev-list", "--count", `${base}..HEAD`], signal);
  if (!result.ok) return { ok: false, reason: `git rev-list failed: ${result.message}` };
  const count = parseCount(result.stdout);
  return count === null ? { ok: false, reason: "could not count unpushed commits" } : { ok: true, count };
}

/** Reports whether every local commit is on a remote-tracking branch. */
async function checkPushed(cwd: string, signal: AbortSignal | undefined): Promise<WorktreeSafety> {
  // Trust the upstream only when it is a remote-tracking branch; a local upstream
  // says nothing about whether commits were pushed.
  const upstream = await runGit(cwd, ["rev-parse", "--symbolic-full-name", "@{u}"], signal);
  const upstreamRef = upstream.ok ? upstream.stdout.trim() : "";
  if (upstreamRef.startsWith(REMOTE_REF_PREFIX)) {
    const ahead = await countCommitsNotOn(cwd, upstreamRef, signal);
    if (!ahead.ok) return { safe: false, reason: ahead.reason };
    if (ahead.count > 0) {
      const name = upstreamRef.slice(REMOTE_REF_PREFIX.length);
      return { safe: false, reason: `${ahead.count} unpushed commits ahead of ${name}` };
    }
    return { safe: true };
  }
  const upstreamNote = upstreamRef ? `local upstream ${upstreamRef}` : "no upstream";

  const originHead = await runGit(cwd, ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/HEAD"], signal);
  if (originHead.ok) {
    const ahead = await countCommitsNotOn(cwd, "refs/remotes/origin/HEAD", signal);
    if (!ahead.ok) return { safe: false, reason: ahead.reason };
    if (ahead.count === 0) return { safe: true };
    // Commits may still be on another remote branch; check full remote reachability below.
  }

  const unpublished = await runGit(cwd, ["rev-list", "--count", "HEAD", "--not", "--remotes"], signal);
  if (!unpublished.ok) return { safe: false, reason: `cannot verify pushed state: ${unpublished.message}` };
  const count = parseCount(unpublished.stdout);
  if (count === null) return { safe: false, reason: "could not count unpushed commits" };
  if (count > 0) return { safe: false, reason: `${upstreamNote} and ${count} commits not on any remote branch` };
  return { safe: true };
}

export type Containment = { kind: "equal" | "ancestor" | "diverged" } | { kind: "unknown"; message: string };

/**
 * Whether HEAD is `oid` or one of its ancestors. A missing object, such as a
 * pull request head that was never fetched, is unknown.
 */
export async function headContainment(cwd: string, oid: string, signal?: AbortSignal): Promise<Containment> {
  const head = await runGit(cwd, ["rev-parse", "--verify", "HEAD"], signal);
  if (!head.ok) return { kind: "unknown", message: `cannot read HEAD: ${head.message}` };
  if (head.stdout.trim() === oid) return { kind: "equal" };
  const ancestor = await runGit(cwd, ["merge-base", "--is-ancestor", "HEAD", oid], signal);
  if (ancestor.ok) return { kind: "ancestor" };
  if (ancestor.exitCode === 1) return { kind: "diverged" };
  return { kind: "unknown", message: ancestor.message };
}

/** Whether HEAD is the merged pull request head or one of its ancestors. */
async function checkContainedInPr(
  cwd: string,
  pr: MergedPrContext,
  signal: AbortSignal | undefined,
): Promise<WorktreeSafety> {
  if (!pr.headRefOid) {
    return { safe: false, reason: `merged PR #${pr.number} has no known head commit to compare` };
  }
  const containment = await headContainment(cwd, pr.headRefOid, signal);
  switch (containment.kind) {
    case "equal":
    case "ancestor":
      return { safe: true, note: `HEAD is contained in merged PR #${pr.number}` };
    case "diverged":
      return { safe: false, reason: `local commits that are not in merged PR #${pr.number}` };
    default:
      return {
        safe: false,
        reason: `cannot compare HEAD with merged PR #${pr.number}: ${containment.message}`,
      };
  }
}

/**
 * Only checks for changes to tracked files and dirty submodules. Used for merged
 * PR worktrees even when the full dirty check is turned off, because archiving
 * removes the worktree and its edits with it.
 */
export async function checkTrackedClean(cwd: string, signal?: AbortSignal): Promise<WorktreeSafety> {
  const directory = await inspectDirectory(cwd);
  if (directory.kind === "missing") return { safe: true, note: "directory no longer exists" };
  if (directory.kind === "error") return { safe: false, reason: `cannot inspect directory: ${directory.message}` };
  const status = await runGit(
    cwd,
    ["status", "--porcelain", "-z", "--untracked-files=no", "--ignore-submodules=none"],
    signal,
  );
  if (!status.ok) return { safe: false, reason: `git status failed: ${status.message}` };
  const { tracked } = summarizeStatus(parsePorcelainZ(status.stdout), []);
  return tracked.length > 0
    ? { safe: false, reason: `uncommitted changes to tracked files (${tracked.length} paths)` }
    : { safe: true };
}

/**
 * Reports whether archiving the checkout at `cwd` could lose local work:
 * changes to tracked files, dirty submodules, untracked files outside the
 * ignore list, or commits that are neither on a remote branch nor contained in
 * the merged pull request. Every uncertain result is unsafe.
 */
export async function checkWorktreeSafety(
  cwd: string,
  options: WorktreeSafetyOptions = {},
): Promise<WorktreeSafety> {
  const { signal, ignoredUntrackedFiles = [], mergedPr = null } = options;
  const directory = await inspectDirectory(cwd);
  if (directory.kind === "missing") {
    // Nothing on disk to lose.
    return { safe: true, note: "directory no longer exists" };
  }
  if (directory.kind === "error") {
    return { safe: false, reason: `cannot inspect directory: ${directory.message}` };
  }

  // Explicit flags override status.showUntrackedFiles and diff.ignoreSubmodules config.
  const status = await runGit(
    cwd,
    ["status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=none"],
    signal,
  );
  if (!status.ok) return { safe: false, reason: `git status failed: ${status.message}` };
  const summary = summarizeStatus(parsePorcelainZ(status.stdout), ignoredUntrackedFiles);
  if (summary.tracked.length > 0) {
    return { safe: false, reason: `uncommitted changes to tracked files (${summary.tracked.length} paths)` };
  }
  if (summary.untracked.length > 0) {
    return { safe: false, reason: `untracked files (${summary.untracked.length} paths)` };
  }

  const pushed = await checkPushed(cwd, signal);
  if (pushed.safe || !mergedPr) return pushed;
  // Squash and rebase merges leave the branch commits unreachable from any remote
  // once the head branch is deleted. They are safe when the PR already holds them.
  return checkContainedInPr(cwd, mergedPr, signal);
}

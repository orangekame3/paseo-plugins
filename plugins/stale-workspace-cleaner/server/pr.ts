/// <reference types="node" />
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { type CommandResult, runCommand } from "./exec";
import { readCurrentBranch, readRemoteUrl, resolveMainRepoRoot } from "./git";
import { logError, logInfo } from "./log";

const GH_TIMEOUT_MS = 20_000;
export const MERGED_PR_LIST_LIMIT = 200;
/** Upper bound on `gh pr view` fallbacks in one run, so odd branch names cannot fan out API calls. */
const MAX_FALLBACK_LOOKUPS = 20;

export interface MergedPr {
  number: number;
  headRefName: string;
  headRefOid: string | null;
  mergedAt: string;
}

export interface GitHubRepo {
  host: string;
  owner: string;
  name: string;
}

export type GhRunner = (args: readonly string[], signal: AbortSignal | undefined) => Promise<CommandResult>;

// ---------------------------------------------------------------------------
// gh binary

// Daemons often start with a minimal PATH, so also try the usual install locations.
function ghCandidates(): string[] {
  const user = process.env.USER ?? "";
  return [
    "gh",
    "/opt/homebrew/bin/gh",
    "/usr/local/bin/gh",
    "/usr/bin/gh",
    join(homedir(), ".nix-profile", "bin", "gh"),
    ...(user ? [`/etc/profiles/per-user/${user}/bin/gh`] : []),
    "/run/current-system/sw/bin/gh",
  ];
}

let resolvedGh: string | null = null;

/** Runs `gh` without a shell. Prompts and update checks are turned off. */
export const runGh: GhRunner = async (args, signal) => {
  const env = {
    ...process.env,
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_SPINNER_DISABLED: "1",
    NO_COLOR: "1",
  };
  const candidates = resolvedGh ? [resolvedGh] : ghCandidates();
  let last: CommandResult = { ok: false, message: "gh not found", exitCode: null, notFound: true };
  for (const file of candidates) {
    last = await runCommand(file, args, { timeoutMs: GH_TIMEOUT_MS, signal, env });
    if (last.ok || !last.notFound) {
      resolvedGh = file;
      return last;
    }
  }
  return last;
};

// ---------------------------------------------------------------------------
// Pure helpers

/** Parses GitHub remote URLs: https, ssh://, and scp-like `git@host:owner/repo.git`. */
export function parseGitHubRemote(url: string): GitHubRepo | null {
  const trimmed = url.trim();
  let host: string;
  let path: string;
  const scp = /^[^@/\s]+@([^:/\s]+):(.+)$/.exec(trimmed);
  if (scp && !trimmed.includes("://")) {
    host = scp[1] ?? "";
    path = scp[2] ?? "";
  } else {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (!["https:", "http:", "ssh:", "git:"].includes(parsed.protocol)) return null;
    host = parsed.hostname;
    path = parsed.pathname;
  }
  const parts = path.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/, "").split("/");
  if (parts.length !== 2) return null;
  const [owner, name] = parts;
  if (!owner || !name || !/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(name)) return null;
  // `gh --repo` only reaches github.com and GitHub Enterprise hosts the user logged into.
  if (!/^[\w.-]+$/.test(host)) return null;
  return { host: host.toLowerCase(), owner, name };
}

export function repoSelector(repo: GitHubRepo): string {
  return `${repo.host}/${repo.owner}/${repo.name}`;
}

const listEntrySchema = z.object({
  number: z.number().int(),
  headRefName: z.string(),
  headRefOid: z.string().nullish(),
  mergedAt: z.string().nullish(),
  isCrossRepository: z.boolean().nullish(),
  headRepositoryOwner: z.object({ login: z.string() }).nullish(),
});

type ListEntry = z.output<typeof listEntrySchema>;

export interface MergedPrIndex {
  /** Same-repository PRs by head branch, and fork PRs by `owner/branch`. */
  byBranch: Map<string, MergedPr>;
}

function toMergedPr(entry: ListEntry): MergedPr | null {
  if (!entry.mergedAt || Number.isNaN(Date.parse(entry.mergedAt))) return null;
  return {
    number: entry.number,
    headRefName: entry.headRefName,
    headRefOid: entry.headRefOid ?? null,
    mergedAt: entry.mergedAt,
  };
}

/** Builds the branch index from `gh pr list --json ...` output. Keeps the newest merge per branch. */
export function indexMergedPrs(json: string): MergedPrIndex {
  const byBranch = new Map<string, MergedPr>();
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { byBranch };
  }
  if (!Array.isArray(raw)) return { byBranch };
  for (const item of raw) {
    const parsed = listEntrySchema.safeParse(item);
    if (!parsed.success) continue;
    const pr = toMergedPr(parsed.data);
    if (!pr) continue;
    // A fork's `main` must not match the local `main`, so fork PRs only match `owner/branch`.
    const key = parsed.data.isCrossRepository
      ? parsed.data.headRepositoryOwner?.login
        ? `${parsed.data.headRepositoryOwner.login}/${pr.headRefName}`
        : null
      : pr.headRefName;
    if (!key) continue;
    const existing = byBranch.get(key);
    if (!existing || Date.parse(pr.mergedAt) > Date.parse(existing.mergedAt)) byBranch.set(key, pr);
  }
  return { byBranch };
}

// Conventional branch prefixes; `feat/login` is a topic branch, not a fork owner.
const BRANCH_TYPE_PREFIXES = new Set([
  "bug",
  "bugfix",
  "build",
  "chore",
  "ci",
  "claude",
  "codex",
  "dependabot",
  "dev",
  "doc",
  "docs",
  "feat",
  "feature",
  "fix",
  "hotfix",
  "paseo",
  "perf",
  "refactor",
  "release",
  "renovate",
  "revert",
  "style",
  "task",
  "test",
  "tests",
  "wip",
]);

/**
 * `gh pr view` selectors for branches the merged list may miss: `prNNNN-...` style
 * names map to a PR number, and `owner/branch` style names to `owner:branch`.
 * Returns an empty list for ordinary branch names, so they cost no extra API call.
 */
export function fallbackSelectors(branch: string): string[] {
  const numbered = /^pr[-_]?(\d{1,7})(?:$|[-_/])/i.exec(branch);
  if (numbered?.[1]) return [String(Number.parseInt(numbered[1], 10))];
  const fork = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/(.+)$/.exec(branch);
  if (fork?.[1] && fork[2] && !BRANCH_TYPE_PREFIXES.has(fork[1].toLowerCase())) {
    return [`${fork[1]}:${fork[2]}`];
  }
  return [];
}

const viewSchema = z.object({
  number: z.number().int(),
  state: z.string(),
  headRefName: z.string(),
  headRefOid: z.string().nullish(),
  mergedAt: z.string().nullish(),
});

export function parsePrView(json: string): MergedPr | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  const parsed = viewSchema.safeParse(raw);
  if (!parsed.success || parsed.data.state !== "MERGED") return null;
  return toMergedPr(parsed.data);
}

// ---------------------------------------------------------------------------
// Resolver

export interface MergedPrLookup {
  branch: string | null;
  repoRoot: string | null;
  pr: MergedPr | null;
  /** Why no PR was looked up or found, for logs. */
  note?: string;
}

/** Branches that are never treated as a merged PR head, whatever the remote reports. */
export const PROTECTED_BRANCHES: ReadonlySet<string> = new Set(["main", "master", "develop", "trunk"]);

interface RepoState {
  repo: GitHubRepo | null;
  /** Default branch reported by GitHub; null when `gh repo view` failed. */
  defaultBranch: string | null;
  index: MergedPrIndex | null;
}

export interface MergedPrResolverOptions {
  runGh?: GhRunner;
  signal?: AbortSignal;
}

/**
 * Finds the merged pull request for the branch checked out in a worktree. Lists
 * merged PRs once per repository per run, and never throws: any problem with
 * git, `gh`, authentication, or the remote yields `pr: null`.
 */
export class MergedPrResolver {
  private readonly runGh: GhRunner;
  private readonly signal: AbortSignal | undefined;
  private readonly repos = new Map<string, Promise<RepoState>>();
  private readonly views = new Map<string, Promise<MergedPr | null>>();
  private fallbackLookups = 0;

  constructor(options: MergedPrResolverOptions = {}) {
    this.runGh = options.runGh ?? runGh;
    this.signal = options.signal;
  }

  async lookup(cwd: string): Promise<MergedPrLookup> {
    try {
      return await this.lookupUnsafe(cwd);
    } catch (error) {
      return { branch: null, repoRoot: null, pr: null, note: `lookup failed: ${String(error)}` };
    }
  }

  private async lookupUnsafe(cwd: string): Promise<MergedPrLookup> {
    const [branch, repoRoot] = await Promise.all([
      readCurrentBranch(cwd, this.signal),
      resolveMainRepoRoot(cwd, this.signal),
    ]);
    if (!branch) return { branch, repoRoot, pr: null, note: "detached HEAD or not a git checkout" };
    if (!repoRoot) return { branch, repoRoot, pr: null, note: "repository root not found" };
    const state = await this.repoState(repoRoot);
    if (!state.repo) return { branch, repoRoot, pr: null, note: "origin is not a GitHub remote" };
    if (PROTECTED_BRANCHES.has(branch) || branch === state.defaultBranch) {
      return { branch, repoRoot, pr: null, note: "default or protected branch" };
    }
    // Fail closed: without a known default branch, a base branch could look merged.
    if (!state.defaultBranch) return { branch, repoRoot, pr: null, note: "default branch unknown" };
    const direct = state.index?.byBranch.get(branch) ?? null;
    if (direct) return { branch, repoRoot, pr: direct };
    if (!state.index) return { branch, repoRoot, pr: null, note: "merged pull requests unavailable" };

    for (const selector of fallbackSelectors(branch)) {
      const pr = await this.view(state.repo, selector);
      if (pr) return { branch, repoRoot, pr };
    }
    return { branch, repoRoot, pr: null, note: "no merged pull request for branch" };
  }

  private repoState(repoRoot: string): Promise<RepoState> {
    let pending = this.repos.get(repoRoot);
    if (!pending) {
      pending = this.loadRepo(repoRoot);
      this.repos.set(repoRoot, pending);
    }
    return pending;
  }

  private async loadRepo(repoRoot: string): Promise<RepoState> {
    const url = await readRemoteUrl(repoRoot, "origin", this.signal);
    const repo = url ? parseGitHubRemote(url) : null;
    if (!repo) return { repo: null, defaultBranch: null, index: null };
    // Only GitHub is trusted: a local origin/HEAD may be missing or point at an old default.
    const remoteDefault = await this.runGh(
      ["repo", "view", repoSelector(repo), "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"],
      this.signal,
    );
    const defaultBranch = remoteDefault.ok ? remoteDefault.stdout.trim() || null : null;
    if (!defaultBranch) {
      logError("pr.default_branch_unknown", {
        repo: repoSelector(repo),
        message: remoteDefault.ok ? "empty default branch" : remoteDefault.message,
      });
      // Fail closed: skip the merged PR list too, since nothing can be classified.
      return { repo, defaultBranch: null, index: null };
    }
    const result = await this.runGh(
      [
        "pr",
        "list",
        "--repo",
        repoSelector(repo),
        "--state",
        "merged",
        "--limit",
        String(MERGED_PR_LIST_LIMIT),
        "--json",
        "number,headRefName,headRefOid,mergedAt,isCrossRepository,headRepositoryOwner",
      ],
      this.signal,
    );
    if (!result.ok) {
      logError("pr.list_failed", {
        repo: repoSelector(repo),
        message: result.notFound ? "gh is not installed or not on PATH" : result.message,
      });
      return { repo, defaultBranch, index: null };
    }
    const index = indexMergedPrs(result.stdout);
    logInfo("pr.list", { repo: repoSelector(repo), merged: index.byBranch.size });
    return { repo, defaultBranch, index };
  }

  private view(repo: GitHubRepo, selector: string): Promise<MergedPr | null> {
    const key = `${repoSelector(repo)}#${selector}`;
    let pending = this.views.get(key);
    if (!pending) {
      if (this.fallbackLookups >= MAX_FALLBACK_LOOKUPS) return Promise.resolve(null);
      this.fallbackLookups += 1;
      pending = this.runGh(
        [
          "pr",
          "view",
          selector,
          "--repo",
          repoSelector(repo),
          "--json",
          "number,state,headRefName,headRefOid,mergedAt",
        ],
        this.signal,
      ).then((result) => (result.ok ? parsePrView(result.stdout) : null));
      this.views.set(key, pending);
    }
    return pending;
  }
}

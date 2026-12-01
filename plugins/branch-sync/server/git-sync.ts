// Fetches from the remote and compares or fast-forwards local branches. Every git call goes through
// execFile (no shell), with prompts disabled and a timeout drawn from one shared deadline.
import { execFile } from "node:child_process";
import { isSafeRefName, matchesBranchPatterns, parseBaseRef } from "../shared/branch-filter";
import type { SyncReason, SyncStatus } from "../shared/contracts";

/** Paseo stops waiting on a hook at 30 seconds; a whole sync inside a hook finishes before this. */
export const HOOK_BUDGET_MS = 26_000;
/** Manual syncs are not bound by the hook limit but still end. */
export const MANUAL_BUDGET_MS = 60_000;
/** Per-command cap for git commands that do not touch the network. */
export const LOCAL_GIT_TIMEOUT_MS = 5_000;
/** Below this much remaining budget, optional ref and working tree updates are skipped. */
export const MIN_MUTATION_BUDGET_MS = 1_500;
const MAX_MESSAGE_CHARS = 240;

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  /** Killed at its timeout. */
  timedOut: boolean;
  /** Stopped, or never started, because the signal aborted. */
  aborted: boolean;
  /** Never started, or timed out, because the shared deadline was reached. */
  outOfTime: boolean;
}

const notRun = (patch: Partial<GitResult>): GitResult => ({
  ok: false,
  stdout: "",
  stderr: "",
  timedOut: false,
  aborted: false,
  outOfTime: false,
  ...patch,
});

/** How long to wait for stdio to close after git is killed before giving up on it. */
const KILL_GRACE_MS = 500;

export function runGit(cwd: string, args: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<GitResult> {
  if (signal?.aborted) return Promise.resolve(notRun({ aborted: true }));
  return new Promise((resolve) => {
    let settled = false;
    let hardStop: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: GitResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardStop);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    // A helper git started, such as ssh, can keep the output pipes open after git is killed.
    // Stop waiting for them shortly after the kill so the deadline holds.
    const abandon = (patch: Partial<GitResult>) => {
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish(notRun(patch));
    };
    function onAbort() {
      clearTimeout(hardStop);
      hardStop = setTimeout(() => abandon({ aborted: true }), KILL_GRACE_MS);
    }
    const child = execFile(
      "git",
      args,
      {
        cwd,
        timeout: timeoutMs,
        signal,
        killSignal: "SIGKILL",
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GCM_INTERACTIVE: "never",
          GIT_OPTIONAL_LOCKS: "0",
          LC_ALL: "C",
        },
      },
      (error, stdout, stderr) => {
        const aborted = error?.name === "AbortError" || signal?.aborted === true;
        const killed = !aborted && (error as { killed?: boolean } | null)?.killed === true;
        finish({
          ok: !error,
          stdout: String(stdout),
          stderr: String(stderr) || (error && !killed && !aborted ? error.message : ""),
          timedOut: killed,
          aborted,
          outOfTime: false,
        });
      },
    );
    child.on("error", () => {});
    hardStop = setTimeout(() => abandon({ timedOut: true }), timeoutMs + KILL_GRACE_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** The deadline and cancellation every git command in one sync shares. */
export interface SyncBudget {
  deadline: number;
  signal?: AbortSignal;
}

export function budgetFrom(totalMs: number, signal?: AbortSignal): SyncBudget {
  return { deadline: Date.now() + totalMs, signal };
}

/** True when at least `ms` of the budget remains and nothing was cancelled. */
export function budgetAllows(budget: SyncBudget, ms: number): boolean {
  return !budget.signal?.aborted && budget.deadline - Date.now() >= ms;
}

export type Bounded<T> =
  | { ok: true; value: T }
  /** `step-timeout`: `stepMs` passed with budget to spare. `out-of-time`: the deadline passed. */
  | { ok: false; reason: "step-timeout" | "out-of-time" | "aborted" };

/**
 * Waits for `work` until it settles, `stepMs` passes, the budget's deadline passes, or its signal
 * aborts, whichever comes first. A rejection of `work` before then is rethrown. Work that loses the
 * race keeps running; callers must not chain anything that touches git onto it.
 */
export function withBudget<T>(work: Promise<T>, budget: SyncBudget, stepMs = Number.POSITIVE_INFINITY): Promise<Bounded<T>> {
  const signal = budget.signal;
  // Avoid an unhandled rejection from work that loses the race.
  work.catch(() => {});
  if (signal?.aborted) return Promise.resolve({ ok: false, reason: "aborted" });
  const left = budget.deadline - Date.now();
  if (left <= 0) return Promise.resolve({ ok: false, reason: "out-of-time" });
  const limit = Math.min(stepMs, left);
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (result: Bounded<T>) => {
      if (settled) return;
      cleanup();
      resolve(result);
    };
    function onAbort() {
      finish({ ok: false, reason: "aborted" });
    }
    const timer = setTimeout(() => finish({ ok: false, reason: limit < left ? "step-timeout" : "out-of-time" }), limit);
    signal?.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => finish({ ok: true, value }),
      (error) => {
        if (settled) return;
        cleanup();
        reject(error);
      },
    );
  });
}

interface Git {
  /** Runs git with `min(stepMs, remaining budget)` as its timeout. */
  run(cwd: string, args: readonly string[], stepMs?: number): Promise<GitResult>;
  /** True when at least `ms` of budget remains and nothing was cancelled. */
  hasTime(ms: number): boolean;
}

function createGit(budget: SyncBudget): Git {
  const remaining = () => budget.deadline - Date.now();
  return {
    async run(cwd, args, stepMs = LOCAL_GIT_TIMEOUT_MS) {
      if (budget.signal?.aborted) return notRun({ aborted: true });
      const left = remaining();
      if (left <= 0) return notRun({ outOfTime: true });
      const timeout = Math.max(1, Math.min(stepMs, left));
      const result = await runGit(cwd, args, timeout, budget.signal);
      // A command cut short by the shared deadline rather than its own cap ran out of budget.
      return result.timedOut && timeout < stepMs ? { ...result, outOfTime: true } : result;
    },
    hasTime(ms) {
      return !budget.signal?.aborted && remaining() >= ms;
    },
  };
}

export interface SyncOptions {
  patterns: readonly string[];
  fetchTimeoutMs: number;
  updateLocalBaseBranch: boolean;
  pullLocalWorkspace: boolean;
  budget: SyncBudget;
  /** Skip branch pattern filtering, for manual syncs. */
  ignorePatterns?: boolean;
}

export interface SyncOutcome {
  status: SyncStatus;
  reason: SyncReason | null;
  branch: string | null;
  remote: string | null;
  remoteBranch: string | null;
  aheadCount: number;
  behindCount: number;
  localBaseUpdated: boolean;
  localBaseDirty: boolean;
  usedRemoteRef: boolean;
  message: string | null;
  /** Replacement base ref for a `branch-off` worktree, when it should start from the remote. */
  baseRef?: string;
}

export function makeOutcome(status: SyncStatus, patch: Partial<SyncOutcome> = {}): SyncOutcome {
  return {
    status,
    reason: null,
    branch: null,
    remote: null,
    remoteBranch: null,
    aheadCount: 0,
    behindCount: 0,
    localBaseUpdated: false,
    localBaseDirty: false,
    usedRemoteRef: false,
    message: null,
    ...patch,
  };
}

/** True when strict mode should refuse to create the workspace. */
export function isBlockingStatus(status: SyncStatus): boolean {
  return status === "fetch-failed" || status === "diverged";
}

const OUT_OF_TIME_MESSAGE = "ran out of time before Paseo's 30 second hook limit";

function describeFailure(result: GitResult, stepMs: number): string {
  if (result.aborted) return "cancelled by Paseo";
  if (result.outOfTime) return OUT_OF_TIME_MESSAGE;
  if (result.timedOut) return `timed out after ${Math.round(stepMs / 1000)}s`;
  const line =
    result.stderr
      .split("\n")
      .map((text) => text.replace(/^(fatal|error):\s*/, "").trim())
      .find(Boolean) ?? "git failed";
  return line.length > MAX_MESSAGE_CHARS ? `${line.slice(0, MAX_MESSAGE_CHARS - 1)}…` : line;
}

const budgetReason = (result: GitResult): SyncReason | null => (result.aborted || result.outOfTime ? "out-of-time" : null);

async function refSha(git: Git, cwd: string, ref: string): Promise<string | null> {
  const result = await git.run(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return result.ok ? result.stdout.trim() || null : null;
}

async function listRemotes(git: Git, cwd: string): Promise<string[]> {
  const result = await git.run(cwd, ["remote"]);
  return result.ok ? result.stdout.split("\n").map((line) => line.trim()).filter(Boolean) : [];
}

interface RemoteTarget {
  remote: string;
  remoteBranch: string;
  /** True when there is no configured upstream and `origin/<branch>` is a guess. */
  guessed: boolean;
}

/** The branch's upstream, else `origin/<branch>` when an `origin` remote exists. */
async function resolveRemote(git: Git, cwd: string, branch: string): Promise<RemoteTarget | null> {
  // for-each-ref splits remote name and remote ref without guessing at slashes in either.
  const result = await git.run(cwd, [
    "for-each-ref",
    "--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)",
    `refs/heads/${branch}`,
  ]);
  if (result.ok) {
    for (const line of result.stdout.split("\n")) {
      const [refname, remote, remoteRef] = line.split("\0");
      if (refname !== `refs/heads/${branch}`) continue;
      if (remote && remote !== "." && remoteRef?.startsWith("refs/heads/")) {
        const remoteBranch = remoteRef.slice("refs/heads/".length);
        if (isSafeRefName(remote) && isSafeRefName(remoteBranch)) return { remote, remoteBranch, guessed: false };
      }
    }
  }
  const origin = await git.run(cwd, ["remote", "get-url", "origin"]);
  return origin.ok ? { remote: "origin", remoteBranch: branch, guessed: true } : null;
}

const noRemote = (branch: string) =>
  makeOutcome("no-remote", { branch, reason: "no-remote-configured" });

type Fetched =
  | { ok: true; remoteRef: string; before: string | null; after: string }
  | { ok: false; outcome: SyncOutcome };

/** Fetches one branch and checks that its remote-tracking ref exists afterwards. */
async function fetchRemoteBranch(
  git: Git,
  cwd: string,
  target: RemoteTarget,
  branch: string,
  opts: SyncOptions,
): Promise<Fetched> {
  const base = { branch, remote: target.remote, remoteBranch: target.remoteBranch };
  const remoteRef = `refs/remotes/${target.remote}/${target.remoteBranch}`;
  const before = await refSha(git, cwd, remoteRef);
  const result = await git.run(cwd, ["fetch", "--no-tags", "--", target.remote, target.remoteBranch], opts.fetchTimeoutMs);
  if (!result.ok) {
    // A guessed origin/<branch> that does not exist is a local-only branch, not a failure.
    if (target.guessed && /couldn't find remote ref/i.test(result.stderr)) {
      return {
        ok: false,
        outcome: makeOutcome("no-remote", { ...base, reason: "not-on-remote" }),
      };
    }
    return {
      ok: false,
      outcome: makeOutcome("fetch-failed", {
        ...base,
        reason: budgetReason(result),
        message: describeFailure(result, opts.fetchTimeoutMs),
      }),
    };
  }
  const after = await refSha(git, cwd, remoteRef);
  if (!after) {
    const outOfTime = !git.hasTime(1);
    return {
      ok: false,
      outcome: makeOutcome("fetch-failed", {
        ...base,
        reason: outOfTime ? "out-of-time" : null,
        message: outOfTime ? OUT_OF_TIME_MESSAGE : `${remoteRef} is missing after the fetch. Check the remote's fetch refspec.`,
      }),
    };
  }
  return { ok: true, remoteRef, before, after };
}

async function aheadBehind(git: Git, cwd: string, localRef: string, remoteRef: string): Promise<{ ahead: number; behind: number } | null> {
  const result = await git.run(cwd, ["rev-list", "--left-right", "--count", `${localRef}...${remoteRef}`]);
  if (!result.ok) return null;
  const [ahead, behind] = result.stdout.trim().split(/\s+/).map(Number);
  return Number.isFinite(ahead) && Number.isFinite(behind) ? { ahead, behind } : null;
}

function compareFailed(git: Git, base: Partial<SyncOutcome>): SyncOutcome {
  const outOfTime = !git.hasTime(1);
  return makeOutcome("error", {
    ...base,
    reason: outOfTime ? "out-of-time" : null,
    message: outOfTime ? `Fetched, but ${OUT_OF_TIME_MESSAGE}.` : "Could not compare the branch with the remote.",
  });
}

/** Parses `git worktree list --porcelain` into path and checked-out branch ref pairs. */
export function parseWorktreeList(output: string): { path: string; branch: string | null }[] {
  const entries: { path: string; branch: string | null }[] = [];
  for (const block of output.split(/\n\s*\n/)) {
    let path: string | null = null;
    let branch: string | null = null;
    for (const line of block.split("\n")) {
      if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
      else if (line.startsWith("branch ")) branch = line.slice("branch ".length);
    }
    if (path) entries.push({ path, branch });
  }
  return entries;
}

/** The worktree that has `branchRef` checked out, if any. */
async function checkedOutAt(git: Git, cwd: string, branchRef: string): Promise<string | null> {
  const result = await git.run(cwd, ["worktree", "list", "--porcelain"]);
  if (!result.ok) return null;
  return parseWorktreeList(result.stdout).find((entry) => entry.branch === branchRef)?.path ?? null;
}

/** No staged or unstaged changes to tracked files. Untracked files do not block a fast-forward. */
async function isClean(git: Git, cwd: string): Promise<boolean> {
  const result = await git.run(cwd, ["status", "--porcelain", "--untracked-files=no"]);
  return result.ok && result.stdout.trim() === "";
}

/**
 * Moves `refs/heads/<branch>` forward to `remoteRef` without touching any working tree. Fetching
 * from `.` refuses non-fast-forward updates and branches checked out in any worktree.
 */
function fastForwardUnchecked(git: Git, cwd: string, branch: string, remoteRef: string): Promise<GitResult> {
  return git.run(cwd, ["fetch", "--no-tags", "--", ".", `${remoteRef}:refs/heads/${branch}`]);
}

function mergeFastForward(git: Git, cwd: string, remoteRef: string): Promise<GitResult> {
  return git.run(cwd, ["merge", "--ff-only", "--no-edit", remoteRef]);
}

function filtered(branch: string, opts: SyncOptions): SyncOutcome | null {
  if (!isSafeRefName(branch)) return makeOutcome("skipped", { branch, message: `Unsupported branch name: ${branch}` });
  if (opts.ignorePatterns || matchesBranchPatterns(branch, opts.patterns)) return null;
  return makeOutcome("skipped", { branch, message: `${branch} does not match the branch patterns.` });
}

const outOfTimeSkip = (what: string) => `Skipped ${what}: ${OUT_OF_TIME_MESSAGE}.`;

/** `worktree.create.before` with `kind: "branch-off"`. */
export async function syncBranchOff(repoRoot: string, baseRef: string, opts: SyncOptions): Promise<SyncOutcome> {
  const git = createGit(opts.budget);
  const raw = baseRef.trim();
  const remotes = await listRemotes(git, repoRoot);
  const literalLocal = !raw.startsWith("refs/") && isSafeRefName(raw) && (await refSha(git, repoRoot, `refs/heads/${raw}`)) !== null;
  const parsed = parseBaseRef(raw, remotes, () => literalLocal);
  const skip = filtered(parsed.branch, opts);
  if (skip) return skip;

  if (parsed.kind === "remote") {
    if (!remotes.includes(parsed.remote)) {
      return makeOutcome("no-remote", { branch: parsed.branch, remote: parsed.remote, reason: "unknown-remote" });
    }
    const target = { remote: parsed.remote, remoteBranch: parsed.branch, guessed: false };
    const fetched = await fetchRemoteBranch(git, repoRoot, target, parsed.branch, opts);
    if (!fetched.ok) return fetched.outcome;
    return makeOutcome(fetched.before === fetched.after ? "up-to-date" : "synced", {
      branch: parsed.branch,
      remote: target.remote,
      remoteBranch: target.remoteBranch,
      usedRemoteRef: true,
    });
  }

  const branch = parsed.branch;
  const localRef = `refs/heads/${branch}`;
  if (!(await refSha(git, repoRoot, localRef))) {
    return makeOutcome("skipped", { branch, message: `${raw} is not a local branch.` });
  }
  const target = await resolveRemote(git, repoRoot, branch);
  if (!target) return noRemote(branch);
  const fetched = await fetchRemoteBranch(git, repoRoot, target, branch, opts);
  if (!fetched.ok) return fetched.outcome;

  const base = { branch, remote: target.remote, remoteBranch: target.remoteBranch };
  const counts = await aheadBehind(git, repoRoot, localRef, fetched.remoteRef);
  if (!counts) return compareFailed(git, base);
  const { ahead, behind } = counts;
  if (ahead === 0 && behind === 0) return makeOutcome("up-to-date", base);
  if (ahead > 0 && behind > 0) return makeOutcome("diverged", { ...base, aheadCount: ahead, behindCount: behind });
  if (ahead > 0) return makeOutcome("local-ahead", { ...base, aheadCount: ahead });

  let localBaseUpdated = false;
  let localBaseDirty = false;
  let message: string | null = null;
  if (opts.updateLocalBaseBranch) {
    if (!git.hasTime(MIN_MUTATION_BUDGET_MS)) {
      message = outOfTimeSkip(`updating local ${branch}`);
    } else {
      const worktree = await checkedOutAt(git, repoRoot, localRef);
      if (!worktree) {
        const result = await fastForwardUnchecked(git, repoRoot, branch, fetched.remoteRef);
        localBaseUpdated = result.ok;
        if (!result.ok) message = `Local ${branch} was not updated: ${describeFailure(result, LOCAL_GIT_TIMEOUT_MS)}`;
      } else if (await isClean(git, worktree)) {
        const result = await mergeFastForward(git, worktree, fetched.remoteRef);
        localBaseUpdated = result.ok;
        if (!result.ok) message = `Local ${branch} was not updated: ${describeFailure(result, LOCAL_GIT_TIMEOUT_MS)}`;
      } else {
        localBaseDirty = true;
      }
    }
  }
  if (localBaseUpdated) {
    // The local base now points at the fetched commit, so the request can stay as it is. Keeping
    // the local name also keeps git from making the remote base the new branch's upstream.
    return makeOutcome("synced", { ...base, behindCount: behind, localBaseUpdated: true });
  }
  // The local base is still behind: branch off the remote-tracking ref so the new worktree starts
  // from the fetched commit anyway.
  return makeOutcome("synced", {
    ...base,
    behindCount: behind,
    localBaseDirty,
    usedRemoteRef: true,
    message,
    baseRef: `${target.remote}/${target.remoteBranch}`,
  });
}

/** `worktree.create.before` with `kind: "checkout-branch"`. */
export async function syncCheckoutBranch(repoRoot: string, branch: string, opts: SyncOptions): Promise<SyncOutcome> {
  const git = createGit(opts.budget);
  const skip = filtered(branch, opts);
  if (skip) return skip;
  const target = await resolveRemote(git, repoRoot, branch);
  if (!target) return noRemote(branch);
  const fetched = await fetchRemoteBranch(git, repoRoot, target, branch, opts);
  if (!fetched.ok) return fetched.outcome;

  const base = { branch, remote: target.remote, remoteBranch: target.remoteBranch };
  const localRef = `refs/heads/${branch}`;
  if (!(await refSha(git, repoRoot, localRef))) {
    // Paseo creates the local branch from the remote; the fetch is all that was needed.
    return makeOutcome(fetched.before === fetched.after ? "up-to-date" : "synced", { ...base, usedRemoteRef: true });
  }
  const counts = await aheadBehind(git, repoRoot, localRef, fetched.remoteRef);
  if (!counts) return compareFailed(git, base);
  const { ahead, behind } = counts;
  if (ahead === 0 && behind === 0) return makeOutcome("up-to-date", base);
  if (ahead > 0 && behind > 0) return makeOutcome("diverged", { ...base, aheadCount: ahead, behindCount: behind });
  if (ahead > 0) return makeOutcome("local-ahead", { ...base, aheadCount: ahead });

  const behindBase = { ...base, behindCount: behind };
  if (!opts.pullLocalWorkspace) return makeOutcome("behind", { ...behindBase, reason: "pull-disabled" });
  if (!git.hasTime(MIN_MUTATION_BUDGET_MS)) {
    return makeOutcome("behind", { ...behindBase, reason: "out-of-time", message: outOfTimeSkip("the fast-forward") });
  }
  const worktree = await checkedOutAt(git, repoRoot, localRef);
  if (worktree) return makeOutcome("behind", { ...behindBase, reason: "checked-out-elsewhere", message: worktree });
  const result = await fastForwardUnchecked(git, repoRoot, branch, fetched.remoteRef);
  if (!result.ok) {
    return makeOutcome("behind", {
      ...behindBase,
      reason: budgetReason(result) ?? "fast-forward-failed",
      message: describeFailure(result, LOCAL_GIT_TIMEOUT_MS),
    });
  }
  return makeOutcome("synced", behindBase);
}

/** `workspace.create.before` with a `directory` source, and manual syncs. */
export async function syncDirectory(directory: string, opts: SyncOptions): Promise<SyncOutcome> {
  const git = createGit(opts.budget);
  const top = await git.run(directory, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) {
    if (budgetReason(top)) return makeOutcome("error", { reason: "out-of-time", message: describeFailure(top, LOCAL_GIT_TIMEOUT_MS) });
    return makeOutcome("skipped", { message: "Not a git repository." });
  }
  const head = await git.run(directory, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (!head.ok) return makeOutcome("skipped", { message: "HEAD is detached." });
  const branch = head.stdout.trim();
  const skip = filtered(branch, opts);
  if (skip) return skip;

  const target = await resolveRemote(git, directory, branch);
  if (!target) return noRemote(branch);
  const fetched = await fetchRemoteBranch(git, directory, target, branch, opts);
  if (!fetched.ok) return fetched.outcome;

  const base = { branch, remote: target.remote, remoteBranch: target.remoteBranch };
  const counts = await aheadBehind(git, directory, "HEAD", fetched.remoteRef);
  if (!counts) return compareFailed(git, base);
  const { ahead, behind } = counts;
  if (ahead === 0 && behind === 0) return makeOutcome("up-to-date", base);
  if (ahead > 0 && behind > 0) return makeOutcome("diverged", { ...base, aheadCount: ahead, behindCount: behind });
  if (ahead > 0) return makeOutcome("local-ahead", { ...base, aheadCount: ahead });

  const behindBase = { ...base, behindCount: behind };
  if (!opts.pullLocalWorkspace) return makeOutcome("behind", { ...behindBase, reason: "pull-disabled" });
  if (!git.hasTime(MIN_MUTATION_BUDGET_MS)) {
    return makeOutcome("behind", { ...behindBase, reason: "out-of-time", message: outOfTimeSkip("the fast-forward") });
  }
  if (!(await isClean(git, directory))) return makeOutcome("behind-dirty", behindBase);

  const result = await mergeFastForward(git, directory, fetched.remoteRef);
  if (!result.ok) {
    if (budgetReason(result)) {
      return makeOutcome("behind", { ...behindBase, reason: "out-of-time", message: describeFailure(result, LOCAL_GIT_TIMEOUT_MS) });
    }
    return makeOutcome("behind-dirty", { ...behindBase, message: describeFailure(result, LOCAL_GIT_TIMEOUT_MS) });
  }
  return makeOutcome("synced", behindBase);
}

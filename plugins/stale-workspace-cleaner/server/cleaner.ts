import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { ArchivedEntry, CleanupReport } from "../shared/rpc";
import type { CleanupSettingsValues } from "../shared/settings";
import {
  type Containment,
  checkTrackedClean,
  checkWorktreeSafety,
  headContainment,
  pruneWorktrees,
  resolveMainRepoRoot,
  type WorktreeSafety,
  type WorktreeSafetyOptions,
} from "./git";
import { describeError, logError, logInfo } from "./log";
import { readWorkspaceRecords, type WorkspaceRecord } from "./metadata";
import { type MergedPr, type MergedPrLookup, MergedPrResolver } from "./pr";

export type PaseoApi = PluginHandlerContext["paseo"];
type PaseoWorkspace = Awaited<ReturnType<PaseoApi["workspaces"]["list"]>>["entries"][number];
type PaseoAgent = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number]["agent"];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const PAGE_LIMIT = 100;
const MAX_PAGES = 100;
const ACTIVE_AGENT_STATUSES = new Set<PaseoAgent["status"]>(["running", "initializing"]);

export type CleanupTrigger = "manual" | "scheduled";

export class CleanupAbortedError extends Error {
  constructor() {
    super("Cleanup aborted because the plugin stopped");
  }
}

export class IncompleteListingError extends Error {
  constructor(what: string, detail: string) {
    super(`Incomplete ${what} listing: ${detail}`);
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new CleanupAbortedError();
}

/** Side effects the cleaner needs besides the Paseo SDK. Tests replace them. */
export interface CleanupDeps {
  readRecords(): Promise<Map<string, WorkspaceRecord>>;
  checkSafety(cwd: string, options: WorktreeSafetyOptions): Promise<WorktreeSafety>;
  checkTrackedClean(cwd: string, signal: AbortSignal | undefined): Promise<WorktreeSafety>;
  lookupMergedPr(cwd: string): Promise<MergedPrLookup>;
  headContainment(cwd: string, oid: string, signal: AbortSignal | undefined): Promise<Containment>;
  resolveRepoRoot(cwd: string, signal: AbortSignal | undefined): Promise<string | null>;
  pruneWorktrees(repoRoot: string, signal: AbortSignal | undefined): Promise<{ ok: true } | { ok: false; message: string }>;
}

function defaultDeps(signal: AbortSignal | undefined): CleanupDeps {
  // One resolver per run caches the merged PR list once per repository.
  const resolver = new MergedPrResolver({ signal });
  return {
    readRecords: readWorkspaceRecords,
    checkSafety: checkWorktreeSafety,
    checkTrackedClean,
    lookupMergedPr: (cwd) => resolver.lookup(cwd),
    headContainment,
    resolveRepoRoot: resolveMainRepoRoot,
    pruneWorktrees,
  };
}

// ---------------------------------------------------------------------------
// Listing

interface Page<Entry> {
  entries: Entry[];
  pageInfo: { hasMore: boolean; nextCursor: string | null };
}

/**
 * Reads every page or throws. A partial listing could hide a running agent or
 * newer activity, so incomplete enumeration aborts the run before any archive.
 */
async function listAllPages<Entry>(
  what: string,
  fetchPage: (cursor: string | undefined) => Promise<Page<Entry>>,
  signal: AbortSignal | undefined,
): Promise<Entry[]> {
  const entries: Entry[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    throwIfAborted(signal);
    const result = await fetchPage(cursor);
    entries.push(...result.entries);
    if (!result.pageInfo.hasMore) return entries;
    const next = result.pageInfo.nextCursor;
    if (!next) throw new IncompleteListingError(what, "more pages reported without a cursor");
    if (seenCursors.has(next)) throw new IncompleteListingError(what, "pagination cursor repeated");
    seenCursors.add(next);
    cursor = next;
  }
  throw new IncompleteListingError(what, `exceeded ${MAX_PAGES} pages of ${PAGE_LIMIT}`);
}

function listAllWorkspaces(paseo: PaseoApi, signal: AbortSignal | undefined): Promise<PaseoWorkspace[]> {
  return listAllPages(
    "workspace",
    (cursor) => paseo.workspaces.list({ page: { limit: PAGE_LIMIT, cursor } }),
    signal,
  );
}

async function listAllAgents(paseo: PaseoApi, signal: AbortSignal | undefined): Promise<PaseoAgent[]> {
  const entries = await listAllPages(
    "agent",
    (cursor) =>
      paseo.agents.list({
        // Archived and background agents still count as recent activity in a workspace.
        filter: { includeArchived: true, includeBackground: true, includeInternal: true },
        page: { limit: PAGE_LIMIT, cursor },
      }),
    signal,
  );
  return entries.map((entry) => entry.agent);
}

// ---------------------------------------------------------------------------
// Evaluation

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

function newestTimestamp(values: ReadonlyArray<string | null | undefined>): number | null {
  let newest: number | null = null;
  for (const value of values) {
    const time = parseTime(value);
    if (time !== null && (newest === null || time > newest)) newest = time;
  }
  return newest;
}

export interface WorkspaceView {
  id: string;
  name: string;
  cwd: string | null;
  kind: string | null;
  pinnedAt: string | null;
  archivingAt: string | null;
  archivedAt: string | null;
  running: boolean;
  createdAt: string | null;
  /** Workspace-level activity timestamps, which Paseo may bulk-update for local checkouts. */
  activityTimestamps: Array<string | null | undefined>;
}

export function describeWorkspace(workspace: PaseoWorkspace, record: WorkspaceRecord | undefined): WorkspaceView {
  // Prefer SDK fields; fall back to the persisted record when a field is absent.
  return {
    id: workspace.id,
    name: workspace.title?.trim() || workspace.name || workspace.id,
    cwd: workspace.workspaceDirectory || record?.cwd || null,
    kind: workspace.workspaceKind ?? record?.kind ?? null,
    pinnedAt: workspace.pinnedAt !== undefined ? workspace.pinnedAt : (record?.pinnedAt ?? null),
    archivingAt: workspace.archivingAt ?? null,
    archivedAt: record?.archivedAt ?? null,
    running: workspace.status === "running" || workspace.setupStatus === "running",
    createdAt: workspace.createdAt || record?.createdAt || null,
    activityTimestamps: [workspace.activityAt, workspace.lastUserMessageAt, record?.updatedAt],
  };
}

function agentsForWorkspace(agents: readonly PaseoAgent[], view: WorkspaceView): PaseoAgent[] {
  // Older agents may lack workspaceId; attribute them by exact working directory.
  return agents.filter((agent) =>
    agent.workspaceId ? agent.workspaceId === view.id : view.cwd !== null && agent.cwd === view.cwd,
  );
}

function agentTimestamps(agents: readonly PaseoAgent[]): Array<string | null | undefined> {
  return agents.flatMap((agent) => [
    agent.updatedAt,
    agent.lastUserMessageAt,
    agent.attentionTimestamp,
    agent.createdAt,
  ]);
}

/**
 * Newest activity for a workspace. Paseo rewrites `updatedAt` on every local
 * checkout of a repository when one of them switches branches, so a local
 * checkout uses its agents' timestamps only, and its creation time when it has
 * no agents.
 */
export function lastActivityOf(view: WorkspaceView, agents: readonly PaseoAgent[]): number | null {
  if (view.kind === "local_checkout") {
    return agents.length > 0 ? newestTimestamp(agentTimestamps(agents)) : parseTime(view.createdAt);
  }
  return newestTimestamp([...view.activityTimestamps, view.createdAt, ...agentTimestamps(agents)]);
}

export interface MergedMatch {
  pr: MergedPr;
  repoRoot: string | null;
}

type Evaluation =
  | { kind: "ignore" }
  | { kind: "skip"; reason: string }
  | { kind: "eligible"; cause: "merged-pr" | "stale"; inactiveDays: number; pr: MergedPr | null };

/** Merged PR past its grace period, for a workspace that existed before the merge. */
function mergedEligible(
  view: WorkspaceView,
  merged: MergedMatch | null,
  settings: CleanupSettingsValues,
  now: Date,
): boolean {
  if (!merged || !settings.autoArchiveMergedPrs) return false;
  const mergedAt = parseTime(merged.pr.mergedAt);
  const createdAt = parseTime(view.createdAt);
  if (mergedAt === null || createdAt === null) return false;
  // A workspace created after the merge is new work on a reused branch name, or a review checkout.
  if (createdAt > mergedAt) return false;
  return now.getTime() - mergedAt >= settings.mergedPrGraceHours * HOUR_MS;
}

/** Every check except git safety. `ignore` means the workspace is fresh or already archived. */
export function evaluate(
  view: WorkspaceView,
  agents: readonly PaseoAgent[],
  settings: CleanupSettingsValues,
  now: Date,
  trigger: CleanupTrigger,
  merged: MergedMatch | null,
): Evaluation {
  if (view.archivedAt || view.archivingAt) return { kind: "ignore" };
  const lastActivity = lastActivityOf(view, agents);
  const idleMs = lastActivity === null ? null : now.getTime() - lastActivity;
  const inactiveDays = idleMs === null ? 0 : Math.max(0, Math.floor(idleMs / DAY_MS));
  const isMerged = mergedEligible(view, merged, settings, now);
  const isStale = idleMs !== null && idleMs >= settings.inactiveDays * DAY_MS;

  if (!isMerged && !isStale) {
    if (lastActivity === null) return { kind: "skip", reason: "no activity timestamp available" };
    // Fresh workspaces are only counted in scannedCount, not reported.
    return { kind: "ignore" };
  }

  if (view.pinnedAt) return { kind: "skip", reason: "pinned" };
  const activeAgent = agents.find((agent) => ACTIVE_AGENT_STATUSES.has(agent.status));
  if (activeAgent) return { kind: "skip", reason: `agent ${activeAgent.id} is ${activeAgent.status}` };
  if (view.running) return { kind: "skip", reason: "workspace is running" };
  if (view.kind === "local_checkout") {
    if (!settings.includeLocalCheckouts) {
      return { kind: "skip", reason: "local checkout (enable Include local checkouts to archive)" };
    }
  } else if (view.kind !== "worktree") {
    return { kind: "skip", reason: `workspace kind ${view.kind ?? "unknown"} is not a worktree` };
  }

  if (isMerged && merged) return { kind: "eligible", cause: "merged-pr", inactiveDays, pr: merged.pr };
  if (trigger === "scheduled" && !settings.autoArchiveStale) {
    return { kind: "skip", reason: `inactive ${inactiveDays}d; automatic archiving of stale workspaces is off` };
  }
  return { kind: "eligible", cause: "stale", inactiveDays, pr: null };
}

// ---------------------------------------------------------------------------
// Run

interface RunContext {
  settings: CleanupSettingsValues;
  trigger: CleanupTrigger;
  signal: AbortSignal | undefined;
  deps: CleanupDeps;
  clock: () => Date;
}

/**
 * Finds a merged PR whose head contains this worktree's HEAD. Only worktrees
 * qualify: a local checkout switches branches, so its current branch says
 * nothing about whether the workspace is finished.
 */
async function detectMerged(view: WorkspaceView, ctx: RunContext): Promise<MergedMatch | null> {
  if (!ctx.settings.autoArchiveMergedPrs) return null;
  if (view.kind !== "worktree" || !view.cwd || view.archivedAt || view.archivingAt) return null;
  const lookup = await ctx.deps.lookupMergedPr(view.cwd);
  if (!lookup.pr) return null;
  const { pr } = lookup;
  if (!pr.headRefOid) {
    logInfo("workspace.merged_ignored", { workspaceId: view.id, pr: pr.number, reason: "no head commit" });
    return null;
  }
  // HEAD must be the PR head or behind it; later commits are follow-up work on the branch.
  const containment = await ctx.deps.headContainment(view.cwd, pr.headRefOid, ctx.signal);
  if (containment.kind !== "equal" && containment.kind !== "ancestor") {
    logInfo("workspace.merged_ignored", {
      workspaceId: view.id,
      pr: pr.number,
      reason: containment.kind === "unknown" ? containment.message : "HEAD has commits after the PR head",
    });
    return null;
  }
  return { pr, repoRoot: lookup.repoRoot };
}

async function checkGit(
  view: WorkspaceView,
  evaluation: Extract<Evaluation, { kind: "eligible" }>,
  ctx: RunContext,
): Promise<string | null> {
  if (!ctx.settings.skipDirtyWorktrees) {
    // Merged PR archival never waits for inactivity, so tracked edits always block it.
    if (evaluation.cause !== "merged-pr") return null;
    if (!view.cwd) return "no working directory to verify";
    const tracked = await ctx.deps.checkTrackedClean(view.cwd, ctx.signal);
    return tracked.safe ? null : tracked.reason;
  }
  if (!view.cwd) return "no working directory to verify";
  const safety = await ctx.deps.checkSafety(view.cwd, {
    signal: ctx.signal,
    ignoredUntrackedFiles: ctx.settings.ignoredUntrackedFiles,
    mergedPr: evaluation.pr ? { number: evaluation.pr.number, headRefOid: evaluation.pr.headRefOid } : null,
  });
  return safety.safe ? null : safety.reason;
}

type Assessment =
  | { kind: "ignore" }
  | { kind: "skip"; reason: string }
  | { kind: "eligible"; evaluation: Extract<Evaluation, { kind: "eligible" }>; merged: MergedMatch | null };

async function assess(
  view: WorkspaceView,
  agents: readonly PaseoAgent[],
  now: Date,
  ctx: RunContext,
): Promise<Assessment> {
  const merged = await detectMerged(view, ctx);
  const evaluation = evaluate(view, agents, ctx.settings, now, ctx.trigger, merged);
  if (evaluation.kind !== "eligible") return evaluation;
  const gitReason = await checkGit(view, evaluation, ctx);
  if (gitReason) return { kind: "skip", reason: gitReason };
  return { kind: "eligible", evaluation, merged };
}

/**
 * Re-reads one workspace, its agents, and its git state right before archiving.
 * Returns a skip reason when anything changed since the scan.
 */
async function recheckBeforeArchive(
  paseo: PaseoApi,
  workspaceId: string,
  cause: "merged-pr" | "stale",
  ctx: RunContext,
): Promise<{ ok: true; workspace: PaseoWorkspace } | { ok: false; reason: string }> {
  const workspace = await paseo.workspaces.ref(workspaceId).refresh();
  if (!workspace) return { ok: false, reason: "workspace no longer listed before archive" };
  const [agents, records] = await Promise.all([listAllAgents(paseo, ctx.signal), ctx.deps.readRecords()]);
  const view = describeWorkspace(workspace, records.get(workspaceId));
  const assessment = await assess(view, agentsForWorkspace(agents, view), ctx.clock(), ctx);
  if (assessment.kind === "ignore") {
    return { ok: false, reason: "changed before archive: new activity or already archiving" };
  }
  if (assessment.kind === "skip") return { ok: false, reason: `changed before archive: ${assessment.reason}` };
  if (assessment.evaluation.cause !== cause) {
    return { ok: false, reason: "changed before archive: merged pull request state changed" };
  }
  return { ok: true, workspace };
}

export function describeCause(evaluation: Extract<Evaluation, { kind: "eligible" }>): string {
  return evaluation.cause === "merged-pr" && evaluation.pr
    ? `Merged PR #${evaluation.pr.number}`
    : `Inactive ${evaluation.inactiveDays}d`;
}

export interface RunCleanupOptions {
  paseo: PaseoApi;
  settings: CleanupSettingsValues;
  dryRun: boolean;
  /** Scheduled runs respect `autoArchiveStale`; manual runs always include stale workspaces. */
  trigger?: CleanupTrigger;
  signal?: AbortSignal;
  /** Fixed clock for the scan and the pre-archive recheck. Defaults to the current time. */
  now?: Date;
  deps?: Partial<CleanupDeps>;
}

export async function runCleanup(options: RunCleanupOptions): Promise<CleanupReport> {
  const { paseo, settings, dryRun, signal } = options;
  const trigger = options.trigger ?? "manual";
  const fixedNow = options.now;
  const clock = fixedNow ? () => fixedNow : () => new Date();
  const now = clock();
  const ctx: RunContext = { settings, trigger, signal, clock, deps: { ...defaultDeps(signal), ...options.deps } };
  const report: CleanupReport = {
    dryRun,
    ranAt: now.toISOString(),
    scannedCount: 0,
    archived: [],
    skipped: [],
    errors: [],
    prunedRepos: [],
  };

  logInfo("run.start", {
    dryRun,
    trigger,
    inactiveDays: settings.inactiveDays,
    autoArchiveStale: settings.autoArchiveStale,
    autoArchiveMergedPrs: settings.autoArchiveMergedPrs,
    mergedPrGraceHours: settings.mergedPrGraceHours,
    skipDirtyWorktrees: settings.skipDirtyWorktrees,
    includeLocalCheckouts: settings.includeLocalCheckouts,
  });

  throwIfAborted(signal);
  const [workspaces, agents, records] = await Promise.all([
    listAllWorkspaces(paseo, signal),
    listAllAgents(paseo, signal),
    ctx.deps.readRecords(),
  ]);
  report.scannedCount = workspaces.length;
  // Main repositories whose worktrees were archived, to prune once each at the end.
  const pruneRoots = new Set<string>();

  for (const workspace of workspaces) {
    throwIfAborted(signal);
    const view = describeWorkspace(workspace, records.get(workspace.id));
    const skip = (reason: string) => {
      report.skipped.push({ workspaceId: view.id, name: view.name, reason });
      logInfo("workspace.skipped", { workspaceId: view.id, name: view.name, reason });
    };

    let assessment: Assessment;
    try {
      assessment = await assess(view, agentsForWorkspace(agents, view), now, ctx);
    } catch (error) {
      if (error instanceof CleanupAbortedError) throw error;
      throwIfAborted(signal);
      skip(`check failed: ${describeError(error)}`);
      continue;
    }
    if (assessment.kind === "ignore") continue;
    if (assessment.kind === "skip") {
      skip(assessment.reason);
      continue;
    }

    const { evaluation, merged } = assessment;
    const entry: ArchivedEntry = {
      workspaceId: view.id,
      name: view.name,
      cwd: view.cwd ?? "",
      inactiveDays: evaluation.inactiveDays,
      cause: evaluation.cause,
      reason: describeCause(evaluation),
      prNumber: evaluation.pr?.number ?? null,
    };
    if (dryRun) {
      report.archived.push(entry);
      logInfo("workspace.would_archive", entry);
      continue;
    }

    try {
      const recheck = await recheckBeforeArchive(paseo, view.id, evaluation.cause, ctx);
      if (!recheck.ok) {
        skip(recheck.reason);
        continue;
      }
      // Resolve the main repository before archive removes the worktree directory.
      const repoRoot =
        view.kind === "worktree" && view.cwd
          ? (merged?.repoRoot ?? (await ctx.deps.resolveRepoRoot(view.cwd, signal)))
          : null;
      throwIfAborted(signal);
      const result = await paseo.workspaces.ref(recheck.workspace).archive();
      if (result.error) {
        report.errors.push({ workspaceId: view.id, name: view.name, message: result.error });
        logError("workspace.archive_failed", { workspaceId: view.id, message: result.error });
        continue;
      }
      report.archived.push(entry);
      if (repoRoot) pruneRoots.add(repoRoot);
      logInfo("workspace.archived", entry);
    } catch (error) {
      // Incomplete listings and aborts stop the whole run instead of continuing.
      if (error instanceof CleanupAbortedError || error instanceof IncompleteListingError) throw error;
      const message = describeError(error);
      report.errors.push({ workspaceId: view.id, name: view.name, message });
      logError("workspace.archive_failed", { workspaceId: view.id, message });
    }
  }

  for (const repoRoot of pruneRoots) {
    // Best effort: a failed prune leaves stale admin entries but loses nothing.
    try {
      const result = await ctx.deps.pruneWorktrees(repoRoot, signal);
      if (result.ok) {
        report.prunedRepos.push(repoRoot);
        logInfo("worktree.pruned", { repoRoot });
      } else {
        logError("worktree.prune_failed", { repoRoot, message: result.message });
      }
    } catch (error) {
      logError("worktree.prune_failed", { repoRoot, message: describeError(error) });
    }
  }

  logInfo("run.finish", {
    dryRun,
    trigger,
    scanned: report.scannedCount,
    archived: report.archived.length,
    skipped: report.skipped.length,
    errors: report.errors.length,
    pruned: report.prunedRepos.length,
  });
  return report;
}

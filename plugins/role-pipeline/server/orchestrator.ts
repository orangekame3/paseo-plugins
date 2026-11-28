// Pipeline coordination: Implement -> QA -> fix loop -> Ready for Git Ops, one run per workspace.
// Every side effect (agents, git, cards, metadata) is injected so tests drive every branch without
// a Paseo daemon. Only type imports here: tests load this file directly with Node.
import type {
  PipelineMode,
  PipelineRole,
  PipelineRun,
  PipelineStage,
  PipelineStatus,
  PipelineWorker,
  Verdict,
} from "../shared/contracts";

export interface TurnResult {
  status: "idle" | "error" | "permission" | "timeout";
  error: string | null;
  lastMessage: string | null;
}

/** One live worker agent. */
export interface WorkerHandle {
  readonly agentId: string;
  /** Waits for the turn the worker was created with. */
  waitForFinish(timeoutMs: number): Promise<TurnResult>;
  /** Sends a follow-up prompt to the same agent and waits for that turn. */
  run(prompt: string, timeoutMs: number): Promise<TurnResult>;
  /** Assistant text of the latest turn, or null. */
  latestText(): Promise<string | null>;
  /**
   * Tries to stop a running turn. Resolves true only when the worker is confirmed to have no active
   * turn afterwards; false (or a rejection) means it may still be running.
   */
  interrupt(): Promise<boolean>;
  /** True while the worker has an active turn or a pending permission. */
  isBusy(): Promise<boolean>;
}

export interface GitContext {
  available: boolean;
  branch: string | null;
  statusLines: string[];
  totalChanged: number;
  shortstat: string | null;
}

export type RoleLookup =
  | { ok: true; profileId: string; profileName: string; config: unknown }
  | { ok: false; error: string };

export interface CreateWorkerInput {
  role: PipelineRole;
  runId: string;
  title: string;
  prompt: string;
  config: unknown;
  background: boolean;
  parentAgentId: string | null;
}

/** Per-request access to Paseo. Built by the server entry with that request's API. */
export interface PipelineEnvironment {
  resolveRole(role: PipelineRole): Promise<RoleLookup>;
  gitContext(): Promise<GitContext>;
  createWorker(input: CreateWorkerInput): Promise<WorkerHandle>;
  /** Returns a handle for an existing worker, or null when it is gone or archived. */
  reuseWorker(agentId: string): Promise<WorkerHandle | null>;
  /** Appends or replaces the run's timeline card on the triggering agent. */
  publishCard(run: PipelineRun): Promise<void>;
  writeMetadata(run: PipelineRun): Promise<void>;
}

export interface PipelineRunSettings {
  maxFixRounds: number;
  stageTimeoutMinutes: number;
  runWorkersInBackground: boolean;
}

export interface ParsedVerdictLike {
  verdict: Verdict;
  summary: string;
}

export interface CoordinatorDeps {
  parseVerdict(timelineText: string | null, lastMessage: string | null): ParsedVerdictLike;
  /** Runs per workspace kept in memory, newest first. */
  maxHistory?: number;
  /** Extra time past the stage timeout before the coordinator stops waiting on its own. */
  guardGraceMs?: number;
  /** Longest wait for a worker interrupt during cancel, timeout, or shutdown. */
  interruptWaitMs?: number;
  /** Delay between checks on a worker that is waiting for a permission or input. */
  attentionPollMs?: number;
  /** Delay between checks on a worker whose stop was not confirmed. */
  unresolvedPollMs?: number;
  now?: () => Date;
  newRunId?: () => string;
  log?: (message: string, error?: unknown) => void;
}

export type StartResult =
  | { started: true; run: PipelineRun; done: Promise<void> }
  | { started: false; reason: string; done: Promise<void> };

export interface StartRequest {
  mode: "qa" | "ship";
  workspaceId: string;
  triggerAgentId: string | null;
  task: string | null;
  settings: PipelineRunSettings;
  env: PipelineEnvironment;
}

export interface FixRequest {
  workspaceId: string;
  triggerAgentId: string | null;
  settings: PipelineRunSettings;
  env: PipelineEnvironment;
}

export interface GitOpsRequest {
  workspaceId: string;
  triggerAgentId: string | null;
  instructions: string | null;
  settings: PipelineRunSettings;
  env: PipelineEnvironment;
}

export const BUSY_MESSAGE = "A pipeline is already running in this workspace. Cancel it or wait for it to finish.";
export const SHUTDOWN_MESSAGE = "Stopped because the plugin shut down.";
export const CANCELLED_MESSAGE = "Cancelled.";
export const READY_MESSAGE = "Ready for Git Ops.";
export function unresolvedMessage(agentId: string): string {
  return `Could not confirm that worker ${agentId} stopped, so the workspace stays locked until it is idle. Open it in Paseo to stop it, or cancel again.`;
}

export function lingeringBusyMessage(agentId: string): string {
  return `Worker ${agentId} from the last run may still be running, so the workspace is locked. Open it in Paseo to stop it, or cancel to try stopping it again.`;
}

export const PENDING_CREATION_MESSAGE =
  "A worker was still being created when the run stopped, so the workspace stays locked until it is confirmed stopped.";
export const PENDING_CREATION_BUSY_MESSAGE =
  "A worker from the last run is still being created, so the workspace is locked until it can be stopped. Try again shortly.";

export const NO_VERDICT_MESSAGE =
  "The reviewer did not end with VERDICT: APPROVE or VERDICT: CHANGES_REQUESTED. Read the findings and decide, or run a fix round.";

const ROLE_NAMES: Record<PipelineRole, string> = {
  implementer: "Implementer",
  reviewer: "Reviewer & QA",
  gitOps: "Git Ops",
};

const FIXABLE_STATUSES: readonly PipelineStatus[] = ["changes_requested", "needs_review"];

class PipelineAbort extends Error {
  constructor() {
    super("aborted");
    this.name = "PipelineAbort";
  }
}

/** Rejects with PipelineAbort as soon as `signal` aborts. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(new PipelineAbort());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new PipelineAbort());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** Resolves with `fallback` when `promise` takes longer than `ms`. The timer stops when `signal` aborts. */
function withDeadline<T>(promise: Promise<T>, ms: number, fallback: () => T, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => resolve(fallback()), ms);
    signal?.addEventListener("abort", () => clearTimeout(timer), { once: true });
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

// ---------------------------------------------------------------------------------------------
// Prompts. Every worker prompt forbids commits, pushes, branches, and pull requests except the
// Git Ops handoff, which does only what the user asked.

const NO_GIT_RULE =
  "Do NOT run git commit, git push, git branch, git checkout -b, git switch -c, or open pull requests. Git operations are handled by a separate Git Ops step after review.";

export function formatGitContext(git: GitContext): string {
  if (!git.available) return "Git: not available for this workspace.";
  const lines = [`Branch: ${git.branch ?? "unknown"}`];
  lines.push(git.shortstat ? `Diff vs HEAD: ${git.shortstat}` : "Diff vs HEAD: no tracked changes");
  if (git.totalChanged === 0) {
    lines.push("git status --porcelain: clean");
  } else {
    lines.push(`git status --porcelain (${git.totalChanged} entries):`);
    for (const line of git.statusLines) lines.push(`  ${line}`);
    if (git.totalChanged > git.statusLines.length) lines.push(`  ... ${git.totalChanged - git.statusLines.length} more`);
  }
  return lines.join("\n");
}

const VERDICT_INSTRUCTIONS = [
  "Finish your reply with your concrete findings (file paths, what is wrong, how to fix it), then a final line that is exactly one of:",
  "VERDICT: APPROVE",
  "VERDICT: CHANGES_REQUESTED",
  "Use CHANGES_REQUESTED when anything must change before the work can be committed.",
].join("\n");

export function implementPrompt(task: string, git: GitContext): string {
  return [
    "You are the Implementer in a Role Pipeline run.",
    "",
    "Task:",
    task,
    "",
    "Workspace state before you start:",
    formatGitContext(git),
    "",
    "Rules:",
    "- Implement the task in this workspace and keep the change focused on it.",
    "- Run the project's relevant typecheck, lint, and tests when they exist, and fix what you break.",
    `- ${NO_GIT_RULE}`,
    "- When you finish, reply with a short summary of what you changed and how you verified it.",
  ].join("\n");
}

export function qaPrompt(input: { task: string | null; focus: string | null; git: GitContext; priorFindings?: string | null }): string {
  const parts = ["You are the Reviewer & QA in a Role Pipeline run.", ""];
  if (input.task) parts.push("The Implementer was asked to do this task:", input.task, "");
  if (input.focus) parts.push("Review focus from the user:", input.focus, "");
  if (input.priorFindings) parts.push("Findings from the previous review round:", input.priorFindings, "");
  parts.push(
    "Current workspace state:",
    formatGitContext(input.git),
    "",
    "Rules:",
    "- Review the uncommitted changes independently. Read the diff yourself (for example git diff HEAD and git status); do not rely on summaries.",
    "- Run the relevant checks and tests and report their results.",
    "- Do not modify project files. Report problems instead of fixing them.",
    `- ${NO_GIT_RULE}`,
    "",
    VERDICT_INSTRUCTIONS,
  );
  return parts.join("\n");
}

export function fixPrompt(input: { task: string | null; findings: string | null; round: number; maxRounds: number | null; git: GitContext }): string {
  const roundLabel = input.maxRounds === null ? `fix round ${input.round}` : `fix round ${input.round} of ${input.maxRounds}`;
  const parts = [`The Reviewer & QA requested changes (${roundLabel}).`, ""];
  if (input.task) parts.push("Original task:", input.task, "");
  parts.push(
    "Findings to address:",
    input.findings?.trim() || "(The reviewer gave no details. Re-check the task requirements and the failing checks.)",
    "",
    "Current workspace state:",
    formatGitContext(input.git),
    "",
    "Rules:",
    "- Address every finding, rerun the relevant checks, and reply with a summary of what you changed.",
    `- ${NO_GIT_RULE}`,
  );
  return parts.join("\n");
}

export function recheckPrompt(input: { round: number; maxRounds: number | null; git: GitContext }): string {
  const roundLabel = input.maxRounds === null ? `fix round ${input.round}` : `fix round ${input.round} of ${input.maxRounds}`;
  return [
    `The Implementer addressed your findings (${roundLabel}).`,
    "",
    "Current workspace state:",
    formatGitContext(input.git),
    "",
    "Re-review the current uncommitted changes, rerun the relevant checks, and verify that each earlier finding is resolved. Report any new problems.",
    "- Do not modify project files.",
    `- ${NO_GIT_RULE}`,
    "",
    VERDICT_INSTRUCTIONS,
  ].join("\n");
}

export function gitOpsPrompt(input: { task: string | null; summary: string | null; instructions: string | null; git: GitContext }): string {
  const parts = ["You are Git Ops for a Role Pipeline run. The Reviewer & QA approved the uncommitted changes in this workspace.", ""];
  if (input.task) parts.push("Task that was implemented:", input.task, "");
  if (input.summary) parts.push("Review summary:", input.summary, "");
  parts.push("Current workspace state:", formatGitContext(input.git), "");
  parts.push(
    "Instructions from the user:",
    input.instructions?.trim() || "None given. Stage the approved changes and create one commit with a clear, conventional commit message. Do not push.",
    "",
    "Rules:",
    "- Perform only the Git steps the instructions ask for.",
    "- Never push, force-push, or open a pull request unless the instructions explicitly ask for it.",
    "- Do not modify project files.",
    "- Reply with the commands you ran and their results.",
  );
  return parts.join("\n");
}

function titleFor(role: PipelineRole, text: string | null): string {
  const base = ROLE_NAMES[role];
  const detail = (text ?? "").replace(/\s+/g, " ").trim();
  if (!detail) return base;
  return `${base}: ${detail.length > 48 ? `${detail.slice(0, 47)}…` : detail}`;
}

// ---------------------------------------------------------------------------------------------

type StepStop = { stop: true; status: PipelineStatus; message: string; attentionAgentId?: string | null };
type StepOk = { stop: false };

interface LingeringWorker {
  worker: WorkerHandle;
  env: PipelineEnvironment;
  timer: ReturnType<typeof setTimeout> | null;
  checking: Promise<boolean> | null;
}

/** A createWorker call that was still in flight when its run was cancelled. */
interface PendingCreation {
  promise: Promise<WorkerHandle>;
  role: PipelineRole;
  info: { profileId: string; profileName: string };
  env: PipelineEnvironment;
}

interface ActiveRun {
  runId: string | null;
  controller: AbortController;
  done: Promise<void>;
  /** Set after the run ended with a worker that may still be running; the lock is kept. */
  lingering: LingeringWorker | null;
  /** Set after the run ended while a worker was still being created; the lock is kept. */
  pendingCreation: PendingCreation | null;
}

interface RunContext {
  run: PipelineRun;
  env: PipelineEnvironment;
  settings: PipelineRunSettings;
  timeoutMs: number;
  signal: AbortSignal;
  workers: Partial<Record<PipelineRole, WorkerHandle>>;
  lookups: Partial<Record<PipelineRole, RoleLookup & { ok: true }>>;
  current: WorkerHandle | null;
  lastTurn: TurnResult | null;
  /** A worker whose stop was not confirmed. The workspace stays locked until it is idle. */
  unresolved: WorkerHandle | null;
  /** A worker creation still in flight when the run was cancelled. */
  pendingCreation: Omit<PendingCreation, "env"> | null;
}

export function createPipelineCoordinator(deps: CoordinatorDeps) {
  const now = deps.now ?? (() => new Date());
  const maxHistory = deps.maxHistory ?? 10;
  const guardGraceMs = deps.guardGraceMs ?? 30_000;
  const interruptWaitMs = deps.interruptWaitMs ?? 5_000;
  const attentionPollMs = deps.attentionPollMs ?? 3_000;
  const unresolvedPollMs = deps.unresolvedPollMs ?? 5_000;
  let counter = 0;
  const newRunId =
    deps.newRunId ??
    (() => `${now().getTime().toString(36)}-${(++counter).toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  const log = deps.log ?? ((message: string, error?: unknown) => console.error(`[role-pipeline] ${message}`, error ?? ""));

  const history = new Map<string, PipelineRun[]>();
  const active = new Map<string, ActiveRun>();
  const sinkChains = new Map<string, Promise<void>>();
  const listeners = new Set<(workspaceId: string, runs: PipelineRun[]) => void>();
  const pending = new Set<Promise<void>>();
  let disposed = false;

  const safely = async (label: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      log(`${label} failed`, error);
    }
  };

  function notify(workspaceId: string) {
    const runs = history.get(workspaceId) ?? [];
    for (const listener of [...listeners]) {
      try {
        listener(workspaceId, runs);
      } catch (error) {
        log("Pipeline listener failed", error);
      }
    }
  }

  /** Stores the run, tells listeners, and queues card and metadata writes in order per workspace. */
  function publish(run: PipelineRun, env: PipelineEnvironment) {
    const runs = [...(history.get(run.workspaceId) ?? [])];
    const index = runs.findIndex((candidate) => candidate.runId === run.runId);
    if (index >= 0) runs[index] = run;
    else runs.unshift(run);
    history.set(run.workspaceId, runs.slice(0, maxHistory));
    notify(run.workspaceId);
    const chain = (sinkChains.get(run.workspaceId) ?? Promise.resolve()).then(async () => {
      // After shutdown the Paseo session may be gone; skip writes instead of failing loudly.
      if (disposed && run.status === "running") return;
      await safely("Writing workspace metadata", () => env.writeMetadata(run));
      if (run.triggerAgentId) await safely("Appending timeline card", () => env.publishCard(run));
    });
    sinkChains.set(run.workspaceId, chain);
  }

  function update(ctx: RunContext, patch: Partial<PipelineRun>) {
    ctx.run = { ...ctx.run, ...patch, updatedAt: now().toISOString() };
    publish(ctx.run, ctx.env);
  }

  function finish(ctx: RunContext, status: PipelineStatus, message: string | null, extra: Partial<PipelineRun> = {}) {
    const at = now().toISOString();
    // Runs that stop early keep their stage so clients can show where they stopped.
    const stopped = status === "failed" || status === "cancelled";
    const stage = stopped ? ctx.run.stage : "done";
    ctx.run = { ...ctx.run, ...extra, status, stage, message, updatedAt: at, finishedAt: at };
    publish(ctx.run, ctx.env);
  }

  /** Tries to stop `worker`. True only when the stop is confirmed within the deadline. */
  async function stopWorker(worker: WorkerHandle): Promise<boolean> {
    const attempt = worker.interrupt().then(
      (stopped) => stopped === true,
      (error) => {
        log("Interrupting worker failed", error);
        return false;
      },
    );
    return withDeadline(attempt, interruptWaitMs, () => false);
  }

  /** Stops the context's worker and remembers it when the stop is not confirmed. */
  async function interrupt(ctx: RunContext, worker: WorkerHandle | null) {
    if (!worker) return;
    if (!(await stopWorker(worker))) ctx.unresolved = worker;
  }

  /** Evaluates a finished turn. Timeouts interrupt the worker so it does not keep writing. */
  async function judge(ctx: RunContext, role: PipelineRole, worker: WorkerHandle, result: TurnResult): Promise<StepOk | StepStop> {
    const label = ROLE_NAMES[role];
    if (result.status === "idle") return { stop: false };
    if (result.status === "timeout" || result.status === "permission") {
      // A permission still pending when the stage budget ran out counts as a timeout.
      await interrupt(ctx, worker);
      return { stop: true, status: "failed", message: `${label} did not finish within ${ctx.settings.stageTimeoutMinutes} min.` };
    }
    return { stop: true, status: "failed", message: `${label} stopped with an error: ${result.error ?? "unknown error"}` };
  }

  /** Waits for a worker turn, bounded by `budgetMs` plus grace and by cancellation. */
  function awaitTurn(ctx: RunContext, turn: Promise<TurnResult>, budgetMs: number): Promise<TurnResult> {
    const guarded = withDeadline(
      turn,
      budgetMs + guardGraceMs,
      () => ({ status: "timeout" as const, error: null, lastMessage: null }),
      ctx.signal,
    );
    return abortable(guarded, ctx.signal);
  }

  /** Cancellable delay. */
  function pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal.aborted) return reject(new PipelineAbort());
      const onAbort = () => {
        clearTimeout(timer);
        reject(new PipelineAbort());
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  /**
   * Waits for a turn to finish. A worker that stops for a permission or input keeps the workspace
   * reserved: the run is published as paused_attention, then the worker is checked again until it
   * finishes, the stage budget runs out, or the run is cancelled. When it finishes, the run resumes.
   */
  async function settleTurn(ctx: RunContext, role: PipelineRole, worker: WorkerHandle, start: () => Promise<TurnResult>): Promise<TurnResult> {
    const deadline = now().getTime() + ctx.timeoutMs;
    let result = await awaitTurnSafely(ctx, role, start, ctx.timeoutMs);
    while (result.status === "permission") {
      if (ctx.run.status !== "paused_attention" || ctx.run.attentionAgentId !== worker.agentId) {
        update(ctx, {
          status: "paused_attention",
          attentionAgentId: worker.agentId,
          message: `${ROLE_NAMES[role]} is waiting for a permission or input. Open the worker to respond; the pipeline continues when it finishes.`,
        });
      }
      const remaining = deadline - now().getTime();
      if (remaining <= 0) break;
      await pause(Math.min(attentionPollMs, remaining), ctx.signal);
      const left = Math.max(1, deadline - now().getTime());
      result = await awaitTurnSafely(ctx, role, () => worker.waitForFinish(left), left);
    }
    if (ctx.run.status === "paused_attention") update(ctx, { status: "running", attentionAgentId: null, message: null });
    return result;
  }

  function recordWorker(ctx: RunContext, role: PipelineRole, worker: WorkerHandle, info: { profileId: string; profileName: string }) {
    const entry: PipelineWorker = { role, agentId: worker.agentId, profileId: info.profileId, profileName: info.profileName };
    const workers = ctx.run.workers.filter((existing) => !(existing.role === role && existing.agentId === worker.agentId));
    workers.push(entry);
    update(ctx, { workers });
  }

  /** Creates a worker for `role` with its first prompt and waits for that turn. */
  async function spawnAndWait(ctx: RunContext, role: PipelineRole, prompt: string, titleText: string | null): Promise<StepOk | StepStop> {
    const lookup = ctx.lookups[role];
    if (!lookup) return { stop: true, status: "failed", message: `No profile resolved for ${ROLE_NAMES[role]}.` };
    let worker: WorkerHandle;
    const creating = ctx.env.createWorker({
      role,
      runId: ctx.run.runId,
      title: titleFor(role, titleText),
      prompt,
      config: lookup.config,
      background: ctx.settings.runWorkersInBackground,
      parentAgentId: ctx.run.triggerAgentId,
    });
    try {
      worker = await abortable(creating, ctx.signal);
    } catch (error) {
      if (error instanceof PipelineAbort) {
        // The worker may still appear: the run keeps the workspace until creation settles and the
        // late worker is confirmed stopped.
        ctx.pendingCreation = { promise: creating, role, info: lookup };
        throw error;
      }
      return { stop: true, status: "failed", message: `Could not start ${ROLE_NAMES[role]}: ${errorText(error)}` };
    }
    ctx.workers[role] = worker;
    ctx.current = worker;
    recordWorker(ctx, role, worker, lookup);
    const result = await settleTurn(ctx, role, worker, () => worker.waitForFinish(ctx.timeoutMs));
    ctx.lastTurn = result;
    return judge(ctx, role, worker, result);
  }

  /** Sends a follow-up prompt to an existing worker and waits for that turn. */
  async function promptAndWait(ctx: RunContext, role: PipelineRole, worker: WorkerHandle, prompt: string): Promise<StepOk | StepStop> {
    ctx.current = worker;
    const result = await settleTurn(ctx, role, worker, () => worker.run(prompt, ctx.timeoutMs));
    ctx.lastTurn = result;
    return judge(ctx, role, worker, result);
  }

  async function awaitTurnSafely(
    ctx: RunContext,
    role: PipelineRole,
    start: () => Promise<TurnResult>,
    budgetMs: number,
  ): Promise<TurnResult> {
    try {
      return await awaitTurn(ctx, Promise.resolve().then(start), budgetMs);
    } catch (error) {
      if (error instanceof PipelineAbort) throw error;
      return { status: "error", error: `${ROLE_NAMES[role]} turn failed: ${errorText(error)}`, lastMessage: null };
    }
  }

  async function readGit(ctx: RunContext): Promise<GitContext> {
    try {
      return await abortable(ctx.env.gitContext(), ctx.signal);
    } catch (error) {
      if (error instanceof PipelineAbort) throw error;
      log("Reading git context failed", error);
      return { available: false, branch: null, statusLines: [], totalChanged: 0, shortstat: null };
    }
  }

  /** Runs one review turn (new or follow-up) and records the verdict. */
  async function reviewStep(
    ctx: RunContext,
    prompt: string,
    titleText: string | null,
  ): Promise<StepStop | { stop: false; verdict: Verdict; summary: string }> {
    update(ctx, { stage: "qa" });
    const existing = ctx.workers.reviewer;
    const step = existing ? await promptAndWait(ctx, "reviewer", existing, prompt) : await spawnAndWait(ctx, "reviewer", prompt, titleText);
    if (step.stop) return step;
    const reviewer = ctx.workers.reviewer!;
    let text: string | null = null;
    try {
      text = await abortable(reviewer.latestText(), ctx.signal);
    } catch (error) {
      if (error instanceof PipelineAbort) throw error;
      log("Reading reviewer reply failed", error);
    }
    const parsed = deps.parseVerdict(text, ctx.lastTurn?.lastMessage ?? null);
    update(ctx, { verdict: parsed.verdict, summary: parsed.summary || null });
    return { stop: false, verdict: parsed.verdict, summary: parsed.summary };
  }

  function concludeReview(ctx: RunContext, verdict: Verdict, exhaustedMessage: string | null) {
    if (verdict === "approve") return finish(ctx, "approved", READY_MESSAGE);
    if (verdict === "unknown") return finish(ctx, "needs_review", NO_VERDICT_MESSAGE);
    return finish(ctx, "changes_requested", exhaustedMessage ?? "The reviewer requested changes. Run a fix round or fix them yourself.");
  }

  /** Fix -> re-review loop until approval, an unknown verdict, or the round limit. */
  async function fixLoop(ctx: RunContext, firstVerdict: Verdict, firstSummary: string, limit: number) {
    let verdict = firstVerdict;
    let findings = firstSummary;
    let roundsThisRun = 0;
    while (verdict === "changes_requested" && roundsThisRun < limit) {
      roundsThisRun += 1;
      const round = ctx.run.fixRound + 1;
      update(ctx, { stage: "fix", fixRound: round });
      const git = await readGit(ctx);
      const maxRounds = ctx.run.mode === "fix" ? null : ctx.run.maxFixRounds;
      const prompt = fixPrompt({ task: ctx.run.task, findings, round, maxRounds, git });
      const implementer = ctx.workers.implementer;
      const step = implementer
        ? await promptAndWait(ctx, "implementer", implementer, prompt)
        : await spawnAndWait(ctx, "implementer", prompt, ctx.run.task);
      if (step.stop) return finish(ctx, step.status, step.message, { attentionAgentId: step.attentionAgentId ?? null });

      const recheckGit = await readGit(ctx);
      const reviewPrompt = ctx.workers.reviewer
        ? recheckPrompt({ round, maxRounds, git: recheckGit })
        : qaPrompt({ task: ctx.run.task, focus: null, git: recheckGit, priorFindings: findings });
      const review = await reviewStep(ctx, reviewPrompt, ctx.run.task);
      if (review.stop) return finish(ctx, review.status, review.message, { attentionAgentId: review.attentionAgentId ?? null });
      verdict = review.verdict;
      findings = review.summary;
    }
    const exhausted =
      verdict === "changes_requested" && ctx.run.mode !== "fix"
        ? limit === 0
          ? "The reviewer requested changes. Automatic fix rounds are off; run a fix round or fix them yourself."
          : `The reviewer still requests changes after ${limit} fix round${limit === 1 ? "" : "s"}. Inspect the findings or run another fix round.`
        : null;
    concludeReview(ctx, verdict, exhausted);
  }

  async function executeShip(ctx: RunContext) {
    const task = ctx.run.task ?? "";
    update(ctx, { stage: "implement" });
    const git = await readGit(ctx);
    const implemented = await spawnAndWait(ctx, "implementer", implementPrompt(task, git), task);
    if (implemented.stop) return finish(ctx, implemented.status, implemented.message, { attentionAgentId: implemented.attentionAgentId ?? null });
    const reviewGit = await readGit(ctx);
    const review = await reviewStep(ctx, qaPrompt({ task, focus: null, git: reviewGit }), task);
    if (review.stop) return finish(ctx, review.status, review.message, { attentionAgentId: review.attentionAgentId ?? null });
    await fixLoop(ctx, review.verdict, review.summary, ctx.run.maxFixRounds);
  }

  async function executeQa(ctx: RunContext, focus: string | null) {
    const git = await readGit(ctx);
    const review = await reviewStep(ctx, qaPrompt({ task: null, focus, git }), focus);
    if (review.stop) return finish(ctx, review.status, review.message, { attentionAgentId: review.attentionAgentId ?? null });
    concludeReview(ctx, review.verdict, null);
  }

  async function executeFix(ctx: RunContext, findings: string | null) {
    // A manual round always runs, even when the last verdict was unknown.
    await fixLoop(ctx, "changes_requested", findings ?? "", 1);
  }

  async function executeGitOps(ctx: RunContext, approved: PipelineRun, instructions: string | null) {
    update(ctx, { stage: "gitops" });
    const git = await readGit(ctx);
    const prompt = gitOpsPrompt({ task: approved.task, summary: approved.summary, instructions, git });
    const step = await spawnAndWait(ctx, "gitOps", prompt, instructions || approved.task);
    if (step.stop) return finish(ctx, step.status, step.message, { attentionAgentId: step.attentionAgentId ?? null });
    let text: string | null = null;
    try {
      text = await abortable(ctx.workers.gitOps!.latestText(), ctx.signal);
    } catch (error) {
      if (error instanceof PipelineAbort) throw error;
      log("Reading Git Ops reply failed", error);
    }
    const summary = deps.parseVerdict(text, ctx.lastTurn?.lastMessage ?? null).summary || null;
    finish(ctx, "completed", "Git Ops finished. Check the worker's reply for what it ran.", { summary });
  }

  const refuse = (reason: string): StartResult => ({ started: false, reason, done: Promise.resolve() });

  /** Frees a lingering workspace once its worker is confirmed stopped, and says so on the run. */
  function releaseLingering(workspaceId: string, entry: ActiveRun) {
    const lingering = entry.lingering;
    if (!lingering) return;
    if (lingering.timer) clearTimeout(lingering.timer);
    entry.lingering = null;
    if (active.get(workspaceId) === entry) active.delete(workspaceId);
    const run = (history.get(workspaceId) ?? []).find((candidate) => candidate.runId === entry.runId);
    if (run && run.unresolvedWorkerId) {
      const base = (run.message ?? "").replace(unresolvedMessage(run.unresolvedWorkerId), "").trim();
      publish(
        {
          ...run,
          unresolvedWorkerId: null,
          message: `${base} The worker has stopped and the workspace is free again.`.trim(),
          updatedAt: now().toISOString(),
        },
        lingering.env,
      );
    }
  }

  /** Replaces the stored copy of the entry's run with `patch` applied and publishes it. */
  function patchStoredRun(workspaceId: string, entry: ActiveRun, env: PipelineEnvironment, patch: (run: PipelineRun) => Partial<PipelineRun>) {
    const run = (history.get(workspaceId) ?? []).find((candidate) => candidate.runId === entry.runId);
    if (run) publish({ ...run, ...patch(run), updatedAt: now().toISOString() }, env);
  }

  /**
   * Waits for a creation that outlived its cancelled run. A failed creation or a confirmed stop frees
   * the workspace; an unconfirmed stop hands the late worker to the lingering-worker checks.
   */
  function watchCreation(workspaceId: string, entry: ActiveRun) {
    const creation = entry.pendingCreation;
    if (!creation) return;
    const stillOwned = () => !disposed && active.get(workspaceId) === entry && entry.pendingCreation === creation;
    const freeWorkspace = (note: string) => {
      entry.pendingCreation = null;
      active.delete(workspaceId);
      patchStoredRun(workspaceId, entry, creation.env, (run) => ({
        message: `${(run.message ?? "").replace(PENDING_CREATION_MESSAGE, "").trim()} ${note}`.trim(),
      }));
    };
    creation.promise.then(
      async (late) => {
        if (!stillOwned()) {
          void stopWorker(late);
          return;
        }
        const stopped = await stopWorker(late);
        if (!stillOwned()) return;
        const worker: PipelineWorker = { role: creation.role, agentId: late.agentId, ...creation.info };
        if (stopped) {
          entry.pendingCreation = null;
          active.delete(workspaceId);
          patchStoredRun(workspaceId, entry, creation.env, (run) => ({
            workers: [...run.workers, worker],
            message: `${(run.message ?? "").replace(PENDING_CREATION_MESSAGE, "").trim()} The worker created after cancel was stopped and the workspace is free again.`.trim(),
          }));
          return;
        }
        entry.pendingCreation = null;
        patchStoredRun(workspaceId, entry, creation.env, (run) => ({
          workers: [...run.workers, worker],
          unresolvedWorkerId: late.agentId,
          message: `${(run.message ?? "").replace(PENDING_CREATION_MESSAGE, "").trim()} ${unresolvedMessage(late.agentId)}`.trim(),
        }));
        entry.lingering = { worker: late, env: creation.env, timer: null, checking: null };
        scheduleLingerCheck(workspaceId, entry);
      },
      (error) => {
        log("Worker creation after cancel failed", error);
        if (stillOwned()) freeWorkspace("The worker being created never started, and the workspace is free again.");
      },
    );
  }

  /** Checks once whether a lingering worker is idle; releases the workspace when it is. */
  function checkLingering(workspaceId: string, entry: ActiveRun): Promise<boolean> {
    const lingering = entry.lingering;
    if (!lingering) return Promise.resolve(true);
    lingering.checking ??= withDeadline(
      lingering.worker.isBusy().then(
        (busy) => !busy,
        (error) => {
          log("Checking worker status failed", error);
          return false;
        },
      ),
      interruptWaitMs,
      () => false,
    ).then((idle) => {
      lingering.checking = null;
      if (idle && entry.lingering === lingering) releaseLingering(workspaceId, entry);
      return idle;
    });
    return lingering.checking;
  }

  function scheduleLingerCheck(workspaceId: string, entry: ActiveRun) {
    const lingering = entry.lingering;
    if (!lingering || disposed) return;
    lingering.timer = setTimeout(() => {
      lingering.timer = null;
      void checkLingering(workspaceId, entry).then((idle) => {
        if (!idle && entry.lingering === lingering) scheduleLingerCheck(workspaceId, entry);
      });
    }, unresolvedPollMs);
  }

  /**
   * Reserves the workspace synchronously, prepares (profile lookup, worker reuse), then runs `body`
   * detached. Preparation failures release the workspace and return the reason.
   */
  async function launch(
    workspaceId: string,
    env: PipelineEnvironment,
    settings: PipelineRunSettings,
    prepare: (signal: AbortSignal) => Promise<
      | { ok: false; reason: string }
      | {
          ok: true;
          run: Omit<PipelineRun, "runId" | "workspaceId" | "status" | "startedAt" | "updatedAt" | "finishedAt" | "attentionAgentId" | "unresolvedWorkerId" | "maxFixRounds">;
          lookups: RunContext["lookups"];
          workers: RunContext["workers"];
          body: (ctx: RunContext) => Promise<void>;
        }
    >,
  ): Promise<StartResult> {
    if (disposed) return refuse(SHUTDOWN_MESSAGE);
    const existing = active.get(workspaceId);
    if (existing?.pendingCreation) return refuse(PENDING_CREATION_BUSY_MESSAGE);
    if (existing?.lingering) {
      // A worker from an earlier run may still be writing; start only once it is confirmed idle.
      const idle = await checkLingering(workspaceId, existing);
      if (!idle) return refuse(lingeringBusyMessage(existing.lingering?.worker.agentId ?? "unknown"));
      if (disposed) return refuse(SHUTDOWN_MESSAGE);
    }
    if (active.has(workspaceId)) return refuse(BUSY_MESSAGE);
    const controller = new AbortController();
    let release!: () => void;
    const reservation: ActiveRun = {
      runId: null,
      controller,
      done: new Promise<void>((resolve) => (release = resolve)),
      lingering: null,
      pendingCreation: null,
    };
    active.set(workspaceId, reservation);

    let prepared: Awaited<ReturnType<typeof prepare>>;
    try {
      prepared = await prepare(controller.signal);
    } catch (error) {
      prepared = { ok: false, reason: error instanceof PipelineAbort ? CANCELLED_MESSAGE : errorText(error) };
    }
    if (!prepared.ok || controller.signal.aborted || disposed) {
      if (active.get(workspaceId) === reservation) active.delete(workspaceId);
      release();
      const reason = disposed ? SHUTDOWN_MESSAGE : controller.signal.aborted ? CANCELLED_MESSAGE : prepared.ok ? CANCELLED_MESSAGE : prepared.reason;
      return refuse(reason);
    }

    const startedAt = now().toISOString();
    const ctx: RunContext = {
      run: {
        ...prepared.run,
        runId: newRunId(),
        workspaceId,
        status: "running",
        maxFixRounds: settings.maxFixRounds,
        attentionAgentId: null,
        unresolvedWorkerId: null,
        startedAt,
        updatedAt: startedAt,
        finishedAt: null,
      },
      env,
      settings,
      timeoutMs: settings.stageTimeoutMinutes * 60_000,
      signal: controller.signal,
      workers: prepared.workers,
      lookups: prepared.lookups,
      current: null,
      lastTurn: null,
      unresolved: null,
      pendingCreation: null,
    };
    reservation.runId = ctx.run.runId;
    publish(ctx.run, env);
    const initial = ctx.run;
    const body = prepared.body;

    const done = (async () => {
      try {
        await body(ctx);
      } catch (error) {
        if (error instanceof PipelineAbort) {
          await interrupt(ctx, ctx.current);
          finish(ctx, "cancelled", disposed ? SHUTDOWN_MESSAGE : CANCELLED_MESSAGE, { attentionAgentId: null });
        } else {
          log("Pipeline failed", error);
          finish(ctx, "failed", `Pipeline failed: ${errorText(error)}`);
        }
      }
      if (ctx.run.status === "running") finish(ctx, "failed", "Pipeline ended without a result.");
      if (ctx.pendingCreation) {
        const creation = ctx.pendingCreation;
        if (disposed) {
          // Shutdown does not wait; a worker that still appears gets one stop attempt.
          creation.promise.then((late) => stopWorker(late)).catch(() => {});
        } else {
          reservation.pendingCreation = { ...creation, env };
          ctx.run = {
            ...ctx.run,
            message: `${ctx.run.message ?? ""} ${PENDING_CREATION_MESSAGE}`.trim(),
            updatedAt: now().toISOString(),
          };
          publish(ctx.run, env);
        }
      }
      if (ctx.unresolved && !disposed) {
        // The worker may still be writing: keep the workspace locked and say which worker it is.
        const agentId = ctx.unresolved.agentId;
        ctx.run = {
          ...ctx.run,
          unresolvedWorkerId: agentId,
          message: `${ctx.run.message ?? ""} ${unresolvedMessage(agentId)}`.trim(),
          updatedAt: now().toISOString(),
        };
        publish(ctx.run, env);
        reservation.lingering = { worker: ctx.unresolved, env, timer: null, checking: null };
      }
      // Settle only after the final card and metadata are written.
      await sinkChains.get(workspaceId);
    })().finally(() => {
      if (reservation.pendingCreation && !disposed && active.get(workspaceId) === reservation) {
        watchCreation(workspaceId, reservation);
      } else if (reservation.lingering && !disposed && active.get(workspaceId) === reservation) {
        scheduleLingerCheck(workspaceId, reservation);
      } else if (active.get(workspaceId) === reservation) {
        active.delete(workspaceId);
      }
      release();
    });
    const tracked = done.finally(() => pending.delete(tracked));
    pending.add(tracked);
    return { started: true, run: initial, done };
  }

  async function lookupRoles(env: PipelineEnvironment, roles: readonly PipelineRole[], signal: AbortSignal) {
    const lookups: RunContext["lookups"] = {};
    for (const role of roles) {
      const lookup = await abortable(env.resolveRole(role), signal);
      if (!lookup.ok) return { ok: false as const, reason: lookup.error };
      lookups[role] = lookup;
    }
    return { ok: true as const, lookups };
  }

  function latestRun(workspaceId: string, predicate: (run: PipelineRun) => boolean = () => true): PipelineRun | null {
    return (history.get(workspaceId) ?? []).find(predicate) ?? null;
  }

  return {
    start(request: StartRequest): Promise<StartResult> {
      const task = request.task?.trim() || null;
      if (request.mode === "ship" && !task) return Promise.resolve(refuse("Describe the task to ship, for example /ship add a dark mode toggle."));
      const roles: PipelineRole[] = request.mode === "ship" ? ["implementer", "reviewer"] : ["reviewer"];
      return launch(request.workspaceId, request.env, request.settings, async (signal) => {
        const found = await lookupRoles(request.env, roles, signal);
        if (!found.ok) return found;
        return {
          ok: true,
          lookups: found.lookups,
          workers: {},
          run: {
            mode: request.mode as PipelineMode,
            stage: (request.mode === "ship" ? "implement" : "qa") as PipelineStage,
            task,
            fixRound: 0,
            verdict: null,
            summary: null,
            message: null,
            workers: [],
            triggerAgentId: request.triggerAgentId,
            parentRunId: null,
          },
          body: (ctx) => (request.mode === "ship" ? executeShip(ctx) : executeQa(ctx, task)),
        };
      });
    },

    runFixRound(request: FixRequest): Promise<StartResult> {
      const previous = latestRun(request.workspaceId, (run) => run.mode !== "gitops");
      if (!previous || !FIXABLE_STATUSES.includes(previous.status)) {
        return Promise.resolve(refuse("A fix round needs a finished review that requested changes or gave no verdict."));
      }
      return launch(request.workspaceId, request.env, request.settings, async (signal) => {
        const workers: RunContext["workers"] = {};
        const lookups: RunContext["lookups"] = {};
        const reused: PipelineWorker[] = [];
        for (const role of ["implementer", "reviewer"] as const) {
          const prior = [...previous.workers].reverse().find((worker) => worker.role === role);
          let handle: WorkerHandle | null = null;
          if (prior) {
            try {
              handle = await abortable(request.env.reuseWorker(prior.agentId), signal);
            } catch (error) {
              if (error instanceof PipelineAbort) throw error;
              log("Reusing worker failed", error);
            }
          }
          if (handle && prior) {
            workers[role] = handle;
            reused.push(prior);
            continue;
          }
          const lookup = await abortable(request.env.resolveRole(role), signal);
          if (!lookup.ok) return { ok: false, reason: lookup.error };
          lookups[role] = lookup;
        }
        return {
          ok: true,
          lookups,
          workers,
          run: {
            mode: "fix" as PipelineMode,
            stage: "fix" as PipelineStage,
            task: previous.task,
            fixRound: previous.fixRound,
            verdict: previous.verdict,
            summary: previous.summary,
            message: null,
            workers: reused,
            triggerAgentId: request.triggerAgentId ?? previous.triggerAgentId,
            parentRunId: previous.runId,
          },
          body: (ctx) => executeFix(ctx, previous.summary),
        };
      });
    },

    handoffGitOps(request: GitOpsRequest): Promise<StartResult> {
      const approved = latestRun(request.workspaceId, (run) => run.mode !== "gitops");
      if (!approved || approved.status !== "approved") {
        return Promise.resolve(refuse("Git Ops handoff needs an approved pipeline run in this workspace. Run QA or Ship first."));
      }
      const instructions = request.instructions?.trim() || null;
      return launch(request.workspaceId, request.env, request.settings, async (signal) => {
        const found = await lookupRoles(request.env, ["gitOps"], signal);
        if (!found.ok) return found;
        return {
          ok: true,
          lookups: found.lookups,
          workers: {},
          run: {
            mode: "gitops" as PipelineMode,
            stage: "gitops" as PipelineStage,
            task: instructions ?? approved.task,
            fixRound: approved.fixRound,
            verdict: approved.verdict,
            summary: approved.summary,
            message: null,
            workers: [],
            triggerAgentId: request.triggerAgentId ?? approved.triggerAgentId,
            parentRunId: approved.runId,
          },
          body: (ctx) => executeGitOps(ctx, approved, instructions),
        };
      });
    },

    /**
     * Aborts the workspace's run and waits until it is marked cancelled. For a run that ended with a
     * worker whose stop was not confirmed, tries to stop that worker again and frees the workspace
     * once it is confirmed stopped.
     */
    async cancel(workspaceId: string): Promise<{ cancelled: boolean; reason?: string }> {
      const run = active.get(workspaceId);
      if (!run) return { cancelled: false, reason: "No pipeline is running in this workspace." };
      if (run.pendingCreation) return { cancelled: false, reason: PENDING_CREATION_BUSY_MESSAGE };
      if (run.lingering) {
        const lingering = run.lingering;
        if ((await stopWorker(lingering.worker)) || (await checkLingering(workspaceId, run))) {
          releaseLingering(workspaceId, run);
          return { cancelled: true };
        }
        return { cancelled: false, reason: lingeringBusyMessage(lingering.worker.agentId) };
      }
      run.controller.abort();
      await run.done.catch(() => {});
      // The run may have ended with a worker it could not confirm stopped.
      const left = run.lingering as LingeringWorker | null;
      if (left) return { cancelled: false, reason: lingeringBusyMessage(left.worker.agentId) };
      if (run.pendingCreation as PendingCreation | null) return { cancelled: true, reason: PENDING_CREATION_MESSAGE };
      return { cancelled: true };
    },

    isRunning(workspaceId: string): boolean {
      return active.has(workspaceId);
    },

    runs(workspaceId: string): PipelineRun[] {
      return [...(history.get(workspaceId) ?? [])];
    },

    snapshot(workspaceId?: string): Record<string, PipelineRun[]> {
      if (workspaceId) return { [workspaceId]: [...(history.get(workspaceId) ?? [])] };
      return Object.fromEntries([...history.entries()].map(([id, runs]) => [id, [...runs]]));
    },

    /** Calls `listener` after every change of a workspace's runs. Returns the unsubscribe function. */
    subscribe(listener: (workspaceId: string, runs: PipelineRun[]) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Aborts every run, waits for them to settle, then flushes queued writes. */
    async dispose(): Promise<void> {
      disposed = true;
      for (const run of active.values()) {
        run.controller.abort();
        if (run.lingering?.timer) clearTimeout(run.lingering.timer);
      }
      await Promise.allSettled([...pending, ...[...active.values()].map((run) => run.done)]);
      await Promise.allSettled([...sinkChains.values()]);
      for (const run of active.values()) if (run.lingering?.timer) clearTimeout(run.lingering.timer);
      active.clear();
      listeners.clear();
    },
  };
}

export type PipelineCoordinator = ReturnType<typeof createPipelineCoordinator>;

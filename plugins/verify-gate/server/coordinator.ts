// Run coordination: one live run per workspace, generation tokens, status map, and card updates.
// Every side effect is injected so the test runner can drive it without Paseo or a shell.
import type {
  CommandSource,
  VerificationCard,
  VerificationFollowup,
  VerificationStatus,
  WorkspaceVerificationStatus,
} from "../shared/contracts";

export type RunTrigger = "auto" | "manual";

export interface RunPlan {
  kind: "run";
  command: string;
  commandSource: CommandSource;
  cwd: string;
}

export interface RunSkip {
  kind: "skip";
  reason: string;
}

export interface ExecResult {
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  output: string;
  droppedBytes: number;
  spawnError: string | null;
  durationMs: number;
}

/** Where a run reports. Built per request so it can hold that request's Paseo API. */
export interface RunSink {
  appendCard(runId: string, card: VerificationCard): Promise<void>;
  writeMetadata(status: WorkspaceVerificationStatus): Promise<void>;
}

/** What a finished run hands to `RunRequest.onFinished`. */
export interface RunOutcome {
  runId: string;
  workspaceId: string;
  agentId: string | null;
  trigger: RunTrigger;
  finalStatus: VerificationStatus;
  /** False when a newer run claimed the workspace or the plugin shut down. */
  ownsStatus: boolean;
  /** The final card as appended. */
  card: VerificationCard;
  /** Live ownership check for work that awaits after the run finished. */
  isCurrent(): boolean;
}

export interface RunRequest {
  workspaceId: string;
  agentId: string | null;
  trigger: RunTrigger;
  timeoutMs: number;
  sink: RunSink;
  /** Resolves the command and decides whether to run at all. */
  plan(signal: AbortSignal): Promise<RunPlan | RunSkip>;
  /**
   * Runs after the final card is published and the workspace is free for the next run. A returned
   * follow-up state replaces the run's card with one that shows it; null leaves the card alone.
   */
  onFinished?(outcome: RunOutcome): Promise<VerificationFollowup | null>;
}

export interface CoordinatorDeps {
  exec(options: { command: string; cwd: string; timeoutMs: number; signal: AbortSignal }): Promise<ExecResult>;
  diffSummary(cwd: string): Promise<string | null>;
  formatOutput(raw: string, alreadyTruncated: boolean): { text: string; truncated: boolean };
  now?: () => Date;
  newRunId?: () => string;
  log?: (message: string, error?: unknown) => void;
}

export type StartResult =
  | { started: true; runId: string; status: WorkspaceVerificationStatus; done: Promise<void> }
  | { started: false; reason: string; done: Promise<void> };

interface ActiveRun {
  runId: string;
  generation: number;
  controller: AbortController;
  /** Settles after the process has exited and the run's final card and status are published. */
  inFlight: Promise<void>;
}

interface MetadataQueue {
  /** The newest status waiting to be written; replaced while it waits, so stale writes are skipped. */
  pending: { sink: RunSink; status: WorkspaceVerificationStatus } | null;
  chain: Promise<void>;
}

export const SUPERSEDED_MESSAGE = "Superseded by a newer verification run in this workspace.";
export const SHUTDOWN_MESSAGE = "Stopped because the plugin shut down.";

export function finalStatusFor(result: ExecResult): VerificationStatus {
  if (result.spawnError) return "error";
  if (result.timedOut) return "timed_out";
  if (result.aborted) return "error";
  return result.exitCode === 0 ? "passed" : "failed";
}

export function createVerifyCoordinator(deps: CoordinatorDeps) {
  const now = deps.now ?? (() => new Date());
  let counter = 0;
  const newRunId =
    deps.newRunId ??
    (() => `${now().getTime().toString(36)}-${(++counter).toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  const log = deps.log ?? ((message: string, error?: unknown) => console.error(`[verify-gate] ${message}`, error ?? ""));

  const statuses = new Map<string, WorkspaceVerificationStatus>();
  /** The executing run per workspace, from its start until its final card is published. */
  const active = new Map<string, ActiveRun>();
  /** Newest request generation per workspace. */
  const requestGenerations = new Map<string, number>();
  /** Generation of the newest request that decided to run. Only that run may publish a final status. */
  const claims = new Map<string, number>();
  const metadataQueues = new Map<string, MetadataQueue>();
  const planning = new Set<AbortController>();
  const pending = new Set<Promise<void>>();
  let disposed = false;

  const safely = async (label: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      log(`${label} failed`, error);
    }
  };

  /** Updates the in-memory status and queues a metadata write. Writes for one workspace run in order. */
  function publishStatus(sink: RunSink, status: WorkspaceVerificationStatus) {
    statuses.set(status.workspaceId, status);
    let queue = metadataQueues.get(status.workspaceId);
    if (!queue) {
      queue = { pending: null, chain: Promise.resolve() };
      metadataQueues.set(status.workspaceId, queue);
    }
    const alreadyQueued = queue.pending !== null;
    queue.pending = { sink, status };
    if (alreadyQueued) return;
    const owner = queue;
    owner.chain = owner.chain.then(async () => {
      const job = owner.pending;
      owner.pending = null;
      if (job) await safely("Writing workspace metadata", () => job.sink.writeMetadata(job.status));
    });
  }

  const skipped = (reason: string): StartResult => ({ started: false, reason, done: Promise.resolve() });

  async function execute(request: RunRequest, generation: number, plan: RunPlan): Promise<StartResult> {
    const { workspaceId, agentId, sink } = request;
    const runId = newRunId();
    const controller = new AbortController();
    const startedAt = now();
    const base = {
      command: plan.command,
      commandSource: plan.commandSource,
      cwd: plan.cwd,
      startedAt: startedAt.toISOString(),
    };
    const status: WorkspaceVerificationStatus = {
      workspaceId,
      runId,
      agentId,
      status: "running",
      command: plan.command,
      commandSource: plan.commandSource,
      startedAt: base.startedAt,
      finishedAt: null,
      durationMs: null,
      exitCode: null,
    };

    const append = (card: VerificationCard) =>
      agentId ? safely("Appending timeline card", () => sink.appendCard(runId, card)) : Promise.resolve();

    const isCurrent = () => !disposed && claims.get(workspaceId) === generation;
    let finalCard: VerificationCard | null = null;
    let finalStatusValue: VerificationStatus = "error";

    const execution = (async () => {
      // The running card lands before the final one because the final append waits on it.
      await append({
        ...base,
        status: "running",
        finishedAt: null,
        durationMs: null,
        exitCode: null,
        diffSummary: null,
        outputTail: "",
        truncated: false,
      });

      let result: ExecResult;
      try {
        result = await deps.exec({ command: plan.command, cwd: plan.cwd, timeoutMs: request.timeoutMs, signal: controller.signal });
      } catch (error) {
        result = {
          exitCode: null,
          timedOut: false,
          aborted: false,
          output: "",
          droppedBytes: 0,
          spawnError: error instanceof Error ? error.message : String(error),
          durationMs: now().getTime() - startedAt.getTime(),
        };
      }

      let diffSummary: string | null = null;
      try {
        diffSummary = await deps.diffSummary(plan.cwd);
      } catch (error) {
        log("Reading diff summary failed", error);
      }

      // A newer run has claimed the workspace (or the plugin stopped): close only this run's card.
      const ownsStatus = !disposed && claims.get(workspaceId) === generation;
      const finishedAt = now();
      let finalStatus = finalStatusFor(result);
      let raw = result.output;
      if (result.spawnError) raw = `${raw}\n${result.spawnError}`;
      if (!ownsStatus) {
        finalStatus = "error";
        raw = `${raw}\n${disposed ? SHUTDOWN_MESSAGE : SUPERSEDED_MESSAGE}`;
      } else if (result.timedOut) {
        raw = `${raw}\nTimed out after ${Math.round(request.timeoutMs / 1000)} s.`;
      }
      const output = deps.formatOutput(raw, result.droppedBytes > 0);
      const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());

      if (ownsStatus) {
        publishStatus(sink, {
          ...status,
          status: finalStatus,
          finishedAt: finishedAt.toISOString(),
          durationMs,
          exitCode: result.exitCode,
        });
      }

      // After shutdown the Paseo session may be gone; skip the append instead of failing loudly.
      if (!disposed) {
        finalCard = {
          ...base,
          status: finalStatus,
          finishedAt: finishedAt.toISOString(),
          durationMs,
          exitCode: result.exitCode,
          diffSummary,
          outputTail: output.text,
          truncated: output.truncated,
        };
        finalStatusValue = finalStatus;
        await append(finalCard);
      }
    })().finally(() => {
      if (active.get(workspaceId)?.runId === runId) active.delete(workspaceId);
    });

    // The follow-up runs outside `inFlight`, so a newer run never waits on an agent prompt.
    const done = execution.then(async () => {
      const card = finalCard;
      if (!request.onFinished || !agentId || !card || disposed) return;
      let followup: VerificationFollowup | null = null;
      try {
        followup = await request.onFinished({
          runId,
          workspaceId,
          agentId,
          trigger: request.trigger,
          finalStatus: finalStatusValue,
          ownsStatus: isCurrent(),
          card,
          isCurrent,
        });
      } catch (error) {
        log("Handling run outcome failed", error);
      }
      if (followup && !disposed) await append({ ...card, followup });
    });

    active.set(workspaceId, { runId, generation, controller, inFlight: execution });
    publishStatus(sink, status);
    const tracked = done.finally(() => pending.delete(tracked));
    pending.add(tracked);
    return { started: true, runId, status, done };
  }

  return {
    /**
     * Plans first and touches nothing when the plan skips, so a skipped request never disturbs a
     * live run. A request that runs aborts the workspace's live run, waits for that process to
     * exit, and only then starts its own command, so at most one command runs per workspace.
     */
    async start(request: RunRequest): Promise<StartResult> {
      if (disposed) return skipped(SHUTDOWN_MESSAGE);
      const { workspaceId } = request;
      const generation = (requestGenerations.get(workspaceId) ?? 0) + 1;
      requestGenerations.set(workspaceId, generation);

      const planController = new AbortController();
      planning.add(planController);
      let plan: RunPlan | RunSkip;
      try {
        plan = await request.plan(planController.signal);
      } catch (error) {
        plan = { kind: "skip", reason: error instanceof Error ? error.message : String(error) };
      } finally {
        planning.delete(planController);
      }
      if (disposed) return skipped(SHUTDOWN_MESSAGE);
      if (plan.kind === "skip") return skipped(plan.reason);
      // A newer request already decided to run.
      if (generation < (claims.get(workspaceId) ?? 0)) return skipped(SUPERSEDED_MESSAGE);

      claims.set(workspaceId, generation);
      const previous = active.get(workspaceId);
      if (previous) {
        previous.controller.abort();
        await previous.inFlight.catch(() => {});
      }
      if (disposed) return skipped(SHUTDOWN_MESSAGE);
      // An even newer request claimed the workspace while the previous process was exiting.
      if (claims.get(workspaceId) !== generation) return skipped(SUPERSEDED_MESSAGE);
      // No other run can have started here: starting requires holding the claim, and this request holds it.
      return execute(request, generation, plan);
    },

    statuses(): Record<string, WorkspaceVerificationStatus> {
      return Object.fromEntries(statuses);
    },

    status(workspaceId: string): WorkspaceVerificationStatus | null {
      return statuses.get(workspaceId) ?? null;
    },

    isRunning(workspaceId: string): boolean {
      return active.has(workspaceId);
    },

    /** Aborts every run, waits for their processes to exit, then flushes queued metadata writes. */
    async dispose(): Promise<void> {
      disposed = true;
      for (const controller of planning) controller.abort();
      for (const run of active.values()) run.controller.abort();
      await Promise.allSettled([...pending]);
      await Promise.allSettled([...metadataQueues.values()].map((queue) => queue.chain));
    },
  };
}

export type VerifyCoordinator = ReturnType<typeof createVerifyCoordinator>;

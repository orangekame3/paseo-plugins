// Warmup coordination: one active run per worktree path, supersede and cancel, records and history.
// Every side effect is injected so tests can drive it without Paseo, a shell, or a real checkout.
import {
  HISTORY_LIMIT,
  MAX_FILES_PER_RUN,
  MAX_REPORTED_ENTRIES,
  type SetupRun,
  type SetupStatus,
  type WarmupRecord,
  type WarmupSummary,
  type WarmupTrigger,
} from "../shared/contracts";
import { resolveSetupCommand } from "../shared/detect-setup";
import { normalizePath } from "../shared/git-worktree";
import { deriveStatus, summarize } from "../shared/presentation";
import type { WorktreeWarmupSettingsValues } from "../shared/settings";
import type { CopyFilesOptions, CopyFilesResult } from "./copy-files";

export interface ExecResult {
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  output: string;
  droppedBytes: number;
  spawnError: string | null;
  durationMs: number;
}

export interface CoordinatorDeps {
  copyFiles(options: CopyFilesOptions): Promise<CopyFilesResult>;
  exec(options: { command: string; cwd: string; timeoutMs: number; signal: AbortSignal }): Promise<ExecResult>;
  /** Names of regular files in the worktree root, used for setup detection. */
  inspectRoot(path: string): Promise<ReadonlySet<string>>;
  formatOutput(raw: string, alreadyTruncated: boolean): { text: string; truncated: boolean };
  /** Called with a snapshot after every change to a record. */
  onUpdate?(record: WarmupRecord): void;
  now?: () => Date;
  newRunId?: () => string;
  log?: (message: string, error?: unknown) => void;
}

/** `settings` follows the setup mode, `force` runs detection even when the mode is off, `skip` never runs setup. */
export type SetupChoice = "settings" | "force" | "skip";

export interface WarmupRequest {
  worktreePath: string;
  sourceCheckout: string | null;
  branch: string | null;
  workspaceId?: string | null;
  trigger: WarmupTrigger;
  /** Copy local files. Ignored when there is no source checkout. */
  copy: boolean;
  setup: SetupChoice;
  /** Resolve `start` only after the setup command finishes. */
  waitForSetup: boolean;
  settings: WorktreeWarmupSettingsValues;
  /**
   * The caller's signal, such as the hook's. It always stops copying; it stops the setup command
   * only when `waitForSetup` is set, because a detached command outlives its caller.
   */
  signal?: AbortSignal;
}

export type StartResult =
  | { started: true; record: WarmupRecord; done: Promise<void> }
  | { started: false; reason: string; done: Promise<void> };

export const SUPERSEDED_MESSAGE = "Stopped by a newer warmup of this worktree.";
export const CANCELLED_MESSAGE = "Cancelled.";
export const SHUTDOWN_MESSAGE = "Stopped because the plugin shut down.";
export const CALLER_ABORTED_MESSAGE = "Stopped because the request that started it was cancelled.";
const MAX_TRACKED_PATHS = 200;

interface ActiveRun {
  generation: number;
  /** Aborts this run, remembering why for the record. The first reason wins. */
  stop(reason: string): void;
  /** Settles once the run's final record is published. */
  finished: Promise<void>;
}

/** A signal that aborts when any of `signals` aborts. Listeners are removed by `release`. */
function linkSignals(signals: (AbortSignal | undefined)[]): { signal: AbortSignal; release: () => void } {
  const present = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  if (present.length === 1) return { signal: present[0], release: () => {} };
  const linked = new AbortController();
  const onAbort = () => linked.abort();
  for (const signal of present) {
    if (signal.aborted) linked.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: linked.signal,
    release: () => {
      for (const signal of present) signal.removeEventListener("abort", onAbort);
    },
  };
}

function setupStatusFor(result: ExecResult): SetupStatus {
  if (result.spawnError) return "error";
  if (result.timedOut) return "timed_out";
  if (result.aborted) return "cancelled";
  return result.exitCode === 0 ? "passed" : "failed";
}

export function createWarmupCoordinator(deps: CoordinatorDeps) {
  const now = deps.now ?? (() => new Date());
  let counter = 0;
  const newRunId =
    deps.newRunId ??
    (() => `${now().getTime().toString(36)}-${(++counter).toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  const log = deps.log ?? ((message: string, error?: unknown) => console.error(`[worktree-warmup] ${message}`, error ?? ""));

  /** Latest record per normalized worktree path, in insertion order for eviction. */
  const records = new Map<string, WarmupRecord>();
  const histories = new Map<string, WarmupSummary[]>();
  const workspacePaths = new Map<string, string>();
  const active = new Map<string, ActiveRun>();
  const latestGeneration = new Map<string, number>();
  const pending = new Set<Promise<void>>();
  let generationCounter = 0;
  let disposed = false;

  /** A workspace linked to `key` before any record existed, such as one created before the worktree hook ran. */
  function linkedWorkspace(key: string): string | null {
    for (const [workspaceId, path] of workspacePaths) if (path === key) return workspaceId;
    return null;
  }

  function emit(record: WarmupRecord) {
    if (!deps.onUpdate) return;
    try {
      deps.onUpdate(structuredClone(record));
    } catch (error) {
      log("Publishing an update failed", error);
    }
  }

  function remember(key: string, record: WarmupRecord) {
    records.delete(key);
    records.set(key, record);
    while (records.size > MAX_TRACKED_PATHS) {
      const oldest = records.keys().next().value as string;
      if (active.has(oldest)) break;
      records.delete(oldest);
      histories.delete(oldest);
      for (const [workspaceId, path] of workspacePaths) if (path === oldest) workspacePaths.delete(workspaceId);
    }
  }

  function pushHistory(key: string, record: WarmupRecord) {
    const list = histories.get(key) ?? [];
    list.unshift(summarize(record));
    histories.set(key, list.slice(0, HISTORY_LIMIT));
  }

  function refreshStatus(record: WarmupRecord, copying = false) {
    record.status = deriveStatus({
      copiedCount: record.copied.length,
      errorCount: record.errors.length,
      setupStatus: record.setup?.status ?? null,
      copying,
    });
  }

  function finish(key: string, record: WarmupRecord, startedAt: Date) {
    const finishedAt = now();
    record.finishedAt = finishedAt.toISOString();
    record.durationMs = finishedAt.getTime() - startedAt.getTime();
    refreshStatus(record);
    pushHistory(key, record);
    emit(record);
  }

  async function runSetup(
    record: WarmupRecord,
    command: { command: string; source: "custom" | "detected"; reason: string },
    signal: AbortSignal,
    timeoutMs: number,
    stopMessage: () => string,
  ) {
    const startedAt = now();
    const setup: SetupRun = {
      ...command,
      status: "running",
      startedAt: startedAt.toISOString(),
      finishedAt: null,
      durationMs: null,
      exitCode: null,
      outputTail: "",
      truncated: false,
      message: null,
    };
    record.setup = setup;
    refreshStatus(record);
    emit(record);

    let result: ExecResult;
    try {
      result = await deps.exec({ command: command.command, cwd: record.worktreePath, timeoutMs, signal });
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
    const output = deps.formatOutput(result.output, result.droppedBytes > 0);
    setup.status = setupStatusFor(result);
    setup.exitCode = result.exitCode;
    setup.durationMs = result.durationMs;
    setup.finishedAt = now().toISOString();
    setup.outputTail = output.text;
    setup.truncated = output.truncated;
    if (setup.status === "error") setup.message = result.spawnError;
    else if (setup.status === "timed_out") setup.message = `Stopped after ${Math.round(timeoutMs / 1000)} seconds.`;
    else if (setup.status === "cancelled") setup.message = stopMessage();
  }

  async function start(request: WarmupRequest): Promise<StartResult> {
    if (disposed) return { started: false, reason: SHUTDOWN_MESSAGE, done: Promise.resolve() };
    const key = normalizePath(request.worktreePath);
    const generation = ++generationCounter;
    latestGeneration.set(key, generation);

    // Supersede the run in flight for this worktree and wait until it has fully stopped.
    const previous = active.get(key);
    if (previous) {
      previous.stop(SUPERSEDED_MESSAGE);
      await previous.finished;
    }
    if (disposed) return { started: false, reason: SHUTDOWN_MESSAGE, done: Promise.resolve() };
    if (latestGeneration.get(key) !== generation) {
      return { started: false, reason: SUPERSEDED_MESSAGE, done: Promise.resolve() };
    }

    const controller = new AbortController();
    let stopReason: string | null = null;
    const stop = (reason: string) => {
      stopReason ??= reason;
      controller.abort();
    };
    let resolveFinished!: () => void;
    const finished = new Promise<void>((resolve) => (resolveFinished = resolve));
    active.set(key, { generation, stop, finished });

    const prior = records.get(key);
    const workspaceId = request.workspaceId ?? prior?.workspaceId ?? linkedWorkspace(key);
    if (workspaceId) workspacePaths.set(workspaceId, key);
    const startedAt = now();
    const record: WarmupRecord = {
      runId: newRunId(),
      worktreePath: key,
      sourceCheckout: request.sourceCheckout ? normalizePath(request.sourceCheckout) : null,
      branch: request.branch,
      workspaceId,
      trigger: request.trigger,
      status: "running",
      startedAt: startedAt.toISOString(),
      finishedAt: null,
      durationMs: null,
      copyRequested: request.copy,
      copied: [],
      skipped: [],
      errors: [],
      omittedEntries: 0,
      setup: null,
      message: null,
    };
    remember(key, record);
    emit(record);

    const settings = request.settings;
    const callerSignal = request.signal;
    const stopMessage = () => stopReason ?? (callerSignal?.aborted ? CALLER_ABORTED_MESSAGE : CANCELLED_MESSAGE);

    // Phase 1: copy, bounded by the caller's signal as well as this run's controller.
    try {
      if (request.copy && !record.sourceCheckout) {
        record.message = "No source checkout to copy from.";
      } else if (request.copy) {
        const copySignal = linkSignals([controller.signal, callerSignal]);
        const result = await deps.copyFiles({
          sourceCheckout: record.sourceCheckout as string,
          worktreePath: record.worktreePath,
          patterns: settings.copyPatterns,
          excludePatterns: settings.excludePatterns,
          overwriteExisting: settings.overwriteExisting,
          maxFileBytes: settings.maxFileSizeKb * 1024,
          maxFiles: MAX_FILES_PER_RUN,
          signal: copySignal.signal,
        }).finally(copySignal.release);
        record.copied = result.copied.slice(0, MAX_FILES_PER_RUN);
        record.skipped = result.skipped.slice(0, MAX_REPORTED_ENTRIES);
        record.errors = result.errors.slice(0, MAX_REPORTED_ENTRIES);
        record.omittedEntries =
          Math.max(0, result.skipped.length - MAX_REPORTED_ENTRIES) + Math.max(0, result.errors.length - MAX_REPORTED_ENTRIES);
        if (result.cancelled) {
          record.errors.push({ path: "", message: `Copy stopped. ${stopMessage()}` });
        }
      }
    } catch (error) {
      log("Copying files failed", error);
      record.errors.push({ path: "", message: error instanceof Error ? error.message : String(error) });
    }

    // Phase 2: resolve the setup command unless this run was already stopped.
    let command: { command: string; source: "custom" | "detected"; reason: string } | null = null;
    const stoppedEarly = controller.signal.aborted || (request.waitForSetup && callerSignal?.aborted === true);
    if (request.setup !== "skip" && !stoppedEarly) {
      try {
        const filesPresent = await deps.inspectRoot(record.worktreePath);
        command = resolveSetupCommand({
          mode: settings.setupCommandMode,
          customCommand: settings.customSetupCommand,
          filesPresent,
          force: request.setup === "force",
        });
        if (!command && request.setup === "force") {
          record.message = record.message ?? "No setup command is configured or detected for this worktree.";
        }
      } catch (error) {
        log("Inspecting the worktree failed", error);
      }
    }

    const release = () => {
      if (active.get(key)?.generation === generation) active.delete(key);
      resolveFinished();
    };

    if (!command) {
      finish(key, record, startedAt);
      release();
      return { started: true, record: structuredClone(record), done: Promise.resolve() };
    }

    const setupSignal = request.waitForSetup
      ? linkSignals([controller.signal, callerSignal])
      : { signal: controller.signal, release: () => {} };
    const resolved = command;
    const done = (async () => {
      try {
        await runSetup(record, resolved, setupSignal.signal, settings.timeoutSeconds * 1000, stopMessage);
      } catch (error) {
        log("Setup command failed", error);
      } finally {
        setupSignal.release();
        finish(key, record, startedAt);
        release();
      }
    })();
    pending.add(done);
    void done.finally(() => pending.delete(done));

    // Let the running state reach subscribers before the caller gets its snapshot.
    await Promise.resolve();
    if (request.waitForSetup) {
      await done;
      return { started: true, record: structuredClone(record), done: Promise.resolve() };
    }
    return { started: true, record: structuredClone(record), done };
  }

  function keyFor(target: { workspaceId?: string | null; path?: string | null }): string | null {
    if (target.path) return normalizePath(target.path);
    if (target.workspaceId) return workspacePaths.get(target.workspaceId) ?? null;
    return null;
  }

  return {
    start,

    /** Stops the run in flight for a workspace or path. Returns false when nothing was running. */
    cancel(target: { workspaceId?: string | null; path?: string | null }): boolean {
      const key = keyFor(target);
      const run = key ? active.get(key) : undefined;
      if (!run) return false;
      run.stop(CANCELLED_MESSAGE);
      return true;
    },

    /**
     * Associates a workspace with the worktree at `path` and returns that worktree's latest record,
     * or null when none exists yet. Emits an update when the record gains the workspace.
     */
    link(workspaceId: string, path: string): WarmupRecord | null {
      const key = normalizePath(path);
      workspacePaths.set(workspaceId, key);
      const record = records.get(key);
      if (!record) return null;
      if (record.workspaceId !== workspaceId) {
        record.workspaceId = workspaceId;
        emit(record);
      }
      return structuredClone(record);
    },

    pathForWorkspace: (workspaceId: string): string | null => workspacePaths.get(workspaceId) ?? null,

    record(target: { workspaceId?: string | null; path?: string | null }): WarmupRecord | null {
      const key = keyFor(target);
      const record = key ? records.get(key) : undefined;
      return record ? structuredClone(record) : null;
    },

    history(target: { workspaceId?: string | null; path?: string | null }): WarmupSummary[] {
      const key = keyFor(target);
      return key ? [...(histories.get(key) ?? [])] : [];
    },

    isRunning(target: { workspaceId?: string | null; path?: string | null }): boolean {
      const key = keyFor(target);
      return key ? active.has(key) : false;
    },

    /** Latest summary per linked workspace. */
    summaries(): Record<string, WarmupSummary> {
      const out: Record<string, WarmupSummary> = {};
      for (const [workspaceId, key] of workspacePaths) {
        const record = records.get(key);
        if (record) out[workspaceId] = { ...summarize(record), workspaceId };
      }
      return out;
    },

    /** Stops every run and waits until their processes have exited and final records are published. */
    async dispose(): Promise<void> {
      disposed = true;
      for (const run of active.values()) run.stop(SHUTDOWN_MESSAGE);
      await Promise.allSettled([...[...active.values()].map((run) => run.finished), ...pending]);
    },
  };
}

export type WarmupCoordinator = ReturnType<typeof createWarmupCoordinator>;

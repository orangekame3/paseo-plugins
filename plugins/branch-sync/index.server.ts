import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { parseBranchPatterns } from "./shared/branch-filter";
import {
  displaySettingsSubscription,
  getStatusRpc,
  syncNowRpc,
  syncUpdatesSubscription,
  WORKSPACE_METADATA_KEY,
  type SyncRecord,
  type SyncSummary,
  type SyncTrigger,
  type SyncUpdateEvent,
} from "./shared/contracts";
import { describeRecord, summarize } from "./shared/presentation";
import { branchSyncSettings, defaultSettings, type BranchSyncSettingsValues } from "./shared/settings";
import {
  budgetAllows,
  budgetFrom,
  HOOK_BUDGET_MS,
  isBlockingStatus,
  makeOutcome,
  MANUAL_BUDGET_MS,
  MIN_MUTATION_BUDGET_MS,
  syncBranchOff,
  syncCheckoutBranch,
  syncDirectory,
  withBudget,
  type SyncBudget,
  type SyncOptions,
  type SyncOutcome,
} from "./server/git-sync";
import { streamDisplaySettings } from "./server/settings-stream";
import { createCoalescingWriter, createSyncStore } from "./server/store";

type PaseoApi = PluginHandlerContext["paseo"];

const log = (message: string, error?: unknown) => console.error(`[branch-sync] ${message}`, error ?? "");

/** How long a waiting hook waits for settings before skipping the automatic sync. */
export const SETTINGS_READ_TIMEOUT_MS = 3_000;

export interface BranchSyncServerOptions {
  /** Shared deadline for one waiting hook. Tests shorten it. */
  hookBudgetMs?: number;
  settingsReadTimeoutMs?: number;
}

type WorktreeHint = { sourceCheckout: string; branch: string };

function syncOptions(values: BranchSyncSettingsValues, budget: SyncBudget): SyncOptions {
  return {
    budget,
    patterns: parseBranchPatterns(values.branchPatterns),
    fetchTimeoutMs: values.fetchTimeoutSeconds * 1000,
    updateLocalBaseBranch: values.updateLocalBaseBranch,
    pullLocalWorkspace: values.pullLocalWorkspace,
  };
}

/** Never lets an unexpected exception escape a hook as anything but a recorded status. */
async function guarded(run: () => Promise<SyncOutcome>): Promise<SyncOutcome> {
  try {
    return await run();
  } catch (error) {
    return makeOutcome("error", { message: error instanceof Error ? error.message : String(error) });
  }
}

/** What a record for `outcome` would say, for messages written before the store has saved it. */
function previewRecord(trigger: SyncTrigger, path: string, outcome: SyncOutcome): SyncRecord {
  const { baseRef: _baseRef, ...fields } = outcome;
  return { ...fields, id: "", trigger, path, workspaceId: null, at: new Date().toISOString(), durationMs: 0 };
}

export default function contribute(server: PluginServerContext) {
  return createBranchSyncServer(server);
}

export function createBranchSyncServer(server: PluginServerContext, options: BranchSyncServerOptions = {}) {
  const hookBudgetMs = options.hookBudgetMs ?? HOOK_BUDGET_MS;
  const settingsReadTimeoutMs = options.settingsReadTimeoutMs ?? SETTINGS_READ_TIMEOUT_MS;
  const settings = server.registerSettings(branchSyncSettings);
  const listeners = new Set<(event: SyncUpdateEvent) => void>();
  /** The most recent Paseo API handed to a hook or handler, used for detached metadata writes. */
  let paseoRef: PaseoApi | null = null;

  const metadata = createCoalescingWriter<SyncSummary>(async (workspaceId, summary) => {
    if (!paseoRef) return;
    await paseoRef.workspaces.ref(workspaceId).setMetadata({ [WORKSPACE_METADATA_KEY]: { ...summary } });
  }, log);

  const store = createSyncStore((record) => {
    const event: SyncUpdateEvent = { workspaceId: record.workspaceId, path: record.path, summary: summarize(record) };
    for (const listener of listeners) listener(event);
    if (record.workspaceId) metadata.enqueue(record.workspaceId, event.summary);
  });

  async function readSettings(): Promise<BranchSyncSettingsValues> {
    try {
      const state = await settings.read();
      if (state.status === "ready") return state.values;
    } catch (error) {
      log("Reading settings failed", error);
    }
    return defaultSettings();
  }

  async function workspaceDirectory(paseo: PaseoApi, workspaceId: string): Promise<string | null> {
    try {
      const workspace = paseo.workspaces.ref(workspaceId);
      await workspace.refresh();
      return workspace.directory;
    } catch (error) {
      log("Reading workspace directory failed", error);
      return null;
    }
  }

  /** The stored settings when they are ready; null when they are invalid or cannot be read. */
  async function readStoredSettings(): Promise<BranchSyncSettingsValues | null> {
    const state = await settings.read();
    if (state.status === "ready") return state.values;
    log(`Stored settings are ${state.status}: ${"error" in state ? state.error : ""}`);
    return null;
  }

  /**
   * The user's saved settings for a waiting hook, or null when the hook must not run git. The
   * defaults are never used here: they would turn syncing on, drop branch filters, and turn off
   * strict mode even when the user chose otherwise.
   */
  async function readHookSettings(budget: SyncBudget): Promise<BranchSyncSettingsValues | null> {
    let read;
    try {
      read = await withBudget(readStoredSettings(), budget, settingsReadTimeoutMs);
    } catch (error) {
      log("Reading settings failed; skipping the automatic sync", error);
      return null;
    }
    if (!read.ok) {
      const why = read.reason === "aborted" ? "Paseo cancelled the hook" : "settings did not load in time";
      log(`Skipping the automatic sync: ${why}`);
      return null;
    }
    if (!read.value) {
      log("Skipping the automatic sync: settings are not available");
      return null;
    }
    // A slow read can leave too little time to sync; skip rather than start git now.
    if (!budgetAllows(budget, MIN_MUTATION_BUDGET_MS)) {
      log("Skipping the automatic sync: too little time left after reading settings");
      return null;
    }
    return read.value;
  }

  /**
   * Records the outcome within the hook's budget, then blocks creation in strict mode when the
   * outcome calls for it. A slow store write finishes in the background.
   */
  async function settle(
    trigger: SyncTrigger,
    path: string,
    outcome: SyncOutcome,
    values: BranchSyncSettingsValues,
    startedAt: number,
    budget: SyncBudget,
    worktree?: WorktreeHint,
  ): Promise<void> {
    const recorded = await withBudget(store.recordPending({ trigger, path, outcome, startedAt, worktree }), budget);
    if (!recorded.ok) log("Recording the sync result did not finish before the hook deadline");
    if (values.strictMode && isBlockingStatus(outcome.status)) {
      const record = recorded.ok ? recorded.value : previewRecord(trigger, path, outcome);
      throw new Error(`Branch Sync stopped workspace creation: ${describeRecord(record)} Turn off strict mode in Branch Sync settings to continue anyway.`);
    }
  }

  server.handle(getStatusRpc, async (input, { paseo }) => {
    paseoRef = paseo;
    const statuses = store.summaries();
    if (!input.workspaceId && !input.cwd) return { statuses, detail: null };
    let detail = await store.find(input.workspaceId ?? null, input.cwd?.trim() || null);
    if (!detail && input.workspaceId && !input.cwd) {
      detail = await store.find(null, await workspaceDirectory(paseo, input.workspaceId));
    }
    return { statuses, detail };
  });

  server.handle(syncNowRpc, async (input, { paseo }) => {
    paseoRef = paseo;
    const startedAt = Date.now();
    const cwd = input.cwd?.trim() || (await workspaceDirectory(paseo, input.workspaceId));
    if (!cwd) return { ok: false, reason: "Could not determine the workspace directory." };
    const values = await readSettings();
    const options = { ...syncOptions(values, budgetFrom(MANUAL_BUDGET_MS)), ignorePatterns: true };
    const outcome = await guarded(() => syncDirectory(cwd, options));
    const record: SyncRecord = await store.recordPending({ trigger: "manual", path: cwd, workspaceId: input.workspaceId, outcome, startedAt });
    const failed = record.status === "fetch-failed" || record.status === "error";
    return failed ? { ok: false, reason: describeRecord(record), record } : { ok: true, record };
  });

  server.handle(syncUpdatesSubscription, (_input, { push, signal }) => {
    const listener = (event: SyncUpdateEvent) => {
      if (signal.aborted) return;
      push(event).catch((error) => log("Pushing a sync update failed", error));
    };
    listeners.add(listener);
    signal.addEventListener("abort", () => listeners.delete(listener), { once: true });
  });

  // Lets every client hide or show badges as soon as any client changes the setting.
  server.handle(displaySettingsSubscription, (_input, { push, signal }) => {
    streamDisplaySettings(settings, { showBadges: defaultSettings().showBadges }, push, signal);
  });

  // Waiting hooks share one deadline, started on entry, that ends before Paseo's 30 second limit.
  const removeWorktreeHook = server.addHook("worktree.create.before", async ({ request }, { paseo, signal }) => {
    paseoRef = paseo;
    const startedAt = Date.now();
    const budget = budgetFrom(hookBudgetMs, signal);
    const values = await readHookSettings(budget);
    if (!values?.enabled) return;
    const worktree = { sourceCheckout: request.sourceCheckout, branch: request.branch };
    if (request.kind === "branch-off") {
      const outcome = await guarded(() => syncBranchOff(request.repoRoot, request.baseRef, syncOptions(values, budget)));
      await settle("branch-off", request.path, outcome, values, startedAt, budget, worktree);
      return outcome.baseRef ? { ...request, baseRef: outcome.baseRef } : undefined;
    }
    if (request.kind === "checkout-branch" && values.syncLocalWorkspace) {
      const outcome = await guarded(() => syncCheckoutBranch(request.repoRoot, request.branch, syncOptions(values, budget)));
      await settle("checkout-branch", request.path, outcome, values, startedAt, budget, worktree);
    }
    return undefined;
  });

  // Paseo can pick a different path or branch name after `worktree.create.before`; this reports
  // the real one, so `workspace.create.after` can link by the workspace's directory.
  const removeWorktreeAfterHook = server.addHook("worktree.create.after", async ({ worktree }, { paseo, signal }) => {
    paseoRef = paseo;
    const relocated = await withBudget(store.relocateWorktree(worktree), budgetFrom(hookBudgetMs, signal));
    if (!relocated.ok) log("Matching the created worktree did not finish before the hook deadline");
  });

  const removeWorkspaceBeforeHook = server.addHook("workspace.create.before", async ({ request }, { paseo, signal }) => {
    paseoRef = paseo;
    const startedAt = Date.now();
    const budget = budgetFrom(hookBudgetMs, signal);
    if (request.source.kind !== "directory") return;
    const values = await readHookSettings(budget);
    if (!values?.enabled || !values.syncLocalWorkspace) return;
    const directory = request.source.path;
    const outcome = await guarded(() => syncDirectory(directory, syncOptions(values, budget)));
    await settle("directory", directory, outcome, values, startedAt, budget);
    return undefined;
  });

  const removeWorkspaceAfterHook = server.addHook("workspace.create.after", async ({ workspace }, { paseo }) => {
    paseoRef = paseo;
    // Linking notifies subscribers and queues the metadata write.
    await store.link(workspace.id, workspace.cwd);
  });

  return async () => {
    removeWorktreeHook();
    removeWorktreeAfterHook();
    removeWorkspaceBeforeHook();
    removeWorkspaceAfterHook();
    await metadata.flush();
    listeners.clear();
  };
}

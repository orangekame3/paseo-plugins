import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import {
  cancelWarmupRpc,
  displaySettingsSubscription,
  getWarmupStatusesRpc,
  runWarmupRpc,
  WORKSPACE_METADATA_KEY,
  warmupUpdatesSubscription,
  type WarmupRecord,
  type WarmupUpdateEvent,
} from "./shared/contracts";
import { resolveSetupCommand } from "./shared/detect-setup";
import { summarize } from "./shared/presentation";
import { defaultSettings, worktreeWarmupSettings, type WorktreeWarmupSettingsValues } from "./shared/settings";
import type { SetupChoice } from "./server/coordinator";
import { createCoalescingWriter } from "./server/metadata-queue";
import { createWarmupRunner, inspectRoot, isDirectory, locateWorktree, type WorktreeLocation } from "./server/runner";
import { streamDisplaySettings } from "./server/settings-stream";

type PaseoApi = PluginHandlerContext["paseo"];
type CompactStatus = Record<string, string | number | null>;

const LOCATION_CACHE_MS = 15_000;
const log = (message: string, error?: unknown) => console.error(`[worktree-warmup] ${message}`, error ?? "");

function compactStatus(record: WarmupRecord): CompactStatus {
  const summary = summarize(record);
  return {
    status: summary.status,
    runId: summary.runId,
    copiedCount: summary.copiedCount,
    errorCount: summary.errorCount,
    setupStatus: summary.setupStatus,
    finishedAt: summary.finishedAt,
  };
}

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(worktreeWarmupSettings);
  const listeners = new Set<(event: WarmupUpdateEvent) => void>();
  /** The most recent Paseo API handed to a hook or handler, used for detached metadata writes. */
  let paseoRef: PaseoApi | null = null;

  const metadata = createCoalescingWriter<CompactStatus>(async (workspaceId, status) => {
    if (!paseoRef) return;
    await paseoRef.workspaces.ref(workspaceId).setMetadata({ [WORKSPACE_METADATA_KEY]: status });
  }, log);

  const runner = createWarmupRunner((record) => {
    const event: WarmupUpdateEvent = {
      workspaceId: record.workspaceId,
      worktreePath: record.worktreePath,
      summary: summarize(record),
    };
    for (const listener of listeners) listener(event);
    if (record.workspaceId) metadata.enqueue(record.workspaceId, compactStatus(record));
  });

  async function readSettings(): Promise<WorktreeWarmupSettingsValues> {
    try {
      const state = await settings.read();
      if (state.status === "ready") return state.values;
    } catch (error) {
      log("Reading settings failed", error);
    }
    // Invalid or unreadable settings fall back to defaults so manual runs keep working.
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

  // git is cheap but the panel asks on every refresh; keep a short cache per directory.
  const locations = new Map<string, { at: number; value: WorktreeLocation | null }>();
  async function locate(cwd: string): Promise<WorktreeLocation | null> {
    const cached = locations.get(cwd);
    if (cached && Date.now() - cached.at < LOCATION_CACHE_MS) return cached.value;
    const value = await locateWorktree(cwd);
    locations.set(cwd, { at: Date.now(), value });
    if (locations.size > 200) locations.delete(locations.keys().next().value as string);
    return value;
  }

  /** The record for a workspace, by its link or by its directory. The runner canonicalizes paths. */
  async function findRecord(workspaceId: string | null, cwd: string | null): Promise<WarmupRecord | null> {
    const linked = workspaceId ? await runner.record({ workspaceId }) : null;
    if (linked || !cwd) return linked;
    return runner.record({ path: cwd });
  }

  server.handle(runWarmupRpc, async (input, { paseo }) => {
    paseoRef = paseo;
    const cwd = input.cwd?.trim() || (await workspaceDirectory(paseo, input.workspaceId));
    if (!cwd) return { started: false, reason: "Could not determine the workspace directory." };
    if (!(await isDirectory(cwd))) return { started: false, reason: `Workspace directory not found: ${cwd}` };

    const values = await readSettings();
    const recorded = await findRecord(input.workspaceId, cwd);
    const location = await locateWorktree(cwd);
    locations.set(cwd, { at: Date.now(), value: location });
    const worktreePath = recorded?.worktreePath ?? location?.worktreePath ?? cwd;
    const sourceCheckout = recorded?.sourceCheckout ?? location?.sourceCheckout ?? null;
    const branch = recorded?.branch ?? location?.branch ?? null;

    const setupOnly = input.setupOnly === true;
    const copy = !setupOnly && values.copyFilesEnabled;
    const setup: SetupChoice = setupOnly || input.includeSetup === true ? "force" : input.includeSetup === false ? "skip" : "settings";

    if (copy && !sourceCheckout) {
      return {
        started: false,
        reason:
          "This workspace is not a linked git worktree, so there is no separate source checkout to copy files from. Use Run setup only to run the setup command.",
      };
    }
    if (setup !== "skip") {
      const command = resolveSetupCommand({
        mode: values.setupCommandMode,
        customCommand: values.customSetupCommand,
        filesPresent: await inspectRoot(worktreePath),
        force: setup === "force",
      });
      if (!command && setupOnly) {
        return { started: false, reason: "No setup command is configured or detected for this worktree." };
      }
      if (!command && !copy) {
        return { started: false, reason: "Copying local files is turned off and no setup command applies." };
      }
    } else if (!copy) {
      return { started: false, reason: "Copying local files is turned off in Worktree Warmup settings." };
    }

    await runner.link(input.workspaceId, worktreePath);
    const result = await runner.start({
      worktreePath,
      sourceCheckout,
      branch,
      workspaceId: input.workspaceId,
      trigger: "manual",
      copy,
      setup,
      waitForSetup: false,
      settings: values,
    });
    void result.done.catch((error) => log("Manual warmup failed", error));
    return result.started ? { started: true, record: result.record } : { started: false, reason: result.reason };
  });

  server.handle(cancelWarmupRpc, async (input, { paseo }) => {
    paseoRef = paseo;
    if (await runner.cancel({ workspaceId: input.workspaceId })) return { cancelled: true };
    const cwd = input.cwd?.trim() || (await workspaceDirectory(paseo, input.workspaceId));
    if (cwd && (await runner.cancel({ path: cwd }))) return { cancelled: true };
    return { cancelled: false, reason: "No warmup is running for this workspace." };
  });

  server.handle(getWarmupStatusesRpc, async (input, { paseo }) => {
    paseoRef = paseo;
    const statuses = runner.summaries();
    if (!input.workspaceId && !input.cwd) return { statuses, detail: null };

    const cwd = input.cwd?.trim() || (input.workspaceId ? await workspaceDirectory(paseo, input.workspaceId) : null);
    const record = await findRecord(input.workspaceId ?? null, cwd);
    const location = cwd && (await isDirectory(cwd)) ? await locate(cwd) : null;
    const worktreePath = record?.worktreePath ?? location?.worktreePath ?? cwd ?? null;
    const values = await readSettings();
    const filesPresent = worktreePath ? await inspectRoot(worktreePath) : new Set<string>();
    const forced = resolveSetupCommand({
      mode: values.setupCommandMode,
      customCommand: values.customSetupCommand,
      filesPresent,
      force: true,
    });
    const configured = resolveSetupCommand({
      mode: values.setupCommandMode,
      customCommand: values.customSetupCommand,
      filesPresent,
    });
    const target = record ? { path: record.worktreePath } : { workspaceId: input.workspaceId ?? null };
    return {
      statuses,
      detail: {
        record,
        history: await runner.history(target),
        worktreePath,
        sourceCheckout: record?.sourceCheckout ?? location?.sourceCheckout ?? null,
        setupCommand: forced?.command ?? null,
        setupEnabled: configured !== null,
        copyFilesEnabled: values.copyFilesEnabled,
        running: await runner.isRunning(target),
      },
    };
  });

  server.handle(warmupUpdatesSubscription, (_input, { push, signal }) => {
    const listener = (event: WarmupUpdateEvent) => {
      if (signal.aborted) return;
      push(event).catch((error) => log("Pushing a warmup update failed", error));
    };
    listeners.add(listener);
    signal.addEventListener("abort", () => listeners.delete(listener), { once: true });
  });

  // Lets every client hide or show badges as soon as any client changes the setting.
  server.handle(displaySettingsSubscription, (_input, { push, signal }) => {
    streamDisplaySettings(settings, { showWorkspaceBadges: defaultSettings().showWorkspaceBadges }, push, signal);
  });

  const removeWorktreeHook = server.addHook("worktree.create.after", async ({ worktree }, { paseo, signal }) => {
    paseoRef = paseo;
    const values = await readSettings();
    if (!values.enabled) return;
    if (!values.copyFilesEnabled && values.setupCommandMode === "off") return;
    // Copying runs inside the hook so local files exist before the first agent turn. The setup
    // command runs detached unless the user asked to wait for it.
    const result = await runner.start({
      worktreePath: worktree.path,
      sourceCheckout: worktree.sourceCheckout,
      branch: worktree.branch,
      trigger: "hook",
      copy: values.copyFilesEnabled,
      setup: "settings",
      waitForSetup: values.waitForSetupCommand,
      settings: values,
      signal,
    });
    void result.done.catch((error) => log("Automatic warmup failed", error));
  });

  const removeWorkspaceHook = server.addHook("workspace.create.after", async ({ workspace }, { paseo }) => {
    paseoRef = paseo;
    // Canonicalized by the runner, so either hook order links even when one hook sees an alias.
    const record = await runner.link(workspace.id, workspace.cwd);
    if (record) metadata.enqueue(workspace.id, compactStatus(record));
  });

  return async () => {
    removeWorktreeHook();
    removeWorkspaceHook();
    await runner.dispose();
    await metadata.flush();
    listeners.clear();
  };
}

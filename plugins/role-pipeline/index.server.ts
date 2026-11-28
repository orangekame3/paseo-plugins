import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  cancelPipelineRpc,
  displaySettingsSubscription,
  getWorkspacePipelinesRpc,
  handoffGitOpsRpc,
  MAX_HISTORY_RUNS,
  pipelineUpdatesSubscription,
  runFixRoundRpc,
  startPipelineRpc,
  type PipelineUpdatesEvent,
  type StartPipelineResult,
} from "./shared/contracts";
import { DEFAULT_ROLE_PIPELINE_SETTINGS, rolePipelineSettings, type RolePipelineSettingsValues } from "./shared/settings";
import { parseWorkerVerdict } from "./shared/verdict";
import { createPipelineCoordinator, type StartResult } from "./server/orchestrator";
import { createPaseoEnvironment } from "./server/paseo-env";
import { streamDisplaySettings } from "./server/settings-stream";

const log = (message: string, error?: unknown) => console.error(`[role-pipeline] ${message}`, error ?? "");

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(rolePipelineSettings);
  const coordinator = createPipelineCoordinator({ parseVerdict: parseWorkerVerdict, maxHistory: MAX_HISTORY_RUNS, log });

  async function readSettings(): Promise<RolePipelineSettingsValues> {
    try {
      const state = await settings.read();
      if (state.status === "ready") return state.values;
    } catch (error) {
      log("Reading settings failed", error);
    }
    // Invalid or unreadable settings fall back to defaults (auto-detected profiles).
    return DEFAULT_ROLE_PIPELINE_SETTINGS;
  }

  type Paseo = Parameters<typeof createPaseoEnvironment>[0]["paseo"];
  async function prepare(paseo: Paseo, workspaceId: string) {
    const values = await readSettings();
    const env = createPaseoEnvironment({ paseo, workspaceId, roleSettings: values, log });
    const runSettings = {
      maxFixRounds: values.maxFixRounds,
      stageTimeoutMinutes: values.stageTimeoutMinutes,
      runWorkersInBackground: values.runWorkersInBackground,
    };
    return { env, runSettings };
  }

  function reply(result: StartResult): StartPipelineResult {
    void result.done.catch((error) => log("Pipeline run failed", error));
    return result.started ? { started: true, run: result.run } : { started: false, reason: result.reason };
  }

  server.handle(startPipelineRpc, async (input, { paseo }) => {
    const { env, runSettings } = await prepare(paseo, input.workspaceId);
    return reply(
      await coordinator.start({
        mode: input.mode,
        workspaceId: input.workspaceId,
        triggerAgentId: input.agentId ?? null,
        task: input.task ?? null,
        settings: runSettings,
        env,
      }),
    );
  });

  server.handle(runFixRoundRpc, async (input, { paseo }) => {
    const { env, runSettings } = await prepare(paseo, input.workspaceId);
    return reply(
      await coordinator.runFixRound({
        workspaceId: input.workspaceId,
        triggerAgentId: input.agentId ?? null,
        settings: runSettings,
        env,
      }),
    );
  });

  server.handle(handoffGitOpsRpc, async (input, { paseo }) => {
    const { env, runSettings } = await prepare(paseo, input.workspaceId);
    return reply(
      await coordinator.handoffGitOps({
        workspaceId: input.workspaceId,
        triggerAgentId: input.agentId ?? null,
        instructions: input.instructions ?? null,
        settings: runSettings,
        env,
      }),
    );
  });

  server.handle(cancelPipelineRpc, (input) => coordinator.cancel(input.workspaceId));

  server.handle(getWorkspacePipelinesRpc, (input) => ({ workspaces: coordinator.snapshot(input.workspaceId) }));

  server.handle(pipelineUpdatesSubscription, (input, { push, signal }) => {
    const filter = input.workspaceId;
    const send = (event: PipelineUpdatesEvent) => {
      if (signal.aborted) return;
      push(event).catch((error) => log("Pushing pipeline updates failed", error));
    };
    // Every open, including Paseo's automatic re-subscribe after a reconnect, starts with a full
    // snapshot that replaces the client's state. Subscribe first so no change is lost in between.
    const unsubscribe = coordinator.subscribe((workspaceId, runs) => {
      if (filter && workspaceId !== filter) return;
      send({ kind: "update", workspaceId, runs });
    });
    signal.addEventListener("abort", unsubscribe, { once: true });
    send({ kind: "snapshot", workspaces: coordinator.snapshot(filter) });
  });

  // Lets every client add or remove composer pills as soon as any client changes the setting.
  server.handle(displaySettingsSubscription, (_input, { push, signal }) => {
    streamDisplaySettings(
      settings,
      {
        showComposerPill: DEFAULT_ROLE_PIPELINE_SETTINGS.showComposerPill,
        showWorkspaceBadges: DEFAULT_ROLE_PIPELINE_SETTINGS.showWorkspaceBadges,
        autoOpenPanel: DEFAULT_ROLE_PIPELINE_SETTINGS.autoOpenPanel,
      },
      push,
      signal,
      log,
    );
  });

  return async () => {
    await coordinator.dispose();
  };
}

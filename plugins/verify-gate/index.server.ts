import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { displaySettingsSubscription, getWorkspaceStatusesRpc, runVerifyRpc } from "./shared/contracts";
import { verifyGateSettings, type VerifyGateSettingsValues } from "./shared/settings";
import { createVerifyRunner } from "./server/runner";
import { streamDisplaySettings } from "./server/settings-stream";

type PaseoApi = PluginHandlerContext["paseo"];

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(verifyGateSettings);
  const runner = createVerifyRunner();

  async function readSettings(): Promise<VerifyGateSettingsValues> {
    try {
      const state = await settings.read();
      if (state.status === "ready") return state.values;
    } catch (error) {
      console.error("[verify-gate] Reading settings failed", error);
    }
    // Invalid or unreadable settings fall back to defaults so manual runs keep working.
    return verifyGateSettings.schema.parse({});
  }

  async function resolveCwd(paseo: PaseoApi, workspaceId: string, agentId?: string): Promise<string | null> {
    if (agentId) {
      try {
        const agent = paseo.agents.ref(agentId);
        await agent.refresh();
        if (agent.cwd) return agent.cwd;
      } catch (error) {
        console.error("[verify-gate] Reading agent cwd failed", error);
      }
    }
    try {
      const workspace = paseo.workspaces.ref(workspaceId);
      await workspace.refresh();
      return workspace.directory;
    } catch (error) {
      console.error("[verify-gate] Reading workspace directory failed", error);
      return null;
    }
  }

  server.handle(runVerifyRpc, async (input, { paseo }) => {
    const cwd = input.cwd?.trim() || (await resolveCwd(paseo, input.workspaceId, input.agentId));
    if (!cwd) return { started: false, reason: "Could not determine the working directory." };
    const result = await runner.run({
      paseo,
      workspaceId: input.workspaceId,
      agentId: input.agentId ?? null,
      cwd,
      trigger: "manual",
      explicitCommand: input.command,
      settings: await readSettings(),
    });
    void result.done.catch((error) => console.error("[verify-gate] Manual run failed", error));
    return result.started ? { started: true, status: result.status } : { started: false, reason: result.reason };
  });

  server.handle(getWorkspaceStatusesRpc, () => ({ statuses: runner.statuses() }));

  // Lets every client add or remove composer pills as soon as any client changes the setting.
  const displayDefaults = verifyGateSettings.schema.parse({});
  server.handle(displaySettingsSubscription, (_input, { push, signal }) => {
    streamDisplaySettings(
      settings,
      { showComposerPill: displayDefaults.showComposerPill, showWorkspaceBadges: displayDefaults.showWorkspaceBadges },
      push,
      signal,
    );
  });

  // A turn this plugin did not start gives the agent a fresh auto-followup budget.
  const removeTurnBefore = server.addHook("agent.turn.before", async ({ agent }) => {
    runner.followups.onTurnStarted(agent.id);
  });

  const removeTurnAfter = server.addHook("agent.turn.after", async ({ agent, outcome }, { paseo }) => {
    runner.followups.onTurnEnded(agent.id, outcome.kind);
    if (outcome.kind !== "completed") return;
    const workspaceId = agent.workspaceId;
    if (!workspaceId) return;
    // Capture before any await: a newer turn that starts and ends while settings load must still
    // invalidate this turn's follow-up.
    const followupEpoch = runner.followups.captureEpoch(agent.id);
    const values = await readSettings();
    if (!values.autoRunOnTurnEnd) return;
    if (agent.background && values.skipBackgroundAgents) return;

    // Notification hook: Paseo does not wait, so run detached and only log failures.
    void runner
      .run({ paseo, workspaceId, agentId: agent.id, cwd: agent.cwd, trigger: "auto", settings: values, followupEpoch })
      .then((result) => result.done)
      .catch((error) => console.error("[verify-gate] Automatic run failed", error));
  });

  const removeArchive = server.addHook("agent.archive.after", async ({ agent }) => {
    runner.followups.forget(agent.id);
  });
  const removeClose = server.addHook("agent.close.after", async ({ agent }) => {
    runner.followups.forget(agent.id);
  });

  return async () => {
    removeTurnBefore();
    removeTurnAfter();
    removeArchive();
    removeClose();
    await runner.dispose();
  };
}

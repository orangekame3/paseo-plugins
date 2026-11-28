// Wires the coordinator's injected environment to one request's Paseo API.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  compactStatusFor,
  fitCardToByteBudget,
  PIPELINE_CARD_KIND,
  PIPELINE_CARD_VERSION,
  WORKSPACE_METADATA_KEY,
  type PipelineRole,
  type PipelineRun,
} from "../shared/contracts";
import { resolveRoleProfile, type AgentProfileLike, type RoleProfileSettings } from "../shared/profiles";
import { extractAssistantText } from "../shared/verdict";
import { readGitContext } from "./git-context";
import type { CreateWorkerInput, PipelineEnvironment, RoleLookup, TurnResult, WorkerHandle } from "./orchestrator";

type PaseoApi = PluginHandlerContext["paseo"];
type AgentHandle = Awaited<ReturnType<PaseoApi["agents"]["create"]>>;
type AgentConfig = Parameters<PaseoApi["agents"]["create"]>[0]["config"];
type RunResult = Awaited<ReturnType<AgentHandle["waitForFinish"]>>;

function toTurnResult(result: RunResult): TurnResult {
  return { status: result.status, error: result.error, lastMessage: result.lastMessage };
}

/** Refreshes the snapshot; busy while a turn runs or a permission waits. Gone agents are not busy. */
async function isBusy(agent: AgentHandle): Promise<boolean> {
  const refreshed = await agent.refresh();
  if (!refreshed || agent.archivedAt || agent.status === "closed") return false;
  return agent.status === "running" || agent.status === "initializing" || (agent.pendingPermissions?.length ?? 0) > 0;
}

function workerFor(agent: AgentHandle): WorkerHandle {
  return {
    agentId: agent.id,
    waitForFinish: async (timeoutMs) => toTurnResult(await agent.waitForFinish(timeoutMs)),
    run: async (prompt, timeoutMs) => toTurnResult(await agent.run(prompt, { timeoutMs })),
    latestText: async () => {
      const page = await agent.timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
      return extractAssistantText(page.entries);
    },
    interrupt: async () => {
      // The SDK handle has no cancel; reopening the session interrupts a running turn, including one
      // paused on a permission request. The stop counts only when a fresh snapshot shows no turn.
      if (!(await isBusy(agent))) return true;
      await agent.reload();
      return !(await isBusy(agent));
    },
    isBusy: () => isBusy(agent),
  };
}

export interface PaseoEnvOptions {
  paseo: PaseoApi;
  workspaceId: string;
  roleSettings: RoleProfileSettings;
  log: (message: string, error?: unknown) => void;
}

export function createPaseoEnvironment({ paseo, workspaceId, roleSettings, log }: PaseoEnvOptions): PipelineEnvironment {
  let profiles: Promise<readonly AgentProfileLike[]> | null = null;
  const loadProfiles = () => {
    profiles ??= paseo.config.get().then(({ config }) => (config.agentProfiles ?? []) as readonly AgentProfileLike[]);
    return profiles;
  };

  let directory: Promise<string | null> | null = null;
  const loadDirectory = () => {
    directory ??= paseo.workspaces
      .ref(workspaceId)
      .refresh()
      .then((workspace) => workspace?.workspaceDirectory ?? null)
      .catch((error) => {
        log("Reading workspace directory failed", error);
        directory = null;
        return null;
      });
    return directory;
  };

  return {
    async resolveRole(role: PipelineRole): Promise<RoleLookup> {
      let list: readonly AgentProfileLike[];
      try {
        list = await loadProfiles();
      } catch (error) {
        profiles = null;
        return { ok: false, error: `Could not read Agent Profiles: ${error instanceof Error ? error.message : String(error)}` };
      }
      const resolution = resolveRoleProfile(role, list, roleSettings);
      if (!resolution.ok) return { ok: false, error: resolution.error };
      return { ok: true, profileId: resolution.profile.id, profileName: resolution.profile.name, config: resolution.config };
    },

    async gitContext() {
      return readGitContext(await loadDirectory());
    },

    async createWorker(input: CreateWorkerInput): Promise<WorkerHandle> {
      const agent = await paseo.workspaces.ref(workspaceId).agents.create({
        config: input.config as AgentConfig,
        prompt: input.prompt,
        title: input.title,
        background: input.background,
        ...(input.parentAgentId ? { parent: input.parentAgentId } : {}),
      });
      return workerFor(agent);
    },

    async reuseWorker(agentId: string): Promise<WorkerHandle | null> {
      const agent = paseo.agents.ref(agentId);
      const refreshed = await agent.refresh();
      if (!refreshed || agent.archivedAt || agent.status === "closed") return null;
      return workerFor(agent);
    },

    async publishCard(run: PipelineRun) {
      if (!run.triggerAgentId) return;
      await paseo.agents.ref(run.triggerAgentId).timeline.append({
        type: "plugin",
        id: `role-pipeline-${run.runId}`,
        kind: PIPELINE_CARD_KIND,
        version: PIPELINE_CARD_VERSION,
        data: fitCardToByteBudget(run),
      });
    },

    async writeMetadata(run: PipelineRun) {
      await paseo.workspaces.ref(workspaceId).setMetadata({ [WORKSPACE_METADATA_KEY]: compactStatusFor(run) });
    },
  };
}

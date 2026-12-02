import type { PluginServerContext } from "@getpaseo/plugin/server";
import { agentBrowserStatusRpc, SESSION_ENV_VAR, type AgentBrowserStatus } from "./shared/contracts";
import { buildPromptInstructions, buildSessionName, isEnabledForAgent } from "./server/session";
import { agentBrowserSettings, defaultSettings, type AgentBrowserSettingsValues } from "./shared/settings";
import { CLOSE_TIMEOUT_MS, defaultExec, readVersion, resolveBinary, type Exec } from "./server/cli";

const log = (message: string, error?: unknown) => console.error(`[agent-browser] ${message}`, error ?? "");

export interface AgentBrowserServerOptions {
  /** Runs a command without a shell. Tests replace it. */
  exec?: Exec;
  /** Finds the agent-browser binary. Tests replace it. */
  resolveBinary?: () => Promise<string | null>;
}

export default function contribute(server: PluginServerContext) {
  return createAgentBrowserServer(server);
}

export function createAgentBrowserServer(server: PluginServerContext, options: AgentBrowserServerOptions = {}) {
  const exec = options.exec ?? defaultExec;
  const findBinary = options.resolveBinary ?? (() => resolveBinary());
  const settings = server.registerSettings(agentBrowserSettings);

  async function readSettings(): Promise<AgentBrowserSettingsValues> {
    try {
      const state = await settings.read();
      if (state.status === "ready") return state.values;
      log(`Stored settings are ${state.status}; using defaults`);
    } catch (error) {
      log("Reading settings failed; using defaults", error);
    }
    return defaultSettings();
  }

  async function safeFindBinary(): Promise<string | null> {
    try {
      return await findBinary();
    } catch (error) {
      log("Looking up agent-browser failed", error);
      return null;
    }
  }

  server.handle(agentBrowserStatusRpc, async (): Promise<AgentBrowserStatus> => {
    const binaryPath = await safeFindBinary();
    if (!binaryPath) return { available: false, version: null, binaryPath: null };
    const version = await readVersion(binaryPath, exec);
    return { available: version !== null, version, binaryPath };
  });

  const removeOpenHook = server.addHook("agent.open.before", async ({ request }) => {
    const values = await readSettings();
    if (!values.enabled || !isEnabledForAgent(request.metadata)) return;

    const sessionName = buildSessionName(request.agentId);
    const env = { ...request.env, [SESSION_ENV_VAR]: sessionName };
    if (!values.injectPrompt) return { ...request, env };

    // Without the CLI on this host, telling the agent it is available would mislead it.
    const binaryPath = await safeFindBinary();
    if (!binaryPath) return { ...request, env };
    // The prompt names the binary path because the agent's PATH may not include it.
    const appendSystemPrompt = [...(request.appendSystemPrompt ?? []), buildPromptInstructions(sessionName, binaryPath)];
    return { ...request, env, appendSystemPrompt };
  });

  const removeArchiveHook = server.addHook("agent.archive.after", async ({ agent }) => {
    try {
      const values = await readSettings();
      if (!values.cleanupOnArchive) return;
      const binaryPath = await safeFindBinary();
      if (!binaryPath) return;
      await exec(binaryPath, ["--session", buildSessionName(agent.id), "close"], { timeout: CLOSE_TIMEOUT_MS });
    } catch (error) {
      // Best effort: the session may never have been opened, or the CLI may have gone away.
      log(`Closing the browser session for agent ${agent.id} failed`, error instanceof Error ? error.message : error);
    }
  });

  return () => {
    removeOpenHook();
    removeArchiveHook();
  };
}

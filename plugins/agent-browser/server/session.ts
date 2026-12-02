import { AGENT_BROWSER_METADATA_KEY, SESSION_ENV_VAR } from "../shared/contracts";

const SESSION_PREFIX = "paseo-";

/** Deterministic, shell-safe session name for an agent: `paseo-<agentId>` limited to `[a-zA-Z0-9_-]`. */
export function buildSessionName(agentId: string): string {
  const sanitized = agentId.trim().replace(/[^a-zA-Z0-9_-]/g, "-");
  return `${SESSION_PREFIX}${sanitized || "agent"}`;
}

/** Whether the agent's metadata leaves agent-browser on. Only an explicit `false` opts out. */
export function isEnabledForAgent(metadata: Readonly<Record<string, unknown>> | null | undefined): boolean {
  return metadata?.[AGENT_BROWSER_METADATA_KEY] !== false;
}

/** The instruction block appended to an agent's system prompt. Only built when the binary was found. */
export function buildPromptInstructions(sessionName: string, binaryPath: string): string {
  return [
    "## Browser automation (agent-browser)",
    `The \`agent-browser\` CLI (installed at \`${binaryPath}\`) is available as a headless browser dedicated to you and isolated from other agents.`,
    `\`${SESSION_ENV_VAR}\` is already set to \`${sessionName}\` for this agent, so every command uses your own session. Do not pass \`--session\` unless you intentionally need a different one.`,
    "Workflow:",
    "1. `agent-browser open <url>` to load a page.",
    "2. `agent-browser snapshot -i` to list interactive elements with `@eN` refs.",
    "3. Interact with refs, for example `agent-browser click @e2` or `agent-browser fill @e3 \"text\"`, then snapshot again to see the result.",
    "4. `agent-browser screenshot` when visual verification helps.",
    "5. `agent-browser close` when you are finished.",
  ].join("\n");
}

import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Agent metadata key. `false` opts the agent out; unset or any other value keeps it on. */
export const AGENT_BROWSER_METADATA_KEY = "agent-browser.enabled";

/** Environment variable agent-browser reads to pick its session. */
export const SESSION_ENV_VAR = "AGENT_BROWSER_SESSION";

export const agentBrowserStatusSchema = z.object({
  available: z.boolean(),
  version: z.string().nullable(),
  binaryPath: z.string().nullable(),
});
export type AgentBrowserStatus = z.infer<typeof agentBrowserStatusSchema>;

/** Whether the agent-browser CLI can run on the daemon host, and which version. */
export const agentBrowserStatusRpc = defineRpc({
  name: "status",
  input: z.object({}),
  output: agentBrowserStatusSchema,
});

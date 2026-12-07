import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** Host-scoped preferences shared by every client connected to the same host. */
export const agentBrowserSettings = defineSettings({
  id: "config",
  scope: "host",
  version: 1,
  schema: z.object({
    /** Give each agent its own agent-browser session. */
    enabled: z.boolean().default(true),
    /** Append short agent-browser usage instructions to the agent's system prompt. */
    injectPrompt: z.boolean().default(true),
    /** Close the agent's browser session when the agent is archived. */
    cleanupOnArchive: z.boolean().default(true),
  }),
});

export type AgentBrowserSettingsValues = z.output<typeof agentBrowserSettings.schema>;

/** Values used while the stored document is loading, invalid, or unreadable. */
export function defaultSettings(): AgentBrowserSettingsValues {
  return agentBrowserSettings.schema.parse({});
}

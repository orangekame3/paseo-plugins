import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** Host-scoped display preferences shared by every client connected to the same host. */
export const agentInboxSettings = defineSettings({
  id: "display",
  scope: "host",
  version: 1,
  schema: z.object({
    showSidebarItems: z.boolean().default(true),
    maxSidebarItems: z.number().int().min(0).max(10).default(5),
    includeApprovals: z.boolean().default(true),
    includeQuestions: z.boolean().default(true),
    includeCompleted: z.boolean().default(true),
    includeErrors: z.boolean().default(true),
    includeBackgroundAgents: z.boolean().default(false),
    includeSubagents: z.boolean().default(false),
  }),
});

export type AgentInboxSettingsValues = z.output<typeof agentInboxSettings.schema>;

/** Values used while the stored document is loading, invalid, or unreadable. */
export const DEFAULT_AGENT_INBOX_SETTINGS: AgentInboxSettingsValues = {
  showSidebarItems: true,
  maxSidebarItems: 5,
  includeApprovals: true,
  includeQuestions: true,
  includeCompleted: true,
  includeErrors: true,
  includeBackgroundAgents: false,
  includeSubagents: false,
};

export const MAX_SIDEBAR_ITEM_CHOICES = [0, 3, 5, 8, 10] as const;

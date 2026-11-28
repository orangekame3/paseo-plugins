import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** Host-scoped display preferences shared by every client connected to the same host. */
export const botFleetSettings = defineSettings({
  id: "display",
  scope: "host",
  version: 1,
  schema: z.object({
    showSidebarBots: z.boolean().default(true),
    maxSidebarBots: z.number().int().min(0).max(10).default(4),
    showWorkspaceBadges: z.boolean().default(true),
    includeBackgroundAgents: z.boolean().default(false),
    hideIdleInSidebar: z.boolean().default(false),
  }),
});

export type BotFleetSettingsValues = z.output<typeof botFleetSettings.schema>;

/** Values used while the stored document is loading, invalid, or unreadable. */
export const DEFAULT_BOT_FLEET_SETTINGS: BotFleetSettingsValues = {
  showSidebarBots: true,
  maxSidebarBots: 4,
  showWorkspaceBadges: true,
  includeBackgroundAgents: false,
  hideIdleInSidebar: false,
};

export const MAX_SIDEBAR_BOT_CHOICES = [0, 2, 4, 6, 8] as const;

/**
 * Refresh policy for host data read alongside the live agent list (workspace names, Agent
 * Profiles). Mounted views refetch on this interval; agent status itself streams live.
 */
export const HOST_DATA_QUERY_TIMING = { staleTime: 60_000, refetchInterval: 60_000 } as const;

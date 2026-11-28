import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { MAX_COMMAND_CHARS } from "./contracts";

/** Host-scoped preferences shared by every client connected to the same host. */
export const verifyGateSettings = defineSettings({
  id: "config",
  scope: "host",
  version: 1,
  schema: z.object({
    autoRunOnTurnEnd: z.boolean().default(true),
    requireGitChanges: z.boolean().default(true),
    defaultCommand: z.string().max(MAX_COMMAND_CHARS).default(""),
    timeoutSeconds: z.number().int().min(5).max(1800).default(120),
    showWorkspaceBadges: z.boolean().default(true),
    showComposerPill: z.boolean().default(true),
    skipBackgroundAgents: z.boolean().default(true),
  }),
});

export type VerifyGateSettingsValues = z.output<typeof verifyGateSettings.schema>;

export const MIN_TIMEOUT_SECONDS = 5;
export const MAX_TIMEOUT_SECONDS = 1800;

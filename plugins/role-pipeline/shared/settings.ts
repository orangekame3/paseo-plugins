import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

// Keep this module free of relative imports: tests load it directly with Node.

export const MIN_FIX_ROUNDS = 0;
export const MAX_FIX_ROUNDS = 5;
export const MIN_STAGE_TIMEOUT_MINUTES = 1;
export const MAX_STAGE_TIMEOUT_MINUTES = 60;

/** Host-scoped preferences shared by every client connected to the same host. */
export const rolePipelineSettings = defineSettings({
  id: "config",
  scope: "host",
  version: 1,
  schema: z.object({
    /** Agent Profile id for the Implementer role. Null picks one from the host's profiles. */
    implementerProfileId: z.string().nullable().default(null),
    /** Agent Profile id for the Reviewer & QA role. Null picks one from the host's profiles. */
    reviewerProfileId: z.string().nullable().default(null),
    /** Agent Profile id for the Git Ops role. Null picks one from the host's profiles. */
    gitOpsProfileId: z.string().nullable().default(null),
    maxFixRounds: z.number().int().min(MIN_FIX_ROUNDS).max(MAX_FIX_ROUNDS).default(2),
    stageTimeoutMinutes: z.number().int().min(MIN_STAGE_TIMEOUT_MINUTES).max(MAX_STAGE_TIMEOUT_MINUTES).default(15),
    /** False keeps workers visible as workspace tabs. */
    runWorkersInBackground: z.boolean().default(false),
    showWorkspaceBadges: z.boolean().default(true),
    showComposerPill: z.boolean().default(true),
    autoOpenPanel: z.boolean().default(true),
  }),
});

export type RolePipelineSettingsValues = z.output<typeof rolePipelineSettings.schema>;

export const DEFAULT_ROLE_PIPELINE_SETTINGS: RolePipelineSettingsValues = rolePipelineSettings.schema.parse({});

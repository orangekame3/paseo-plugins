import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const cleanupReportSchema = z.object({
  dryRun: z.boolean(),
  ranAt: z.string(),
  scannedCount: z.number().int(),
  archived: z.array(
    z.object({
      workspaceId: z.string(),
      name: z.string(),
      cwd: z.string(),
      inactiveDays: z.number().int(),
      /** Why the workspace was archived: a merged pull request or inactivity. */
      cause: z.enum(["merged-pr", "stale"]),
      /** Human readable, such as "Merged PR #1234" or "Inactive 8d". */
      reason: z.string(),
      prNumber: z.number().int().nullable(),
    }),
  ),
  skipped: z.array(
    z.object({
      workspaceId: z.string(),
      name: z.string(),
      reason: z.string(),
    }),
  ),
  errors: z.array(
    z.object({
      workspaceId: z.string(),
      name: z.string(),
      message: z.string(),
    }),
  ),
  /** Main repository roots where `git worktree prune` ran after archiving. */
  prunedRepos: z.array(z.string()),
});

export type CleanupReport = z.output<typeof cleanupReportSchema>;
export type ArchivedEntry = CleanupReport["archived"][number];

export const cleanupRun = defineRpc({
  name: "cleanup.run",
  input: z.object({ dryRun: z.boolean().default(false) }),
  output: cleanupReportSchema,
});

export const cleanupStatus = defineRpc({
  name: "cleanup.status",
  input: z.object({}),
  output: z.object({
    lastRunAt: z.string().nullable(),
    nextCheckAt: z.string().nullable(),
    lastReport: cleanupReportSchema.nullable(),
  }),
});

export type CleanupStatus = z.output<(typeof cleanupStatus)["output"]>;

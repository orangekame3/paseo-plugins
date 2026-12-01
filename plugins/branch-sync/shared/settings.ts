import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const MIN_FETCH_TIMEOUT_SECONDS = 3;
/**
 * Paseo stops waiting on a hook after 30 seconds. The whole hook runs within a 26 second budget,
 * and the fetch is capped lower so the local comparison and fast-forward still fit after it.
 */
export const MAX_FETCH_TIMEOUT_SECONDS = 20;
export const MAX_BRANCH_PATTERNS_CHARS = 2000;

/** Host-scoped preferences shared by every client connected to the same host. */
export const branchSyncSettings = defineSettings({
  id: "config",
  scope: "host",
  version: 1,
  schema: z.object({
    /** Fetch automatically when a workspace is created. */
    enabled: z.boolean().default(true),
    /** Newline or comma separated branch patterns. Empty matches every branch. */
    branchPatterns: z.string().max(MAX_BRANCH_PATTERNS_CHARS).default(""),
    /** Fast-forward the local base branch when it is behind and safe to move. */
    updateLocalBaseBranch: z.boolean().default(true),
    /** Also fetch for `directory` workspaces and `checkout-branch` worktrees. */
    syncLocalWorkspace: z.boolean().default(true),
    /** Fast-forward clean local checkouts that are behind. */
    pullLocalWorkspace: z.boolean().default(true),
    /** Block workspace creation when the fetch fails or the branch has diverged. */
    strictMode: z.boolean().default(false),
    fetchTimeoutSeconds: z
      .number()
      .int()
      .min(MIN_FETCH_TIMEOUT_SECONDS)
      .max(MAX_FETCH_TIMEOUT_SECONDS)
      .default(15),
    showBadges: z.boolean().default(true),
  }),
});

export type BranchSyncSettingsValues = z.output<typeof branchSyncSettings.schema>;

/** Values used while the stored document is loading, invalid, or unreadable. */
export function defaultSettings(): BranchSyncSettingsValues {
  return branchSyncSettings.schema.parse({});
}

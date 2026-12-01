import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** Workspace metadata key holding a compact copy of the latest sync status. */
export const WORKSPACE_METADATA_KEY = "branch-sync.status";

export const syncStatusSchema = z.enum([
  /** The remote had new commits and the checkout or new worktree now starts from them. */
  "synced",
  "up-to-date",
  /** Behind the remote; fast-forwarding is turned off. */
  "behind",
  /** Behind the remote with local changes, so the working tree was left alone. */
  "behind-dirty",
  "local-ahead",
  "diverged",
  "fetch-failed",
  "no-remote",
  /** Filtered out by branch patterns, or nothing to sync. */
  "skipped",
  "error",
]);
export type SyncStatus = z.infer<typeof syncStatusSchema>;

/** Why a `behind` or `no-remote` record ended up that way, so the UI can explain it. */
export const syncReasonSchema = z.enum([
  /** `behind`: fast-forwarding local checkouts is turned off. */
  "pull-disabled",
  /** `behind`: the branch is checked out in another worktree, so its ref was not moved. */
  "checked-out-elsewhere",
  /** `behind`: git refused the fast-forward. */
  "fast-forward-failed",
  /** `behind`, `fetch-failed`, `error`: the hook's time budget ran out or Paseo cancelled it. */
  "out-of-time",
  /** `no-remote`: no upstream and no `origin` remote. */
  "no-remote-configured",
  /** `no-remote`: no upstream, and `origin` has no branch with this name. */
  "not-on-remote",
  /** `no-remote`: the base ref names a remote that is not configured. */
  "unknown-remote",
]);
export type SyncReason = z.infer<typeof syncReasonSchema>;

export const syncTriggerSchema =z.enum(["branch-off", "checkout-branch", "directory", "manual"]);
export type SyncTrigger = z.infer<typeof syncTriggerSchema>;

export const syncRecordSchema = z.object({
  id: z.string(),
  trigger: syncTriggerSchema,
  status: syncStatusSchema,
  reason: syncReasonSchema.nullable(),
  /** Canonical workspace or worktree path; the final path once `worktree.create.after` reports it. */
  path: z.string(),
  workspaceId: z.string().nullable(),
  branch: z.string().nullable(),
  remote: z.string().nullable(),
  remoteBranch: z.string().nullable(),
  aheadCount: z.number(),
  behindCount: z.number(),
  /** The local base branch was fast-forwarded. */
  localBaseUpdated: z.boolean(),
  /** The local base branch is checked out with local changes and was left alone. */
  localBaseDirty: z.boolean(),
  /** The new worktree branched off the remote-tracking ref instead of the local branch. */
  usedRemoteRef: z.boolean(),
  message: z.string().nullable(),
  at: z.string(),
  durationMs: z.number(),
});
export type SyncRecord = z.infer<typeof syncRecordSchema>;

/** Compact per-workspace status used by badges and workspace metadata. */
export const syncSummarySchema = z.object({
  status: syncStatusSchema,
  branch: z.string().nullable(),
  aheadCount: z.number(),
  behindCount: z.number(),
  at: z.string(),
});
export type SyncSummary = z.infer<typeof syncSummarySchema>;

const workspaceInput = {
  workspaceId: z.string().min(1),
  cwd: z.string().max(4096).optional(),
};

export const getStatusRpc = defineRpc({
  name: "branch-sync.get-status",
  input: z.object({
    workspaceId: z.string().optional(),
    cwd: z.string().max(4096).optional(),
  }),
  output: z.object({
    statuses: z.record(z.string(), syncSummarySchema),
    /** The latest record for the requested workspace, when one was requested. */
    detail: syncRecordSchema.nullable(),
  }),
});

export const syncNowRpc = defineRpc({
  name: "branch-sync.sync-now",
  input: z.object(workspaceInput),
  output: z.object({
    ok: z.boolean(),
    reason: z.string().optional(),
    record: syncRecordSchema.optional(),
  }),
});

export const syncUpdateEventSchema = z.object({
  workspaceId: z.string().nullable(),
  path: z.string(),
  summary: syncSummarySchema,
});
export type SyncUpdateEvent = z.infer<typeof syncUpdateEventSchema>;

/** Pushes every sync status change on this host. */
export const syncUpdatesSubscription = defineSubscription({
  name: "branch-sync.updates",
  input: z.object({}),
  event: syncUpdateEventSchema,
});

export const displaySettingsEventSchema = z.object({ showBadges: z.boolean() });
export type DisplaySettingsEvent = z.infer<typeof displaySettingsEventSchema>;

/** Pushes the display settings now and after every change, from any client. */
export const displaySettingsSubscription = defineSubscription({
  name: "branch-sync.display-settings",
  input: z.object({}),
  event: displaySettingsEventSchema,
});

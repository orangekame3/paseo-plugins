import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** Workspace metadata key holding a compact copy of the latest warmup status. */
export const WORKSPACE_METADATA_KEY = "worktree-warmup.status";

/** Hard cap on the stored setup output tail. */
export const OUTPUT_TAIL_MAX_CHARS = 4000;
/** Hard cap on copied files per run. */
export const MAX_FILES_PER_RUN = 50;
/** Most skipped or error entries kept per run; the rest are counted. */
export const MAX_REPORTED_ENTRIES = 100;
/** Finished runs kept per worktree for the panel's history. */
export const HISTORY_LIMIT = 10;

export const warmupStatusSchema = z.enum(["running", "ready", "partial", "failed", "cancelled"]);
export type WarmupStatus = z.infer<typeof warmupStatusSchema>;

export const setupStatusSchema = z.enum(["running", "passed", "failed", "timed_out", "cancelled", "error"]);
export type SetupStatus = z.infer<typeof setupStatusSchema>;

export const warmupTriggerSchema = z.enum(["hook", "manual"]);
export type WarmupTrigger = z.infer<typeof warmupTriggerSchema>;

export const copiedFileSchema = z.object({ path: z.string(), bytes: z.number() });
export const skippedFileSchema = z.object({ path: z.string(), reason: z.string() });
export const copyErrorSchema = z.object({ path: z.string(), message: z.string() });
export type CopiedFile = z.infer<typeof copiedFileSchema>;
export type SkippedFile = z.infer<typeof skippedFileSchema>;
export type CopyError = z.infer<typeof copyErrorSchema>;

export const setupRunSchema = z.object({
  command: z.string(),
  source: z.enum(["custom", "detected"]),
  reason: z.string(),
  status: setupStatusSchema,
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  durationMs: z.number().nullable(),
  exitCode: z.number().nullable(),
  outputTail: z.string(),
  truncated: z.boolean(),
  /** Set when the command could not start, timed out, or was cancelled. */
  message: z.string().nullable(),
});
export type SetupRun = z.infer<typeof setupRunSchema>;

export const warmupRecordSchema = z.object({
  runId: z.string(),
  worktreePath: z.string(),
  sourceCheckout: z.string().nullable(),
  branch: z.string().nullable(),
  workspaceId: z.string().nullable(),
  trigger: warmupTriggerSchema,
  status: warmupStatusSchema,
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  durationMs: z.number().nullable(),
  copyRequested: z.boolean(),
  copied: z.array(copiedFileSchema),
  skipped: z.array(skippedFileSchema),
  errors: z.array(copyErrorSchema),
  /** Entries dropped from `skipped` and `errors` beyond `MAX_REPORTED_ENTRIES`. */
  omittedEntries: z.number(),
  setup: setupRunSchema.nullable(),
  /** Short note about the run, such as why copying was skipped. */
  message: z.string().nullable(),
});
export type WarmupRecord = z.infer<typeof warmupRecordSchema>;

/** Compact per-workspace status used by badges and workspace metadata. */
export const warmupSummarySchema = z.object({
  runId: z.string(),
  workspaceId: z.string().nullable(),
  worktreePath: z.string(),
  status: warmupStatusSchema,
  copiedCount: z.number(),
  skippedCount: z.number(),
  errorCount: z.number(),
  setupStatus: setupStatusSchema.nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type WarmupSummary = z.infer<typeof warmupSummarySchema>;

const workspaceInput = {
  workspaceId: z.string().min(1),
  cwd: z.string().max(4096).optional(),
};

export const runWarmupRpc = defineRpc({
  name: "worktree-warmup.run",
  input: z.object({
    ...workspaceInput,
    /** True forces the setup command, false skips it. Omitted follows settings. */
    includeSetup: z.boolean().optional(),
    /** Run only the setup command, without copying files. */
    setupOnly: z.boolean().optional(),
  }),
  output: z.object({
    started: z.boolean(),
    reason: z.string().optional(),
    record: warmupRecordSchema.optional(),
  }),
});

export const cancelWarmupRpc = defineRpc({
  name: "worktree-warmup.cancel",
  input: z.object(workspaceInput),
  output: z.object({ cancelled: z.boolean(), reason: z.string().optional() }),
});

export const getWarmupStatusesRpc = defineRpc({
  name: "worktree-warmup.statuses",
  input: z.object({
    workspaceId: z.string().optional(),
    cwd: z.string().max(4096).optional(),
  }),
  output: z.object({
    statuses: z.record(z.string(), warmupSummarySchema),
    /** Details for the requested workspace, when one was requested. */
    detail: z
      .object({
        record: warmupRecordSchema.nullable(),
        history: z.array(warmupSummarySchema),
        worktreePath: z.string().nullable(),
        sourceCheckout: z.string().nullable(),
        /** The setup command a run would use now, ignoring mode `off`. */
        setupCommand: z.string().nullable(),
        /** Whether "Warm up now" would run the setup command under current settings. */
        setupEnabled: z.boolean(),
        copyFilesEnabled: z.boolean(),
        running: z.boolean(),
      })
      .nullable(),
  }),
});

export const warmupUpdateEventSchema = z.object({
  workspaceId: z.string().nullable(),
  worktreePath: z.string(),
  summary: warmupSummarySchema,
});
export type WarmupUpdateEvent = z.infer<typeof warmupUpdateEventSchema>;

/** Pushes every warmup status change on this host. */
export const warmupUpdatesSubscription = defineSubscription({
  name: "worktree-warmup.updates",
  input: z.object({}),
  event: warmupUpdateEventSchema,
});

export const displaySettingsEventSchema = z.object({ showWorkspaceBadges: z.boolean() });
export type DisplaySettingsEvent = z.infer<typeof displaySettingsEventSchema>;

/** Pushes the display settings now and after every change, from any client. */
export const displaySettingsSubscription = defineSubscription({
  name: "worktree-warmup.display-settings",
  input: z.object({}),
  event: displaySettingsEventSchema,
});

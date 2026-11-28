import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

// Keep this module free of relative imports: tests load it directly with Node.

/** Timeline item kind and version appended by the daemon and drawn by the client renderer. */
export const PIPELINE_CARD_KIND = "role-pipeline-run";
export const PIPELINE_CARD_VERSION = 1;

/** Workspace metadata key holding a compact copy of the latest run. */
export const WORKSPACE_METADATA_KEY = "role-pipeline.status";

/** Serialized UTF-8 budget for one card, half of Paseo's 64 KiB timeline item ceiling. */
export const CARD_MAX_BYTES = 32 * 1024;
export const MAX_TASK_CHARS = 4000;
export const MAX_SUMMARY_CHARS = 6000;
export const MAX_MESSAGE_CHARS = 1000;
export const MAX_INSTRUCTIONS_CHARS = 2000;
export const MAX_GIT_SUMMARY_CHARS = 2000;
/** Longest id (run, workspace, agent, profile) stored in a card. */
export const MAX_ID_CHARS = 256;
/** Longest profile name stored in a card. */
export const MAX_PROFILE_NAME_CHARS = 200;
/** Longest ISO timestamp stored in a card. */
export const MAX_TIMESTAMP_CHARS = 64;
/** Most workers listed on one card; the newest are kept. */
export const MAX_CARD_WORKERS = 12;
/** Runs kept per workspace, newest first. */
export const MAX_HISTORY_RUNS = 10;

export const pipelineModeSchema = z.enum(["qa", "ship", "fix", "gitops"]);
export type PipelineMode = z.infer<typeof pipelineModeSchema>;

export const pipelineStatusSchema = z.enum([
  "running",
  "approved",
  "changes_requested",
  "needs_review",
  "paused_attention",
  "completed",
  "failed",
  "cancelled",
]);
export type PipelineStatus = z.infer<typeof pipelineStatusSchema>;

export const pipelineStageSchema = z.enum(["prepare", "implement", "qa", "fix", "gitops", "done"]);
export type PipelineStage = z.infer<typeof pipelineStageSchema>;

export const pipelineRoleSchema = z.enum(["implementer", "reviewer", "gitOps"]);
export type PipelineRole = z.infer<typeof pipelineRoleSchema>;

export const verdictSchema = z.enum(["approve", "changes_requested", "unknown"]);
export type Verdict = z.infer<typeof verdictSchema>;

export const pipelineWorkerSchema = z.object({
  role: pipelineRoleSchema,
  agentId: z.string(),
  profileId: z.string(),
  profileName: z.string(),
});
export type PipelineWorker = z.infer<typeof pipelineWorkerSchema>;

export const pipelineRunSchema = z.object({
  runId: z.string(),
  workspaceId: z.string(),
  mode: pipelineModeSchema,
  status: pipelineStatusSchema,
  stage: pipelineStageSchema,
  task: z.string().nullable(),
  fixRound: z.number().int().min(0),
  maxFixRounds: z.number().int().min(0),
  verdict: verdictSchema.nullable(),
  summary: z.string().nullable(),
  message: z.string().nullable(),
  workers: z.array(pipelineWorkerSchema),
  /** Worker that stopped for a permission request or other attention. */
  attentionAgentId: z.string().nullable(),
  /**
   * Worker that may still be running after a cancel or timeout because stopping it was not
   * confirmed. While set, the run keeps its workspace locked.
   */
  unresolvedWorkerId: z.string().nullable().default(null),
  triggerAgentId: z.string().nullable(),
  parentRunId: z.string().nullable(),
  startedAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type PipelineRun = z.infer<typeof pipelineRunSchema>;

const boundedId = z.string().max(MAX_ID_CHARS);
const boundedTimestamp = z.string().max(MAX_TIMESTAMP_CHARS);

/** The timeline card is the run itself, with every variable-size field bounded. */
export const pipelineCardSchema = pipelineRunSchema.extend({
  runId: boundedId,
  workspaceId: boundedId,
  task: z.string().max(MAX_TASK_CHARS).nullable(),
  summary: z.string().max(MAX_SUMMARY_CHARS).nullable(),
  message: z.string().max(MAX_MESSAGE_CHARS).nullable(),
  workers: z
    .array(
      pipelineWorkerSchema.extend({
        agentId: boundedId,
        profileId: boundedId,
        profileName: z.string().max(MAX_PROFILE_NAME_CHARS),
      }),
    )
    .max(MAX_CARD_WORKERS),
  attentionAgentId: boundedId.nullable(),
  unresolvedWorkerId: boundedId.nullable().default(null),
  triggerAgentId: boundedId.nullable(),
  parentRunId: boundedId.nullable(),
  startedAt: boundedTimestamp,
  updatedAt: boundedTimestamp,
  finishedAt: boundedTimestamp.nullable(),
});
export type PipelineCard = z.infer<typeof pipelineCardSchema>;

/** Compact copy written to workspace metadata. */
export interface CompactPipelineStatus {
  [key: string]: string | number | null;
  runId: string;
  mode: PipelineMode;
  status: PipelineStatus;
  stage: PipelineStage;
  fixRound: number;
  verdict: Verdict | null;
  updatedAt: string;
}

export function compactStatusFor(run: PipelineRun): CompactPipelineStatus {
  return {
    runId: run.runId,
    mode: run.mode,
    status: run.status,
    stage: run.stage,
    fixRound: run.fixRound,
    verdict: run.verdict,
    updatedAt: run.updatedAt,
  };
}

const startResultSchema = z.object({
  started: z.boolean(),
  reason: z.string().optional(),
  run: pipelineRunSchema.optional(),
});
export type StartPipelineResult = z.infer<typeof startResultSchema>;

export const startPipelineRpc = defineRpc({
  name: "role-pipeline.start",
  input: z.object({
    mode: z.enum(["qa", "ship"]),
    workspaceId: z.string().min(1),
    agentId: z.string().optional(),
    task: z.string().max(MAX_TASK_CHARS).optional(),
  }),
  output: startResultSchema,
});

export const runFixRoundRpc = defineRpc({
  name: "role-pipeline.fix",
  input: z.object({
    workspaceId: z.string().min(1),
    agentId: z.string().optional(),
  }),
  output: startResultSchema,
});

export const handoffGitOpsRpc = defineRpc({
  name: "role-pipeline.gitops",
  input: z.object({
    workspaceId: z.string().min(1),
    agentId: z.string().optional(),
    instructions: z.string().max(MAX_INSTRUCTIONS_CHARS).optional(),
  }),
  output: startResultSchema,
});

export const cancelPipelineRpc = defineRpc({
  name: "role-pipeline.cancel",
  input: z.object({ workspaceId: z.string().min(1) }),
  output: z.object({ cancelled: z.boolean(), reason: z.string().optional() }),
});

export const getWorkspacePipelinesRpc = defineRpc({
  name: "role-pipeline.list",
  input: z.object({ workspaceId: z.string().optional() }),
  output: z.object({
    workspaces: z.record(z.string(), z.array(pipelineRunSchema)),
  }),
});

export const pipelineUpdatesEventSchema = z.discriminatedUnion("kind", [
  /** Full run history per workspace, newest first. Sent on every subscription open, including reconnects; replaces all state. */
  z.object({ kind: z.literal("snapshot"), workspaces: z.record(z.string(), z.array(pipelineRunSchema)) }),
  /** The complete, newest-first history of one workspace that changed. */
  z.object({ kind: z.literal("update"), workspaceId: z.string(), runs: z.array(pipelineRunSchema) }),
]);
export type PipelineUpdatesEvent = z.infer<typeof pipelineUpdatesEventSchema>;

/** Pushes run history now and whenever a pipeline changes. Optionally filtered to one workspace. */
export const pipelineUpdatesSubscription = defineSubscription({
  name: "role-pipeline.updates",
  input: z.object({ workspaceId: z.string().optional() }),
  event: pipelineUpdatesEventSchema,
});

export const displaySettingsEventSchema = z.object({
  showComposerPill: z.boolean(),
  showWorkspaceBadges: z.boolean(),
  autoOpenPanel: z.boolean(),
});
export type DisplaySettingsEvent = z.infer<typeof displaySettingsEventSchema>;

/** Pushes the display settings now and after every change, from any client. */
export const displaySettingsSubscription = defineSubscription({
  name: "role-pipeline.display-settings",
  input: z.object({}),
  event: displaySettingsEventSchema,
});

const TRUNCATED_SUFFIX = " ...[truncated]";

/** Drops a lone high surrogate left at the end of a cut string. */
function trimBrokenEnd(text: string): string {
  const code = text.charCodeAt(text.length - 1);
  return code >= 0xd800 && code <= 0xdbff ? text.slice(0, -1) : text;
}

/** Keeps the start of `text` within `max` characters, marking the cut. */
export function keepHead(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= TRUNCATED_SUFFIX.length) return trimBrokenEnd(text.slice(0, Math.max(0, max)));
  return trimBrokenEnd(text.slice(0, max - TRUNCATED_SUFFIX.length)) + TRUNCATED_SUFFIX;
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function cardByteLength(card: PipelineCard): number {
  return utf8ByteLength(JSON.stringify(card));
}

const capNullable = (text: string | null, max: number) => (text === null ? null : keepHead(text, max));

export class CardBudgetError extends Error {
  constructor(bytes: number, maxBytes: number) {
    super(`Pipeline card needs ${bytes} bytes even with every variable field trimmed; the limit is ${maxBytes}.`);
    this.name = "CardBudgetError";
  }
}

/**
 * Caps every variable-size field to its schema limit, then trims the summary, task, message, and
 * worker list until the serialized UTF-8 card fits `maxBytes`. The result always passes
 * `pipelineCardSchema` and is verified against the byte budget before it is returned. Throws
 * CardBudgetError when even the fixed fields cannot fit, so an oversized card is never returned.
 */
export function fitCardToByteBudget(run: PipelineRun | PipelineCard, maxBytes = CARD_MAX_BYTES): PipelineCard {
  const fitted: PipelineCard = {
    ...run,
    runId: keepHead(run.runId, MAX_ID_CHARS),
    workspaceId: keepHead(run.workspaceId, MAX_ID_CHARS),
    task: capNullable(run.task, MAX_TASK_CHARS),
    summary: capNullable(run.summary, MAX_SUMMARY_CHARS),
    message: capNullable(run.message, MAX_MESSAGE_CHARS),
    workers: run.workers.slice(-MAX_CARD_WORKERS).map((worker) => ({
      role: worker.role,
      agentId: keepHead(worker.agentId, MAX_ID_CHARS),
      profileId: keepHead(worker.profileId, MAX_ID_CHARS),
      profileName: keepHead(worker.profileName, MAX_PROFILE_NAME_CHARS),
    })),
    attentionAgentId: capNullable(run.attentionAgentId, MAX_ID_CHARS),
    unresolvedWorkerId: capNullable(run.unresolvedWorkerId ?? null, MAX_ID_CHARS),
    triggerAgentId: capNullable(run.triggerAgentId, MAX_ID_CHARS),
    parentRunId: capNullable(run.parentRunId, MAX_ID_CHARS),
    startedAt: keepHead(run.startedAt, MAX_TIMESTAMP_CHARS),
    updatedAt: keepHead(run.updatedAt, MAX_TIMESTAMP_CHARS),
    finishedAt: capNullable(run.finishedAt, MAX_TIMESTAMP_CHARS),
  };
  const MIN_FIELD = 64;
  const fits = () => cardByteLength(fitted) <= maxBytes;
  // Every character is at least one byte, so cutting `over` characters always makes progress.
  const shrink = (text: string | null): string | null => {
    if (text === null || text.length <= MIN_FIELD) return text;
    const over = cardByteLength(fitted) - maxBytes;
    return keepHead(text, Math.max(MIN_FIELD, text.length - over));
  };
  for (let attempt = 0; attempt < 16 && !fits() && (fitted.summary?.length ?? 0) > MIN_FIELD; attempt++) {
    fitted.summary = shrink(fitted.summary);
  }
  for (let attempt = 0; attempt < 16 && !fits() && (fitted.task?.length ?? 0) > MIN_FIELD; attempt++) {
    fitted.task = shrink(fitted.task);
  }
  for (let attempt = 0; attempt < 16 && !fits() && (fitted.message?.length ?? 0) > MIN_FIELD; attempt++) {
    fitted.message = shrink(fitted.message);
  }
  if (!fits()) fitted.summary = null;
  if (!fits()) fitted.message = null;
  if (!fits()) fitted.task = null;
  while (!fits() && fitted.workers.length > 0) fitted.workers = fitted.workers.slice(1);
  const bytes = cardByteLength(fitted);
  if (bytes > maxBytes) throw new CardBudgetError(bytes, maxBytes);
  return fitted;
}

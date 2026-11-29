import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** Timeline item kind and version appended by the daemon and drawn by the client renderer. */
export const VERIFICATION_CARD_KIND = "verify-gate-result";
export const VERIFICATION_CARD_VERSION = 1;

/** Workspace metadata key holding a compact copy of the latest status. */
export const WORKSPACE_METADATA_KEY = "verify-gate.status";

// Keep this module free of relative imports: tests load it directly with Node.

/** Hard cap on the output tail stored in a card, well under the 64 KiB timeline item limit. */
export const OUTPUT_TAIL_MAX_CHARS = 4000;
/** Longest command accepted from settings or `/verify`, and stored in a card. */
export const MAX_COMMAND_CHARS = 2000;
/** Longest working directory stored in a card. Longer paths keep their end. */
export const MAX_CWD_CHARS = 1024;
export const MAX_DIFF_SUMMARY_CHARS = 512;
/** Serialized UTF-8 budget for one card, half of Paseo's 64 KiB timeline item ceiling. */
export const CARD_MAX_BYTES = 32 * 1024;

export const verificationStatusSchema = z.enum(["running", "passed", "failed", "timed_out", "error"]);
export type VerificationStatus = z.infer<typeof verificationStatusSchema>;

export const commandSourceSchema = z.enum(["explicit", "configured", "detected"]);
export type CommandSource = z.infer<typeof commandSourceSchema>;

/** Longest follow-up reason stored in a card. */
export const MAX_FOLLOWUP_REASON_CHARS = 256;

export const followupStatusSchema = z.enum(["sent", "limit_reached", "skipped", "error"]);

/** The automatic follow-up decided after a failed or timed out automatic run. */
export const verificationFollowupSchema = z.object({
  status: followupStatusSchema,
  attempt: z.number().int().min(0),
  maxAttempts: z.number().int().min(1),
  reason: z.string().max(MAX_FOLLOWUP_REASON_CHARS).optional(),
});
export type VerificationFollowup = z.infer<typeof verificationFollowupSchema>;

export const verificationCardSchema = z.object({
  status: verificationStatusSchema,
  command: z.string().max(MAX_COMMAND_CHARS),
  commandSource: commandSourceSchema,
  cwd: z.string().max(MAX_CWD_CHARS),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  durationMs: z.number().nullable(),
  exitCode: z.number().nullable(),
  diffSummary: z.string().max(MAX_DIFF_SUMMARY_CHARS).nullable(),
  outputTail: z.string().max(OUTPUT_TAIL_MAX_CHARS),
  truncated: z.boolean(),
  /** Absent on cards from runs without a follow-up decision and on older cards. */
  followup: verificationFollowupSchema.optional(),
});
export type VerificationCard = z.infer<typeof verificationCardSchema>;

export const workspaceVerificationStatusSchema = z.object({
  workspaceId: z.string(),
  runId: z.string(),
  agentId: z.string().nullable(),
  status: verificationStatusSchema,
  command: z.string(),
  commandSource: commandSourceSchema,
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  durationMs: z.number().nullable(),
  exitCode: z.number().nullable(),
});
export type WorkspaceVerificationStatus = z.infer<typeof workspaceVerificationStatusSchema>;

export const runVerifyRpc = defineRpc({
  name: "verify-gate.run",
  input: z.object({
    agentId: z.string().optional(),
    workspaceId: z.string(),
    cwd: z.string().max(4096).optional(),
    command: z.string().max(MAX_COMMAND_CHARS).optional(),
  }),
  output: z.object({
    started: z.boolean(),
    reason: z.string().optional(),
    status: workspaceVerificationStatusSchema.optional(),
  }),
});

export const getWorkspaceStatusesRpc = defineRpc({
  name: "verify-gate.statuses",
  input: z.object({}),
  output: z.object({
    statuses: z.record(z.string(), workspaceVerificationStatusSchema),
  }),
});

export const displaySettingsEventSchema = z.object({
  showComposerPill: z.boolean(),
  showWorkspaceBadges: z.boolean(),
});
export type DisplaySettingsEvent = z.infer<typeof displaySettingsEventSchema>;

/** Pushes the display settings now and after every change, from any client. */
export const displaySettingsSubscription = defineSubscription({
  name: "verify-gate.display-settings",
  input: z.object({}),
  event: displaySettingsEventSchema,
});

const TRUNCATED_SUFFIX = " ...[truncated]";
const PATH_PREFIX = "...";
const OUTPUT_MARKER = "[earlier output omitted]\n";

/** Drops a lone low surrogate left at the start of a cut string. */
function trimBrokenStart(text: string): string {
  const code = text.charCodeAt(0);
  return code >= 0xdc00 && code <= 0xdfff ? text.slice(1) : text;
}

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

/** Keeps the end of `text` within `max` characters behind `prefix`. Empty when nothing fits. */
export function keepTail(text: string, max: number, prefix: string): string {
  if (text.length <= max) return text;
  if (max <= prefix.length) return "";
  return prefix + trimBrokenStart(text.slice(text.length - (max - prefix.length)));
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function cardByteLength(card: VerificationCard): number {
  return utf8ByteLength(JSON.stringify(card));
}

/**
 * Caps every free-text field and then shrinks the output, command, and working directory until the
 * serialized card fits `maxBytes`. The result always passes `verificationCardSchema`.
 */
export function fitCardToByteBudget(card: VerificationCard, maxBytes = CARD_MAX_BYTES): VerificationCard {
  const outputTail = keepTail(card.outputTail, OUTPUT_TAIL_MAX_CHARS, OUTPUT_MARKER);
  const fitted: VerificationCard = {
    ...card,
    command: keepHead(card.command, MAX_COMMAND_CHARS),
    cwd: keepTail(card.cwd, MAX_CWD_CHARS, PATH_PREFIX),
    diffSummary: card.diffSummary === null ? null : keepHead(card.diffSummary, MAX_DIFF_SUMMARY_CHARS),
    outputTail,
    truncated: card.truncated || outputTail !== card.outputTail,
  };
  if (card.followup) {
    const { reason, ...rest } = card.followup;
    // Omit the key instead of storing `undefined`: timeline data must be plain JSON.
    fitted.followup = reason === undefined ? { ...rest } : { ...rest, reason: keepHead(reason, MAX_FOLLOWUP_REASON_CHARS) };
  } else {
    delete fitted.followup;
  }

  const MIN_FIELD = 64;
  for (let attempt = 0; attempt < 64; attempt++) {
    const over = cardByteLength(fitted) - maxBytes;
    if (over <= 0) return fitted;
    // Every character is at least one byte, so cutting `over` characters always makes progress.
    if (fitted.outputTail.length > 0) {
      const current = fitted.outputTail;
      const body = current.startsWith(OUTPUT_MARKER) ? current.slice(OUTPUT_MARKER.length) : current;
      const room = current.length - over - OUTPUT_MARKER.length;
      const kept = room > 0 ? trimBrokenStart(body.slice(Math.max(0, body.length - room))) : "";
      fitted.outputTail = kept ? OUTPUT_MARKER + kept : "";
      fitted.truncated = true;
    } else if (fitted.command.length > MIN_FIELD) {
      fitted.command = keepHead(fitted.command, Math.max(MIN_FIELD, fitted.command.length - over));
    } else if (fitted.cwd.length > MIN_FIELD) {
      fitted.cwd = keepTail(fitted.cwd, Math.max(MIN_FIELD, fitted.cwd.length - over), PATH_PREFIX);
    } else if (fitted.diffSummary !== null) {
      fitted.diffSummary = null;
    } else if (fitted.followup?.reason !== undefined) {
      const { reason: _dropped, ...rest } = fitted.followup;
      fitted.followup = rest;
    } else {
      fitted.command = keepHead(fitted.command, 16);
      fitted.cwd = keepTail(fitted.cwd, 16, PATH_PREFIX);
      return fitted;
    }
  }
  return fitted;
}

// Pure status derivation and display helpers shared by the daemon, client, and tests.
import type { SetupStatus, WarmupRecord, WarmupStatus, WarmupSummary } from "./contracts";

/** Inputs that decide a run's overall status. */
export interface StatusInputs {
  copiedCount: number;
  errorCount: number;
  setupStatus: SetupStatus | null;
  /** True while the copy phase is still in progress. */
  copying?: boolean;
}

/**
 * - running while copying or while the setup command runs
 * - cancelled when the setup command was cancelled and nothing else went wrong
 * - failed when something went wrong and nothing succeeded
 * - partial when something went wrong and something succeeded
 * - ready otherwise, including when nothing needed copying
 */
export function deriveStatus(input: StatusInputs): WarmupStatus {
  if (input.copying || input.setupStatus === "running") return "running";
  const setupFailed =
    input.setupStatus === "failed" || input.setupStatus === "timed_out" || input.setupStatus === "error";
  const problems = input.errorCount > 0 || setupFailed;
  const successes = input.copiedCount > 0 || input.setupStatus === "passed";
  if (input.setupStatus === "cancelled" && !problems) return "cancelled";
  if (!problems) return "ready";
  return successes ? "partial" : "failed";
}

export function summarize(record: WarmupRecord): WarmupSummary {
  return {
    runId: record.runId,
    workspaceId: record.workspaceId,
    worktreePath: record.worktreePath,
    status: record.status,
    copiedCount: record.copied.length,
    skippedCount: record.skipped.length,
    errorCount: record.errors.length,
    setupStatus: record.setup?.status ?? null,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
  };
}

export type BadgeTone = "muted" | "success" | "warning" | "danger" | "info";

export interface BadgePresentation {
  label: string;
  icon: string;
  tone: BadgeTone;
}

export function workspaceBadgeFor(summary: Pick<WarmupSummary, "status" | "copiedCount">): BadgePresentation {
  switch (summary.status) {
    case "running":
      return { label: "Warming", icon: "Flame", tone: "info" };
    case "ready":
      return {
        label: summary.copiedCount > 0 ? `Warmed · ${summary.copiedCount}` : "Warmed",
        icon: "Flame",
        tone: "success",
      };
    case "partial":
      return { label: "Partial", icon: "TriangleAlert", tone: "warning" };
    case "cancelled":
      return { label: "Warmup cancelled", icon: "CircleSlash", tone: "muted" };
    case "failed":
    default:
      return { label: "Warmup failed", icon: "CircleX", tone: "danger" };
  }
}

/** Panel heading for a status, or for a workspace that has not been warmed up. */
export function statusLabel(status: WarmupStatus | null): string {
  switch (status) {
    case "running":
      return "Warming up";
    case "ready":
      return "Ready";
    case "partial":
      return "Partial";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    default:
      return "Not run";
  }
}

export function setupStatusLabel(status: SetupStatus): string {
  switch (status) {
    case "running":
      return "Running";
    case "passed":
      return "Succeeded";
    case "failed":
      return "Failed";
    case "timed_out":
      return "Timed out";
    case "cancelled":
      return "Cancelled";
    case "error":
    default:
      return "Could not run";
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  if (kib < 1024) return `${kib < 10 ? kib.toFixed(1) : Math.round(kib)} KB`;
  const mib = kib / 1024;
  return `${mib < 10 ? mib.toFixed(1) : Math.round(mib)} MB`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds - minutes * 60);
  return `${minutes} min ${rest} s`;
}

export type IntegerInput = { ok: true; value: number } | { ok: false; error: string };

/** Parses a whole number typed into a settings field and checks its range. */
export function parseIntegerInput(text: string, min: number, max: number): IntegerInput {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return { ok: false, error: `Enter a whole number from ${min} to ${max}.` };
  const value = Number(trimmed);
  if (value < min || value > max) return { ok: false, error: `Enter a whole number from ${min} to ${max}.` };
  return { ok: true, value };
}

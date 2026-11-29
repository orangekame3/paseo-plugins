// Pure presentation helpers shared by client surfaces and tests. No relative imports.

export type VerificationStatusName = "running" | "passed" | "failed" | "timed_out" | "error";
export type BadgeTone = "muted" | "success" | "warning" | "danger" | "info";

export interface StatusBadge {
  icon: string;
  label: string;
  tone: BadgeTone;
}

/** Sidebar workspace row badge for a status. */
export function workspaceBadgeFor(status: VerificationStatusName): StatusBadge {
  switch (status) {
    case "passed":
      return { icon: "CheckCircle2", label: "Verified", tone: "success" };
    case "running":
      return { icon: "Loader", label: "Verifying", tone: "info" };
    case "failed":
    case "timed_out":
    case "error":
      return { icon: "XCircle", label: "Failed", tone: "danger" };
  }
}

/** Evidence card status label. */
export function cardLabelFor(status: VerificationStatusName): string {
  switch (status) {
    case "running":
      return "Running";
    case "passed":
      return "Verified";
    case "failed":
      return "Failed";
    case "timed_out":
      return "Timed Out";
    case "error":
      return "Error";
  }
}

/** Passing and running cards start collapsed; anything that needs attention starts expanded. */
export function outputExpandedByDefault(status: VerificationStatusName): boolean {
  return status === "failed" || status === "timed_out" || status === "error";
}

/** `850 ms`, `12.3 s`, `2 m 05 s`. */
export function formatDuration(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${minutes} m ${String(rest).padStart(2, "0")} s`;
}

export type TimeoutParse = { ok: true; value: number } | { ok: false; error: string };

/** Validates the timeout text field: whole seconds from `min` to `max`. */
export function parseTimeoutInput(text: string, min = 5, max = 1800): TimeoutParse {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return { ok: false, error: `Enter whole seconds from ${min} to ${max}.` };
  const value = Number(trimmed);
  if (value < min || value > max) return { ok: false, error: `Enter whole seconds from ${min} to ${max}.` };
  return { ok: true, value };
}

export type RetryLimitParse = { ok: true; value: number } | { ok: false; error: string };

/** Validates the auto-followup limit text field: a whole number from `min` to `max`. */
export function parseRetryLimitInput(text: string, min = 1, max = 10): RetryLimitParse {
  const trimmed = text.trim();
  const error = `Enter a whole number from ${min} to ${max}.`;
  if (!/^\d+$/.test(trimmed)) return { ok: false, error };
  const value = Number(trimmed);
  if (value < min || value > max) return { ok: false, error };
  return { ok: true, value };
}

export interface FollowupView {
  status: "sent" | "limit_reached" | "skipped" | "error";
  attempt: number;
  maxAttempts: number;
  reason?: string;
}

/** One-line status for the auto-followup decided after a run. */
export function followupLabelFor(followup: FollowupView): string {
  const reason = followup.reason?.trim();
  switch (followup.status) {
    case "sent":
      return `Auto-followup sent (${followup.attempt}/${followup.maxAttempts})`;
    case "limit_reached": {
      const count = followup.attempt;
      return `Auto-followup stopped after ${count} ${count === 1 ? "attempt" : "attempts"}`;
    }
    case "skipped":
      return reason ? `Auto-followup skipped: ${reason}` : "Auto-followup skipped";
    case "error":
      return reason ? `Auto-followup failed: ${reason}` : "Auto-followup failed";
  }
}

/** Badge tone for the auto-followup line. */
export function followupToneFor(status: FollowupView["status"]): BadgeTone {
  switch (status) {
    case "sent":
      return "info";
    case "limit_reached":
      return "warning";
    case "skipped":
      return "muted";
    case "error":
      return "danger";
  }
}

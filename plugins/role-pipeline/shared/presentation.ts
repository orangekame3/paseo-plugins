// Labels, tones, and step states for the panel, card, and badge. Pure, so tests load it directly.
import type { PipelineMode, PipelineRole, PipelineRun, PipelineStage, PipelineStatus } from "./contracts";

export type Tone = "muted" | "success" | "warning" | "danger" | "info";

export const STATUS_LABELS: Record<PipelineStatus, string> = {
  running: "Running",
  approved: "Ready for Git Ops",
  changes_requested: "Changes requested",
  needs_review: "Needs review",
  paused_attention: "Needs attention",
  completed: "Git Ops done",
  failed: "Failed",
  cancelled: "Cancelled",
};

export const STATUS_TONES: Record<PipelineStatus, Tone> = {
  running: "info",
  approved: "success",
  changes_requested: "warning",
  needs_review: "warning",
  paused_attention: "warning",
  completed: "success",
  failed: "danger",
  cancelled: "muted",
};

export const STATUS_ICONS: Record<PipelineStatus, string> = {
  running: "LoaderCircle",
  approved: "CircleCheck",
  changes_requested: "CircleAlert",
  needs_review: "Eye",
  paused_attention: "Hand",
  completed: "GitCommitHorizontal",
  failed: "CircleX",
  cancelled: "CircleSlash",
};

export const MODE_LABELS: Record<PipelineMode, string> = {
  qa: "QA review",
  ship: "Ship",
  fix: "Fix round",
  gitops: "Git Ops handoff",
};

export const ROLE_SHORT_LABELS: Record<PipelineRole, string> = {
  implementer: "Implementer",
  reviewer: "Reviewer & QA",
  gitOps: "Git Ops",
};

export const STAGE_LABELS: Record<PipelineStage, string> = {
  prepare: "Preparing",
  implement: "Implement",
  qa: "QA",
  fix: "Fix",
  gitops: "Git Ops",
  done: "Done",
};

export type StepKey = "implement" | "qa" | "fix" | "ready";
export type StepState = "pending" | "active" | "done" | "skipped" | "blocked";

export interface PipelineStep {
  key: StepKey;
  label: string;
  state: StepState;
}

const STEP_LABELS: Record<StepKey, string> = {
  implement: "Implement",
  qa: "QA",
  fix: "Fix",
  ready: "Ready for Git Ops",
};

const ORDER: Record<StepKey, number> = { implement: 0, qa: 1, fix: 2, ready: 3 };

function stepForStage(stage: PipelineStage): StepKey | null {
  if (stage === "implement" || stage === "qa" || stage === "fix") return stage;
  if (stage === "gitops") return "ready";
  return null;
}

/**
 * The Implement -> QA -> Fix -> Ready strip for a run. Runs that stop early (failed, cancelled,
 * waiting for attention) keep the stage they stopped in, which shows as blocked.
 */
export function pipelineSteps(run: PipelineRun): PipelineStep[] {
  const hasImplementer = run.mode === "ship" || run.mode === "fix" || run.workers.some((worker) => worker.role === "implementer");
  const fixed = run.fixRound > 0 || run.mode === "fix";
  const firstStep: StepKey = hasImplementer ? "implement" : "qa";

  let position: StepKey;
  let positionState: StepState;
  if (isActiveStatus(run.status)) {
    position = stepForStage(run.stage) ?? firstStep;
    positionState = run.status === "paused_attention" ? "blocked" : "active";
  } else if (run.status === "approved" || run.status === "completed") {
    position = "ready";
    positionState = "done";
  } else if (run.status === "changes_requested" || run.status === "needs_review") {
    position = "fix";
    positionState = "pending";
  } else {
    position = stepForStage(run.stage) ?? firstStep;
    positionState = "blocked";
  }

  return (["implement", "qa", "fix", "ready"] as const).map((key) => {
    let state: StepState;
    if (key === "implement" && !hasImplementer) state = "skipped";
    else if (ORDER[key] < ORDER[position]) state = key === "fix" && !fixed ? "skipped" : "done";
    else if (key === position) state = positionState;
    else state = "pending";
    return { key, label: STEP_LABELS[key], state };
  });
}

export function formatDuration(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return null;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function elapsedMs(run: PipelineRun, nowMs: number): number | null {
  const start = Date.parse(run.startedAt);
  if (!Number.isFinite(start)) return null;
  const end = run.finishedAt ? Date.parse(run.finishedAt) : nowMs;
  return Number.isFinite(end) ? Math.max(0, end - start) : null;
}

export function roundLabel(run: PipelineRun): string | null {
  if (run.mode === "fix") return `Fix round ${Math.max(1, run.fixRound)}`;
  if (run.mode !== "ship") return run.fixRound > 0 ? `Fix round ${run.fixRound}` : null;
  return `Round ${run.fixRound} of ${run.maxFixRounds}`;
}

export interface WorkspaceBadge {
  label: string;
  tone: Tone;
  icon: string;
}

export function workspaceBadgeFor(run: PipelineRun): WorkspaceBadge {
  if (run.status !== "running" && run.unresolvedWorkerId) return { label: "Locked", tone: "warning", icon: "Lock" };
  if (run.status === "running") {
    const stage = run.stage === "prepare" || run.stage === "done" ? "Pipeline" : STAGE_LABELS[run.stage];
    return { label: stage === "Pipeline" ? "Pipeline" : `${stage}…`, tone: "info", icon: "Workflow" };
  }
  const short: Record<Exclude<PipelineStatus, "running">, string> = {
    approved: "Ready",
    changes_requested: "Changes",
    needs_review: "Review",
    paused_attention: "Attention",
    completed: "Git Ops done",
    failed: "Failed",
    cancelled: "Cancelled",
  };
  return { label: short[run.status], tone: STATUS_TONES[run.status], icon: STATUS_ICONS[run.status] };
}

/** Statuses of a run that still holds its workspace. A paused run resumes once its worker finishes. */
export const ACTIVE_STATUSES: readonly PipelineStatus[] = ["running", "paused_attention"];

export function isActiveStatus(status: PipelineStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

/** Which panel actions apply to the latest run. */
export function availableActions(latest: PipelineRun | null, latestNonGitOps: PipelineRun | null) {
  const running = !!latest && isActiveStatus(latest.status);
  // A finished run whose worker could not be confirmed stopped still holds the workspace.
  const unresolved = latest && !running ? (latest.unresolvedWorkerId ?? null) : null;
  const locked = running || unresolved !== null;
  return {
    canStart: !locked,
    canCancel: locked,
    canFix: !locked && !!latestNonGitOps && (latestNonGitOps.status === "changes_requested" || latestNonGitOps.status === "needs_review"),
    canHandOff: !locked && latestNonGitOps?.status === "approved",
    attention: latest?.status === "paused_attention" ? latest.attentionAgentId : null,
    unresolved,
  };
}

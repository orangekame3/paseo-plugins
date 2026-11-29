// Automatic follow-up on verification failure: eligibility, retry streaks, agent readiness, and the
// prompt sent back to the agent. Keep this module free of relative imports and Node or React Native
// APIs: tests load it directly with Node, and every side effect is injected.

export type FollowupStatus = "sent" | "limit_reached" | "skipped" | "error";

/** What a card records about the follow-up decided for its run. Mirrors `verificationCardSchema.followup`. */
export interface FollowupState {
  status: FollowupStatus;
  attempt: number;
  maxAttempts: number;
  reason?: string;
}

export interface FollowupSettings {
  autoFollowupOnFailure: boolean;
  maxAutoFollowups: number;
}

/** Longest reason stored on a card. Matches the card schema. */
export const FOLLOWUP_REASON_MAX_CHARS = 256;
/** Output kept in a follow-up prompt. Smaller than the card tail so the prompt stays short. */
export const FOLLOWUP_OUTPUT_MAX_CHARS = 3000;
export const FOLLOWUP_COMMAND_MAX_CHARS = 500;
export const FOLLOWUP_CWD_MAX_CHARS = 300;
export const FOLLOWUP_DIFF_MAX_CHARS = 300;

const ELLIPSIS = "...";

function dropBrokenEnd(text: string): string {
  const code = text.charCodeAt(text.length - 1);
  return code >= 0xd800 && code <= 0xdbff ? text.slice(0, -1) : text;
}

function dropBrokenStart(text: string): string {
  const code = text.charCodeAt(0);
  return code >= 0xdc00 && code <= 0xdfff ? text.slice(1) : text;
}

/** Keeps the start of `text` within `max` characters, ending with `...` when cut. */
export function clipHead(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= ELLIPSIS.length) return dropBrokenEnd(text.slice(0, Math.max(0, max)));
  return dropBrokenEnd(text.slice(0, max - ELLIPSIS.length)) + ELLIPSIS;
}

/** Keeps the end of `text` within `max` characters, starting with `...` when cut. */
export function clipTail(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= ELLIPSIS.length) return dropBrokenStart(text.slice(text.length - Math.max(0, max)));
  return ELLIPSIS + dropBrokenStart(text.slice(text.length - (max - ELLIPSIS.length)));
}

/** Bounds a free-text reason for the card. */
export function boundReason(reason: string): string {
  return clipHead(reason.replace(/\s+/g, " ").trim(), FOLLOWUP_REASON_MAX_CHARS);
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  const text = String(error ?? "");
  return text || "Unknown error";
}

// ---------------------------------------------------------------------------------------------
// Eligibility

export interface EligibilityInput {
  settings: FollowupSettings;
  trigger: string;
  agentId: string | null;
  ownsStatus: boolean;
  finalStatus: string;
}

/** True when the run is one an automatic follow-up may answer. Readiness and limits are checked later. */
export function isFollowupEligible(input: EligibilityInput): boolean {
  return (
    input.settings.autoFollowupOnFailure === true &&
    input.trigger === "auto" &&
    input.agentId !== null &&
    input.ownsStatus === true &&
    (input.finalStatus === "failed" || input.finalStatus === "timed_out")
  );
}

// ---------------------------------------------------------------------------------------------
// Agent readiness

/** What the follow-up needs to know about an agent before prompting it. `null` means not found. */
export interface AgentReadiness {
  status: string | null;
  archived: boolean;
  pendingPermissions: number;
}

export interface ReadinessBlock {
  reason: string;
  /** The agent is already in another turn, so the retry streak no longer applies. */
  busy: boolean;
}

/** Why the agent cannot take a follow-up now, or null when it is idle and reachable. */
export function followupBlockFor(agent: AgentReadiness | null): ReadinessBlock | null {
  if (!agent) return { reason: "Agent not found.", busy: false };
  if (agent.archived) return { reason: "Agent is archived.", busy: false };
  if (agent.status === "closed") return { reason: "Agent is closed.", busy: false };
  if (agent.status === "running") return { reason: "Agent already started another turn.", busy: true };
  if (agent.status === "initializing") return { reason: "Agent is still starting.", busy: true };
  if (agent.pendingPermissions > 0) return { reason: "Agent is waiting for a permission decision.", busy: false };
  return null;
}

// ---------------------------------------------------------------------------------------------
// Retry streaks

/**
 * Consecutive automatic follow-ups per agent, plus the agents whose next turn was started by this
 * plugin. A turn the plugin did not start resets the agent's streak, so every user turn gets a fresh
 * retry budget.
 *
 * Every reset also advances the agent's lifecycle epoch. A follow-up captures the epoch before it
 * awaits anything and gives up, or leaves state alone, once the epoch has moved on. Epochs only
 * exist for agents a follow-up has captured, and are dropped when the agent is forgotten, so a
 * forgotten agent never reads back an epoch someone captured.
 */
export function createFollowupTracker() {
  const consecutive = new Map<string, number>();
  const pendingFollowupTurns = new Set<string>();
  const epochs = new Map<string, number>();
  /** Source of epoch values. Never reused, and never 0, the value of an agent with no epoch. */
  let sequence = 0;

  /** Invalidates every captured epoch of this agent. Agents nobody captured need no entry. */
  const bump = (agentId: string) => {
    if (epochs.has(agentId)) epochs.set(agentId, ++sequence);
  };
  const resetStreak = (agentId: string) => {
    consecutive.delete(agentId);
    bump(agentId);
  };

  return {
    count(agentId: string): number {
      return consecutive.get(agentId) ?? 0;
    },
    isPending(agentId: string): boolean {
      return pendingFollowupTurns.has(agentId);
    },
    /** The agent's current lifecycle epoch. 0 when no follow-up has captured it. */
    epoch(agentId: string): number {
      return epochs.get(agentId) ?? 0;
    },
    /** Starts tracking the agent's epoch if needed and returns it, for a later `epoch()` comparison. */
    captureEpoch(agentId: string): number {
      let value = epochs.get(agentId);
      if (value === undefined) {
        value = ++sequence;
        epochs.set(agentId, value);
      }
      return value;
    },
    /**
     * Claims `attempt` before sending: the streak counts it and the next turn is marked as the
     * plugin's, since that turn can start before `send()` resolves.
     */
    reserve(agentId: string, attempt: number): void {
      consecutive.set(agentId, attempt);
      pendingFollowupTurns.add(agentId);
    },
    /**
     * Undoes `reserve` after a failed send, only while nothing newer happened: same epoch and no
     * later reservation. Returns whether it rolled back.
     */
    release(agentId: string, epoch: number, attempt: number): boolean {
      if (epochs.get(agentId) !== epoch || consecutive.get(agentId) !== attempt) return false;
      if (attempt > 1) consecutive.set(agentId, attempt - 1);
      else consecutive.delete(agentId);
      pendingFollowupTurns.delete(agentId);
      return true;
    },
    /** A verification passed, or the agent moved on. A follow-up turn already on its way keeps its flag. */
    resetStreak,
    /** `agent.turn.before`: consume the plugin's flag, or start a fresh budget for a user turn. */
    onTurnStarted(agentId: string): void {
      if (pendingFollowupTurns.has(agentId)) {
        pendingFollowupTurns.delete(agentId);
      } else {
        resetStreak(agentId);
      }
    },
    /** `agent.turn.after`: a canceled or failed turn ends the streak. */
    onTurnEnded(agentId: string, outcomeKind: string): void {
      if (outcomeKind === "completed") return;
      pendingFollowupTurns.delete(agentId);
      resetStreak(agentId);
    },
    /** `agent.archive.after` and `agent.close.after`. */
    forget(agentId: string): void {
      consecutive.delete(agentId);
      pendingFollowupTurns.delete(agentId);
      epochs.delete(agentId);
    },
    clear(): void {
      consecutive.clear();
      pendingFollowupTurns.clear();
      epochs.clear();
    },
    /** Tracked agent count, for tests and leak checks. */
    size(): number {
      return new Set([...consecutive.keys(), ...pendingFollowupTurns, ...epochs.keys()]).size;
    },
  };
}

export type FollowupTracker = ReturnType<typeof createFollowupTracker>;

// ---------------------------------------------------------------------------------------------
// Prompt

export interface FollowupPromptInput {
  attempt: number;
  maxAttempts: number;
  status: "failed" | "timed_out";
  command: string;
  cwd: string;
  exitCode: number | null;
  diffSummary: string | null;
  outputTail: string;
}

/** A fence longer than any backtick run in `text`, so output cannot close it early. */
function fenceFor(text: string): string {
  let longest = 0;
  for (const match of text.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  return "`".repeat(Math.max(3, longest + 1));
}

/** The message sent to the agent after a failed or timed out automatic verification. */
export function buildFollowupPrompt(input: FollowupPromptInput): string {
  const timedOut = input.status === "timed_out";
  const statusText = timedOut ? "timed out" : "failed";
  const lines = [
    `Verify Gate: the automatic verification after your last turn ${statusText} (auto-followup ${input.attempt}/${input.maxAttempts}).`,
    "",
    `Status: ${statusText}`,
    `Command: ${clipHead(input.command.trim(), FOLLOWUP_COMMAND_MAX_CHARS)}`,
    `Working directory: ${clipTail(input.cwd, FOLLOWUP_CWD_MAX_CHARS)}`,
  ];
  if (input.exitCode !== null) lines.push(`Exit code: ${input.exitCode}`);
  if (input.diffSummary) lines.push(`Changes: ${clipHead(input.diffSummary.trim(), FOLLOWUP_DIFF_MAX_CHARS)}`);

  const output = clipTail(input.outputTail.trim(), FOLLOWUP_OUTPUT_MAX_CHARS);
  lines.push("");
  if (output) {
    const fence = fenceFor(output);
    lines.push("Output tail:", fence, output, fence);
  } else {
    lines.push("The command produced no output.");
  }

  lines.push(
    "",
    timedOut
      ? "Find out why the command did not finish in time and fix the root cause, such as a hanging test or a command waiting for input."
      : "Fix the root cause of this verification failure.",
    "Then run the same command to confirm it passes. Do not skip, disable, or weaken tests or checks to make it pass.",
    "If the failure is unrelated to your changes or cannot be fixed, explain why and stop.",
  );
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------
// Decision

export interface VerificationOutcome {
  trigger: string;
  agentId: string | null;
  ownsStatus: boolean;
  finalStatus: string;
  card: {
    command: string;
    cwd: string;
    exitCode: number | null;
    diffSummary: string | null;
    outputTail: string;
  };
  /** Re-checked after every await: false once a newer run or shutdown took over. */
  isCurrent?: () => boolean;
  /**
   * The agent's epoch captured when the run started (`tracker.captureEpoch`). Lets a user turn that
   * started and ended while the command ran invalidate the follow-up. Captured on entry if omitted.
   */
  epoch?: number;
}

export interface FollowupDeps {
  tracker: FollowupTracker;
  /** Reads the agent's current state. Resolves `null` when the agent no longer exists. */
  inspect(agentId: string): Promise<AgentReadiness | null>;
  send(agentId: string, prompt: string): Promise<void>;
  log?: (message: string, error?: unknown) => void;
}

/**
 * Updates the retry streak for a finished run and sends a follow-up prompt when allowed. Returns what
 * the run's card should show, or null when the card stays as it is. Never throws.
 */
export async function handleVerificationOutcome(
  outcome: VerificationOutcome,
  settings: FollowupSettings,
  deps: FollowupDeps,
): Promise<FollowupState | null> {
  const { agentId } = outcome;
  const isCurrent = outcome.isCurrent ?? (() => true);
  if (agentId === null || !outcome.ownsStatus) return null;

  if (outcome.finalStatus === "passed") {
    deps.tracker.resetStreak(agentId);
    return null;
  }
  if (!isFollowupEligible({ settings, trigger: outcome.trigger, agentId, ownsStatus: outcome.ownsStatus, finalStatus: outcome.finalStatus })) {
    return null;
  }

  const { tracker } = deps;
  const epoch = outcome.epoch ?? tracker.captureEpoch(agentId);
  // A user turn, cancel, pass, archive, or close since the run started: this failure is stale.
  const stale = () => !isCurrent() || tracker.epoch(agentId) !== epoch;
  if (stale()) return null;

  const maxAttempts = settings.maxAutoFollowups;
  const before = tracker.count(agentId);
  if (before >= maxAttempts) return { status: "limit_reached", attempt: before, maxAttempts };

  let readiness: AgentReadiness | null;
  try {
    readiness = await deps.inspect(agentId);
  } catch (error) {
    if (stale()) return null;
    return {
      status: "skipped",
      attempt: tracker.count(agentId),
      maxAttempts,
      reason: boundReason(`Could not read agent state: ${errorMessage(error)}`),
    };
  }
  if (stale()) return null;

  // Re-read: another follow-up for this agent may have reserved an attempt while we awaited.
  const current = tracker.count(agentId);
  if (current >= maxAttempts) return { status: "limit_reached", attempt: current, maxAttempts };

  const block = followupBlockFor(readiness);
  if (block) {
    if (block.busy) tracker.resetStreak(agentId);
    return { status: "skipped", attempt: current, maxAttempts, reason: boundReason(block.reason) };
  }

  const attempt = current + 1;
  const prompt = buildFollowupPrompt({
    attempt,
    maxAttempts,
    status: outcome.finalStatus === "timed_out" ? "timed_out" : "failed",
    ...outcome.card,
  });

  // Reserve synchronously after the last check, so overlapping failures cannot both pass the limit.
  tracker.reserve(agentId, attempt);
  try {
    await deps.send(agentId, prompt);
  } catch (error) {
    // Roll back only our own reservation; a newer lifecycle event or reservation stays as it is.
    tracker.release(agentId, epoch, attempt);
    deps.log?.("Sending auto-followup failed", error);
    return { status: "error", attempt: attempt - 1, maxAttempts, reason: boundReason(errorMessage(error)) };
  }
  // Nothing to record: the attempt was reserved before sending, and a reset since then stands.
  return { status: "sent", attempt, maxAttempts };
}

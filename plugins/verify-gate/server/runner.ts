import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  fitCardToByteBudget,
  OUTPUT_TAIL_MAX_CHARS,
  VERIFICATION_CARD_KIND,
  VERIFICATION_CARD_VERSION,
  WORKSPACE_METADATA_KEY,
  type VerificationCard,
  type WorkspaceVerificationStatus,
} from "../shared/contracts";
import {
  countUntracked,
  DETECTION_FILES,
  parseGitShortStat,
  porcelainHasChanges,
  resolveVerificationCommand,
  truncateOutputTail,
} from "../shared/detection";
import { createFollowupTracker, handleVerificationOutcome, type AgentReadiness } from "../shared/followup";
import type { VerifyGateSettingsValues } from "../shared/settings";
import {
  createVerifyCoordinator,
  type RunPlan,
  type RunSink,
  type RunSkip,
  type RunTrigger,
  type StartResult,
} from "./coordinator";
import { runShellCommand } from "./exec";

type PaseoApi = PluginHandlerContext["paseo"];

const GIT_TIMEOUT_MS = 15_000;
/** Largest repo file read for detection. Bigger files are treated as unreadable. */
const MAX_DETECTION_FILE_BYTES = 512 * 1024;

interface GitResult {
  ok: boolean;
  stdout: string;
}

function git(cwd: string, args: string[], signal?: AbortSignal): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, signal, windowsHide: true },
      (error, stdout) => resolve({ ok: !error, stdout: typeof stdout === "string" ? stdout : String(stdout ?? "") }),
    );
  });
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function readSmallText(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_DETECTION_FILE_BYTES) return null;
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Reads only what detection needs from the working directory root. Never throws. */
export async function inspectRepo(cwd: string) {
  const present = await Promise.all(DETECTION_FILES.map(async (name) => [name, await isFile(join(cwd, name))] as const));
  const filesPresent = new Set(present.filter(([, exists]) => exists).map(([name]) => name as string));

  let packageJsonScripts: Record<string, unknown> | null = null;
  if (filesPresent.has("package.json")) {
    const text = await readSmallText(join(cwd, "package.json"));
    try {
      const parsed: unknown = text ? JSON.parse(text) : null;
      const scripts = (parsed as { scripts?: unknown } | null)?.scripts;
      if (scripts && typeof scripts === "object" && !Array.isArray(scripts)) {
        packageJsonScripts = scripts as Record<string, unknown>;
      }
    } catch {
      packageJsonScripts = null;
    }
  }

  const taskfileName = filesPresent.has("Taskfile.yaml") ? "Taskfile.yaml" : filesPresent.has("Taskfile.yml") ? "Taskfile.yml" : null;
  const taskfileText = taskfileName ? await readSmallText(join(cwd, taskfileName)) : null;
  const makefileText = filesPresent.has("Makefile") ? await readSmallText(join(cwd, "Makefile")) : null;

  return { filesPresent, packageJsonScripts, taskfileText, makefileText };
}

/** `git diff HEAD --shortstat` plus untracked files, or null outside a repository. */
export async function readDiffSummary(cwd: string): Promise<string | null> {
  const [diff, status] = await Promise.all([
    git(cwd, ["diff", "HEAD", "--shortstat"]),
    git(cwd, ["status", "--porcelain"]),
  ]);
  if (!status.ok) return null;
  // A repository without commits has no HEAD; fall back to the staged diff.
  const shortstat = diff.ok ? diff.stdout : (await git(cwd, ["diff", "--cached", "--shortstat"])).stdout;
  return parseGitShortStat(shortstat, countUntracked(status.stdout));
}

export interface VerifyRequest {
  paseo: PaseoApi;
  workspaceId: string;
  agentId: string | null;
  cwd: string;
  trigger: RunTrigger;
  explicitCommand?: string;
  settings: VerifyGateSettingsValues;
  /**
   * The agent's follow-up epoch, captured by the caller before any await of its own (such as reading
   * settings), so lifecycle events in that window still invalidate the follow-up.
   */
  followupEpoch?: number;
}

function createSink(paseo: PaseoApi, workspaceId: string, agentId: string | null): RunSink {
  return {
    async appendCard(runId: string, card: VerificationCard) {
      if (!agentId) return;
      await paseo.agents.ref(agentId).timeline.append({
        type: "plugin",
        id: `verify-gate-${runId}`,
        kind: VERIFICATION_CARD_KIND,
        version: VERIFICATION_CARD_VERSION,
        // Paseo rejects items above 64 KiB; fit every card well under that.
        data: { ...fitCardToByteBudget(card) },
      });
    },
    async writeMetadata(status: WorkspaceVerificationStatus) {
      await paseo.workspaces.ref(workspaceId).setMetadata({
        [WORKSPACE_METADATA_KEY]: {
          status: status.status,
          runId: status.runId,
          command: status.command,
          startedAt: status.startedAt,
          finishedAt: status.finishedAt,
          exitCode: status.exitCode,
        },
      });
    },
  };
}

async function planRun(request: VerifyRequest, signal: AbortSignal): Promise<RunPlan | RunSkip> {
  const { cwd, trigger, settings } = request;
  if (!(await isDirectory(cwd))) return { kind: "skip", reason: `Working directory not found: ${cwd}` };

  if (trigger === "auto" && settings.requireGitChanges) {
    const status = await git(cwd, ["status", "--porcelain"], signal);
    if (!status.ok) return { kind: "skip", reason: "Not a git repository" };
    if (!porcelainHasChanges(status.stdout)) return { kind: "skip", reason: "No uncommitted changes" };
  }

  const repo = await inspectRepo(cwd);
  const resolved = resolveVerificationCommand({
    explicitCommand: request.explicitCommand,
    configuredCommand: settings.defaultCommand,
    ...repo,
  });
  if (!resolved) {
    return {
      kind: "skip",
      reason: "No verification command found. Set a default command in Verify Gate settings or pass one to /verify.",
    };
  }
  return { kind: "run", command: resolved.command, commandSource: resolved.source, cwd };
}

/** Reads what the follow-up needs from the agent's latest snapshot. Null when the agent is gone. */
async function inspectAgent(paseo: PaseoApi, agentId: string): Promise<AgentReadiness | null> {
  const result = await paseo.agents.ref(agentId).refresh();
  if (!result) return null;
  const { agent } = result;
  return {
    status: agent.status ?? null,
    archived: Boolean(agent.archivedAt),
    pendingPermissions: agent.pendingPermissions?.length ?? 0,
  };
}

export function createVerifyRunner() {
  const tracker = createFollowupTracker();
  const log = (message: string, error?: unknown) => console.error(`[verify-gate] ${message}`, error ?? "");
  const coordinator = createVerifyCoordinator({
    exec: (options) => runShellCommand(options),
    diffSummary: readDiffSummary,
    formatOutput: (raw, alreadyTruncated) => truncateOutputTail(raw, OUTPUT_TAIL_MAX_CHARS, alreadyTruncated),
  });

  return {
    run(request: VerifyRequest): Promise<StartResult> {
      // Captured before the command runs, so a user turn during the run invalidates its follow-up.
      const epoch =
        request.trigger === "auto" && request.agentId !== null && request.settings.autoFollowupOnFailure
          ? (request.followupEpoch ?? tracker.captureEpoch(request.agentId))
          : undefined;
      return coordinator.start({
        workspaceId: request.workspaceId,
        agentId: request.agentId,
        trigger: request.trigger,
        timeoutMs: request.settings.timeoutSeconds * 1000,
        sink: createSink(request.paseo, request.workspaceId, request.agentId),
        plan: (signal) => planRun(request, signal),
        onFinished: (outcome) =>
          handleVerificationOutcome({ ...outcome, epoch }, request.settings, {
            tracker,
            inspect: (agentId) => inspectAgent(request.paseo, agentId),
            send: (agentId, prompt) => request.paseo.agents.ref(agentId).send(prompt),
            log,
          }),
      });
    },
    statuses: () => coordinator.statuses(),
    /** Lifecycle notifications that keep the auto-followup retry streaks accurate. */
    followups: {
      captureEpoch: (agentId: string) => tracker.captureEpoch(agentId),
      onTurnStarted: (agentId: string) => tracker.onTurnStarted(agentId),
      onTurnEnded: (agentId: string, outcomeKind: string) => tracker.onTurnEnded(agentId, outcomeKind),
      forget: (agentId: string) => tracker.forget(agentId),
    },
    async dispose() {
      await coordinator.dispose();
      tracker.clear();
    },
  };
}

export type VerifyRunner = ReturnType<typeof createVerifyRunner>;

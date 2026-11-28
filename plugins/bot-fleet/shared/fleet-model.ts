/**
 * Pure fleet logic: classification, profile matching, ordering, workspace rollups, and
 * permission responses. No React, React Native, or Node imports so it runs under `node --test`.
 *
 * The `*Like` interfaces are structural subsets of the Paseo SDK payloads
 * (`AgentSnapshotPayload`, `AgentPermissionRequest`, `AgentProfile`, `ProjectPlacementPayload`,
 * `WorkspaceDescriptorPayload`), so real payloads can be passed without conversion.
 */

export type BotState = "needs_attention" | "error" | "working" | "idle";

/** Attention-first order: lower sorts first. */
export const BOT_STATE_PRIORITY: Readonly<Record<BotState, number>> = {
  needs_attention: 0,
  error: 1,
  working: 2,
  idle: 3,
};

export const BOT_STATE_LABELS: Readonly<Record<BotState, string>> = {
  needs_attention: "Needs you",
  error: "Error",
  working: "Working",
  idle: "Idle",
};

export interface PermissionActionLike {
  readonly id: string;
  readonly label: string;
  readonly behavior: "allow" | "deny";
  readonly variant?: "primary" | "secondary" | "danger";
  readonly intent?: string;
}

export interface PermissionRequestLike {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly title?: string;
  readonly description?: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly detail?: unknown;
  readonly actions?: readonly PermissionActionLike[];
}

export interface FleetAgentLike {
  readonly id: string;
  readonly provider: string;
  readonly model?: string | null;
  readonly currentModeId?: string | null;
  readonly status: string;
  readonly title?: string | null;
  readonly cwd?: string;
  readonly workspaceId?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly pendingPermissions?: readonly PermissionRequestLike[];
  readonly requiresAttention?: boolean;
  readonly attentionReason?: "finished" | "error" | "permission" | null;
  readonly lastError?: string;
  readonly archivedAt?: string | null;
  readonly background?: boolean;
  readonly internal?: boolean;
}

export interface AgentProfileLike {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly model?: string;
  readonly modeId?: string;
}

export interface PlacementLike {
  readonly projectName?: string;
  readonly workspaceName?: string | null;
  readonly checkout?: { readonly currentBranch?: string | null } | null;
}

export interface WorkspaceLike {
  readonly id: string;
  readonly name?: string;
  readonly title?: string | null;
  readonly projectDisplayName?: string;
}

export interface FleetEntry {
  readonly agent: FleetAgentLike;
  readonly project?: PlacementLike | null;
}

export interface FleetBot {
  readonly id: string;
  readonly state: BotState;
  readonly title: string;
  readonly profileName: string;
  /** True when `profileName` came from a configured Agent Profile rather than the provider id. */
  readonly profileMatched: boolean;
  readonly provider: string;
  readonly model: string | null;
  readonly workspaceId: string | null;
  readonly workspaceLabel: string | null;
  readonly projectName: string | null;
  readonly branch: string | null;
  readonly updatedAt: string | null;
  readonly pendingPermissions: readonly PermissionRequestLike[];
  readonly attentionReason: "finished" | "error" | "permission" | null;
  readonly lastError: string | null;
  readonly background: boolean;
}

// ---------------------------------------------------------------------------
// Classification

export function classifyBotState(agent: Pick<FleetAgentLike, "status" | "pendingPermissions" | "requiresAttention">): BotState {
  if ((agent.pendingPermissions?.length ?? 0) > 0 || agent.requiresAttention === true) return "needs_attention";
  if (agent.status === "error") return "error";
  if (agent.status === "running" || agent.status === "initializing") return "working";
  return "idle";
}

/** Closed and archived agents leave the fleet; internal helpers never join it. */
export function isFleetMember(agent: FleetAgentLike, options: { includeBackground?: boolean } = {}): boolean {
  if (agent.archivedAt) return false;
  if (agent.status === "closed") return false;
  if (agent.internal === true) return false;
  if (agent.background === true && options.includeBackground !== true) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Profile matching

/**
 * The Agent Profile that best describes a running agent, or null. A profile must use the agent's
 * provider; a profile that pins a model must match it. Among candidates, a model match outranks a
 * provider-only profile and a matching `modeId` breaks ties. Earlier profiles win remaining ties.
 */
export function matchAgentProfile(
  agent: Pick<FleetAgentLike, "provider" | "model" | "currentModeId">,
  profiles: readonly AgentProfileLike[] | null | undefined,
): AgentProfileLike | null {
  if (!profiles || profiles.length === 0) return null;
  let best: AgentProfileLike | null = null;
  let bestScore = -1;
  for (const profile of profiles) {
    if (!profile || profile.provider !== agent.provider) continue;
    let score = 0;
    if (profile.model) {
      if (profile.model !== agent.model) continue;
      score += 2;
    }
    if (profile.modeId && agent.currentModeId && profile.modeId === agent.currentModeId) score += 1;
    if (score > bestScore) {
      best = profile;
      bestScore = score;
    }
  }
  return best;
}

/** Friendly role label: the matched profile's name, else the provider id. */
export function matchAgentProfileName(
  agent: Pick<FleetAgentLike, "provider" | "model" | "currentModeId">,
  profiles: readonly AgentProfileLike[] | null | undefined,
): string {
  const name = matchAgentProfile(agent, profiles)?.name?.trim();
  return name ? name : agent.provider;
}

// ---------------------------------------------------------------------------
// Ordering and counts

function timestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export interface SortableBot {
  readonly id: string;
  readonly state: BotState;
  readonly updatedAt?: string | null;
}

export function compareFleetBots(a: SortableBot, b: SortableBot): number {
  const byState = BOT_STATE_PRIORITY[a.state] - BOT_STATE_PRIORITY[b.state];
  if (byState !== 0) return byState;
  const byTime = timestamp(b.updatedAt) - timestamp(a.updatedAt);
  if (byTime !== 0) return byTime;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Attention first, then errors, working, idle; newest update first; id as a stable tie-breaker. */
export function sortFleetBots<Bot extends SortableBot>(bots: readonly Bot[]): Bot[] {
  return [...bots].sort(compareFleetBots);
}

export interface FleetCounts {
  readonly total: number;
  readonly needsAttention: number;
  readonly error: number;
  readonly working: number;
  readonly idle: number;
}

export function summarizeFleetCounts(bots: readonly Pick<SortableBot, "state">[]): FleetCounts {
  let needsAttention = 0;
  let error = 0;
  let working = 0;
  let idle = 0;
  for (const bot of bots) {
    if (bot.state === "needs_attention") needsAttention += 1;
    else if (bot.state === "error") error += 1;
    else if (bot.state === "working") working += 1;
    else idle += 1;
  }
  return { total: bots.length, needsAttention, error, working, idle };
}

/** The most severe state in the fleet, or "idle" when empty. */
export function topFleetState(bots: readonly Pick<SortableBot, "state">[]): BotState {
  let top: BotState = "idle";
  for (const bot of bots) {
    if (BOT_STATE_PRIORITY[bot.state] < BOT_STATE_PRIORITY[top]) top = bot.state;
  }
  return top;
}

// ---------------------------------------------------------------------------
// Workspace rollup

export type BadgeTone = "muted" | "success" | "warning" | "danger" | "info";

export interface WorkspaceBadge {
  readonly state: BotState;
  readonly label: string;
  readonly tone: BadgeTone;
  readonly count: number;
}

/** The single highest-priority badge for a workspace row, or null without fleet agents. */
export function rollupWorkspaceBadge(
  bots: readonly Pick<FleetBot, "state" | "pendingPermissions">[],
): WorkspaceBadge | null {
  if (bots.length === 0) return null;
  const state = topFleetState(bots);
  const matching = bots.filter((bot) => bot.state === state);
  const count = matching.length;
  switch (state) {
    case "needs_attention": {
      const approvals = matching.some((bot) => bot.pendingPermissions.length > 0);
      return { state, label: approvals ? "Approval" : "Attention", tone: "warning", count };
    }
    case "error":
      return { state, label: "Error", tone: "danger", count };
    case "working":
      return { state, label: "Working", tone: "info", count };
    default:
      return { state, label: "Ready", tone: "success", count };
  }
}

/** Groups bots by workspace id so every workspace row can read its badge in O(1). */
export function rollupByWorkspace(bots: readonly FleetBot[]): ReadonlyMap<string, WorkspaceBadge> {
  const groups = new Map<string, FleetBot[]>();
  for (const bot of bots) {
    if (!bot.workspaceId) continue;
    const group = groups.get(bot.workspaceId);
    if (group) group.push(bot);
    else groups.set(bot.workspaceId, [bot]);
  }
  const badges = new Map<string, WorkspaceBadge>();
  for (const [workspaceId, group] of groups) {
    const badge = rollupWorkspaceBadge(group);
    if (badge) badges.set(workspaceId, badge);
  }
  return badges;
}

// ---------------------------------------------------------------------------
// Fleet construction

export interface BuildFleetOptions {
  readonly profiles?: readonly AgentProfileLike[] | null;
  readonly workspaces?: ReadonlyMap<string, WorkspaceLike> | null;
  readonly includeBackground?: boolean;
}

function nonEmpty(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function toFleetBot(entry: FleetEntry, options: BuildFleetOptions = {}): FleetBot {
  const { agent, project } = entry;
  const workspace = agent.workspaceId ? options.workspaces?.get(agent.workspaceId) : undefined;
  const profile = matchAgentProfile(agent, options.profiles);
  const workspaceLabel =
    nonEmpty(workspace?.title) ?? nonEmpty(project?.workspaceName) ?? nonEmpty(workspace?.name) ?? null;
  const projectName = nonEmpty(project?.projectName) ?? nonEmpty(workspace?.projectDisplayName) ?? null;
  return {
    id: agent.id,
    state: classifyBotState(agent),
    title: nonEmpty(agent.title) ?? "Untitled agent",
    profileName: nonEmpty(profile?.name) ?? agent.provider,
    profileMatched: Boolean(nonEmpty(profile?.name)),
    provider: agent.provider,
    model: nonEmpty(agent.model) ?? null,
    workspaceId: agent.workspaceId ?? null,
    workspaceLabel,
    projectName,
    branch: nonEmpty(project?.checkout?.currentBranch) ?? null,
    updatedAt: agent.updatedAt ?? null,
    pendingPermissions: agent.pendingPermissions ?? [],
    attentionReason: agent.attentionReason ?? null,
    lastError: nonEmpty(agent.lastError) ?? null,
    background: agent.background === true,
  };
}

export function buildFleetBots(entries: Iterable<FleetEntry>, options: BuildFleetOptions = {}): FleetBot[] {
  const bots: FleetBot[] = [];
  for (const entry of entries) {
    if (!isFleetMember(entry.agent, options)) continue;
    bots.push(toFleetBot(entry, options));
  }
  return sortFleetBots(bots);
}

export type FleetFilter = "all" | "needs_attention" | "working" | "idle";

export function filterFleetBots(bots: readonly FleetBot[], filter: FleetFilter): FleetBot[] {
  if (filter === "all") return [...bots];
  if (filter === "needs_attention") return bots.filter((bot) => bot.state === "needs_attention" || bot.state === "error");
  return bots.filter((bot) => bot.state === filter);
}

/** Bots for the compact sidebar list. */
export function selectSidebarBots(
  bots: readonly FleetBot[],
  options: { readonly max: number; readonly hideIdle: boolean },
): FleetBot[] {
  const max = Math.max(0, Math.floor(options.max));
  if (max === 0) return [];
  const visible = options.hideIdle ? bots.filter((bot) => bot.state !== "idle") : bots;
  return visible.slice(0, max);
}

// ---------------------------------------------------------------------------
// Permissions

export type PermissionDecision = "allow" | "deny";

/** Structural copy of the SDK's `AgentPermissionResponse`; client code asserts compatibility. */
export type PermissionResponse =
  | { behavior: "allow"; selectedActionId?: string }
  | { behavior: "deny"; selectedActionId?: string; message?: string };

export const DENY_MESSAGE = "The user denied this request from Bot Fleet.";

function pickAction(request: PermissionRequestLike, decision: PermissionDecision): PermissionActionLike | null {
  const actions = (request.actions ?? []).filter((action) => action.behavior === decision);
  if (actions.length === 0) return null;
  const preferred = decision === "allow" ? "primary" : "danger";
  return actions.find((action) => action.variant === preferred) ?? actions[0] ?? null;
}

/**
 * The response for an explicit Approve or Deny press. When the request offers actions, the
 * matching action is selected so providers that branch on action ids behave as in Paseo's own UI.
 */
export function buildPermissionResponse(request: PermissionRequestLike, decision: PermissionDecision): PermissionResponse {
  const action = pickAction(request, decision);
  if (decision === "allow") {
    return action ? { behavior: "allow", selectedActionId: action.id } : { behavior: "allow" };
  }
  return action
    ? { behavior: "deny", selectedActionId: action.id, message: DENY_MESSAGE }
    : { behavior: "deny", message: DENY_MESSAGE };
}

/** Questions need typed answers, so they are answered in the agent view instead of inline. */
export function canRespondInline(request: PermissionRequestLike): boolean {
  return request.kind !== "question";
}

export function permissionActionLabel(request: PermissionRequestLike, decision: PermissionDecision): string {
  const action = pickAction(request, decision);
  if (action?.label) return action.label;
  return decision === "allow" ? "Approve" : "Deny";
}

function stringField(record: unknown, key: string): string | null {
  if (!record || typeof record !== "object") return null;
  const value = (record as Record<string, unknown>)[key];
  if (typeof value === "string") return nonEmpty(value);
  if (Array.isArray(value) && value.every((part) => typeof part === "string")) return nonEmpty(value.join(" "));
  return null;
}

export interface PermissionSummary {
  readonly title: string;
  readonly description: string | null;
  /** A command, path, or URL the request acts on. */
  readonly target: string | null;
}

const TARGET_KEYS = ["command", "cmd", "filePath", "file_path", "path", "url", "pattern", "query"] as const;

export function summarizePermission(request: PermissionRequestLike): PermissionSummary {
  let target: string | null = null;
  for (const key of TARGET_KEYS) {
    target = stringField(request.detail, key) ?? stringField(request.input, key);
    if (target) break;
  }
  if (target && target.length > 240) target = `${target.slice(0, 239)}…`;
  return {
    title: nonEmpty(request.title) ?? nonEmpty(request.name) ?? "Permission request",
    description: nonEmpty(request.description),
    target,
  };
}

export function describeModel(bot: Pick<FleetBot, "provider" | "model">): string {
  return bot.model ? `${bot.provider}/${bot.model}` : bot.provider;
}

export function describeLocation(bot: Pick<FleetBot, "projectName" | "workspaceLabel" | "branch">): string | null {
  const parts: string[] = [];
  if (bot.projectName) parts.push(bot.projectName);
  if (bot.workspaceLabel && bot.workspaceLabel !== bot.projectName) parts.push(bot.workspaceLabel);
  const place = parts.join(" / ");
  if (bot.branch) return place ? `${place} @ ${bot.branch}` : bot.branch;
  return place || null;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "Unknown error";
}

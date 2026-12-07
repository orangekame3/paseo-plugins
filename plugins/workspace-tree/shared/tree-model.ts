// Pure tree logic shared by the sidebar view and the workspace row badge.
// Keep this module free of runtime imports: tests load it directly with Node.

export const INDICATORS = ["needs_input", "failed", "running", "attention", "done"] as const;
export type Indicator = (typeof INDICATORS)[number];

export type SortOrder = "recent" | "created" | "name";

/** Deepest indent level drawn; deeper descendants keep nesting logically but stop shifting right. */
export const MAX_INDENT_DEPTH = 4;

export const UNTITLED = "Untitled";

// ---------------------------------------------------------------------------
// Text helpers

export function resolveTitle(title: string | null | undefined, name: string | null | undefined): string {
  return title?.trim() || name?.trim() || UNTITLED;
}

/** Shorten to at most `max` characters, ending with an ellipsis when cut. */
export function truncate(text: string, max: number): string {
  const chars = Array.from(text.trim());
  if (max <= 0) return "";
  if (chars.length <= max) return chars.join("");
  if (max === 1) return "…";
  return chars.slice(0, max - 1).join("").trimEnd() + "…";
}

// ---------------------------------------------------------------------------
// Row details

/** The time a row shows: last prompt, else last status change, else creation. */
export function effectiveTimestamp(workspace: {
  readonly lastPromptAt: string | null;
  readonly statusEnteredAt: string | null;
  readonly createdAt: string | null;
}): string | null {
  return workspace.lastPromptAt ?? workspace.statusEnteredAt ?? workspace.createdAt;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "now", "5m", "3h", "2d", "4mo", "1y". Future times (clock skew) read as "now". */
export function formatRelativeTime(iso: string | null, now: number = Date.now()): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (Number.isNaN(at) || !Number.isFinite(now)) return null;
  const diff = Math.max(0, now - at);
  if (diff < MINUTE) return "now";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h`;
  if (diff < 30 * DAY) return `${Math.floor(diff / DAY)}d`;
  if (diff < 365 * DAY) return `${Math.max(1, Math.floor(diff / (30 * DAY)))}mo`;
  return `${Math.floor(diff / (365 * DAY))}y`;
}

export interface DiffStatText {
  readonly additions: string | null;
  readonly deletions: string | null;
}

export function formatDiffStat(
  diffStat: { readonly additions: number; readonly deletions: number } | null | undefined,
): DiffStatText | null {
  if (!diffStat) return null;
  const additions = Number.isFinite(diffStat.additions) ? diffStat.additions : 0;
  const deletions = Number.isFinite(diffStat.deletions) ? diffStat.deletions : 0;
  if (additions <= 0 && deletions <= 0) return null;
  return {
    additions: additions > 0 ? `+${additions}` : null,
    deletions: deletions > 0 ? `-${deletions}` : null,
  };
}

export type WorkspaceKind = "directory" | "local_checkout" | "checkout" | "worktree";

export function workspaceKindIcon(kind: WorkspaceKind): string {
  switch (kind) {
    case "worktree":
      return "GitBranch";
    case "local_checkout":
    case "checkout":
      return "FolderGit2";
    default:
      return "Folder";
  }
}

export function workspaceKindLabel(kind: WorkspaceKind): string {
  switch (kind) {
    case "worktree":
      return "worktree";
    case "local_checkout":
    case "checkout":
      return "local";
    default:
      return "dir";
  }
}

export function formatVisibleLabels(labels: readonly string[], max = 2): { visible: string[]; overflow: number } {
  const cleaned = labels.map((label) => label.trim()).filter(Boolean);
  const limit = Math.max(0, Math.floor(max));
  return { visible: cleaned.slice(0, limit), overflow: Math.max(0, cleaned.length - limit) };
}

/**
 * Two-letter project badge text. Uses the last path segment; two or more words (split on
 * separators and camelCase) give their initials, a single word gives its first two letters.
 */
export function projectMonogram(name: string): string {
  const segment = name.trim().split(/[\\/]/).filter(Boolean).pop() ?? "";
  const words = segment
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (words.length === 0) return "?";
  const letters =
    words.length >= 2
      ? [Array.from(words[0]!)[0]!, Array.from(words[1]!)[0]!]
      : Array.from(words[0]!).slice(0, 2);
  return letters.join("").toUpperCase();
}

/** Stable palette slot for a project key (FNV-1a). */
export function projectAccentIndex(key: string, paletteSize: number): number {
  const size = Math.floor(paletteSize);
  if (!Number.isFinite(size) || size <= 0) return 0;
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % size;
}

/** The failure message an archive call resolved with, or null when it succeeded. */
export function archiveResultError(result: { readonly error?: string | null } | null | undefined): string | null {
  const error = result?.error;
  return typeof error === "string" && error.trim() ? error.trim() : null;
}

// ---------------------------------------------------------------------------
// Agent role pills

export interface RoleSource {
  readonly provider: string;
  readonly model: string | null;
  readonly title: string | null;
  readonly labels?: Readonly<Record<string, string>>;
}

const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
  pi: "Pi",
  gemini: "Gemini",
  antigravity: "Antigravity",
};

function providerName(provider: string): string {
  const key = provider.trim();
  if (!key) return "Agent";
  return PROVIDER_NAMES[key.toLowerCase()] ?? key.charAt(0).toUpperCase() + key.slice(1);
}

/** Role of an agent: an explicit `role` label, the team's model and title conventions, else the provider. */
export function inferAgentRole(agent: RoleSource): string {
  const explicit = agent.labels?.role?.trim();
  if (explicit) return explicit;
  const model = (agent.model ?? "").toLowerCase();
  const modelTokens = model.split(/[^a-z0-9]+/);
  const title = (agent.title ?? "").trim();
  if (model.includes("neon") || agent.provider.toLowerCase() === "antigravity") return "Orchestrator";
  if (model.includes("opus") || /^implement/i.test(title)) return "Implementer";
  if (model.includes("astra") || /^(review|qa)\b/i.test(title)) return "Reviewer";
  // Token match: "sol" is too short to look for inside other words.
  if (modelTokens.includes("sol") || /^git\s*ops\b/i.test(title)) return "Git Ops";
  return providerName(agent.provider);
}

export type AgentBadgeKind = "permission" | "error" | "running" | "idle";

export interface AgentBadge {
  readonly kind: AgentBadgeKind;
  readonly label: string | null;
}

export function agentBadgeState(agent: {
  readonly status: string;
  readonly requiresAttention: boolean;
  readonly attentionReason: string | null;
}): AgentBadge {
  if (agent.attentionReason === "permission") return { kind: "permission", label: "Approval" };
  if (agent.status === "error" || agent.attentionReason === "error") return { kind: "error", label: "Error" };
  if (agent.status === "running" || agent.status === "initializing") return { kind: "running", label: null };
  return { kind: "idle", label: null };
}

export type RoleMode = "active" | "all" | "never";

const BADGE_PRIORITY: Record<AgentBadgeKind, number> = { permission: 3, error: 2, running: 1, idle: 0 };

export interface StripAgent {
  readonly status: string;
  readonly requiresAttention: boolean;
  readonly attentionReason: string | null;
  readonly background: boolean;
  readonly lastActivityAt: string;
  readonly workspace: { readonly key: string };
}

/** Whether an agent belongs in a workspace's role strip for the given mode. */
export function includeInRoleStrip(agent: StripAgent, workspaceKey: string, mode: RoleMode): boolean {
  if (mode === "never" || agent.background || agent.status === "closed") return false;
  if (agent.workspace.key !== workspaceKey) return false;
  return mode === "all" || agentBadgeState(agent).kind !== "idle";
}

/** Approval, then error, then running, then idle; newest activity first within each. */
export function compareStripAgents(a: StripAgent, b: StripAgent): number {
  const priority = BADGE_PRIORITY[agentBadgeState(b).kind] - BADGE_PRIORITY[agentBadgeState(a).kind];
  if (priority !== 0) return priority;
  return byTimeDesc(time(a.lastActivityAt), time(b.lastActivityAt));
}

export const MAX_ROLE_PILLS = 3;

export type HostMode = "multi" | "always" | "never";

export function shouldShowHost(mode: HostMode, hostCount: number): boolean {
  if (mode === "always") return true;
  if (mode === "never") return false;
  return hostCount > 1;
}

// ---------------------------------------------------------------------------
// Indicators and rollups

/** Higher is more urgent. `done` is the resting state and never drives a rollup. */
const INDICATOR_PRIORITY: Record<Indicator, number> = {
  failed: 4,
  needs_input: 3,
  attention: 2,
  running: 1,
  done: 0,
};

export function indicatorPriority(indicator: Indicator): number {
  return INDICATOR_PRIORITY[indicator] ?? 0;
}

export function isIndicator(value: string): value is Indicator {
  return (INDICATORS as readonly string[]).includes(value);
}

export interface Rollup {
  readonly counts: Readonly<Record<Indicator, number>>;
  /** The most urgent non-resting indicator among the rolled-up workspaces, else null. */
  readonly top: Indicator | null;
}

export function emptyCounts(): Record<Indicator, number> {
  return { needs_input: 0, failed: 0, running: 0, attention: 0, done: 0 };
}

export function rollupIndicators(indicators: Iterable<Indicator>): Rollup {
  const counts = emptyCounts();
  let top: Indicator | null = null;
  for (const indicator of indicators) {
    counts[indicator] += 1;
    if (indicator === "done") continue;
    if (top === null || indicatorPriority(indicator) > indicatorPriority(top)) top = indicator;
  }
  return { counts, top };
}

export type Tone = "muted" | "success" | "warning" | "danger" | "info";

export function indicatorTone(indicator: Indicator | null): Tone {
  switch (indicator) {
    case "failed":
      return "danger";
    case "needs_input":
    case "attention":
      return "warning";
    case "running":
      return "info";
    default:
      return "muted";
  }
}

const SHORT_LABEL: Record<Indicator, string> = {
  needs_input: "input",
  failed: "failed",
  running: "running",
  attention: "attention",
  done: "done",
};

/** "2 running", or null when nothing needs attention. */
export function rollupSummary(rollup: Rollup): string | null {
  if (!rollup.top) return null;
  return `${rollup.counts[rollup.top]} ${SHORT_LABEL[rollup.top]}`;
}

// ---------------------------------------------------------------------------
// Sorting and search

export interface SortableWorkspace {
  readonly title: string | null;
  readonly name: string;
  readonly createdAt: string | null;
  readonly lastPromptAt: string | null;
  readonly pinnedAt?: string | null;
  readonly id?: string;
}

function time(value: string | null | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

function byName(a: SortableWorkspace, b: SortableWorkspace): number {
  const titled = resolveTitle(a.title, a.name).localeCompare(resolveTitle(b.title, b.name), undefined, {
    sensitivity: "base",
    numeric: true,
  });
  if (titled !== 0) return titled;
  return (a.id ?? "").localeCompare(b.id ?? "");
}

function byTimeDesc(left: number, right: number): number {
  if (left === right) return 0;
  return right > left ? 1 : -1;
}

/** Comparator for `orderBy`; every order falls back to the title so the list is stable. */
export function compareWorkspaces(order: SortOrder): (a: SortableWorkspace, b: SortableWorkspace) => number {
  if (order === "name") return byName;
  if (order === "created") {
    return (a, b) => byTimeDesc(time(a.createdAt), time(b.createdAt)) || byName(a, b);
  }
  return (a, b) =>
    byTimeDesc(
      Math.max(time(a.lastPromptAt), time(a.createdAt)),
      Math.max(time(b.lastPromptAt), time(b.createdAt)),
    ) || byName(a, b);
}

export interface SearchableWorkspace {
  readonly title: string | null;
  readonly name: string;
  readonly branch: string | null;
  readonly projectDisplayName: string;
}

export function normalizeSearch(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** Every whitespace-separated token must appear in the title, name, branch, or project name. */
export function matchesSearch(workspace: SearchableWorkspace, query: string | readonly string[]): boolean {
  const tokens = typeof query === "string" ? normalizeSearch(query) : query;
  if (tokens.length === 0) return true;
  const haystack = [workspace.title ?? "", workspace.name, workspace.branch ?? "", workspace.projectDisplayName]
    .join("\n")
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

// ---------------------------------------------------------------------------
// Quick filters and activity

export const QUICK_FILTERS = ["all", "active", "attention", "worktrees"] as const;
export type QuickFilter = (typeof QUICK_FILTERS)[number];

export const OLDER_AFTER_DAYS = [0, 1, 3, 7] as const;
export type OlderAfterDays = (typeof OLDER_AFTER_DAYS)[number];

/** Recent-activity window of the Active quick filter. */
export const ACTIVE_WINDOW_MS = DAY;

export interface ActivityEntry {
  readonly key: string;
  readonly indicator: Indicator;
  readonly pinned: boolean;
  readonly kind?: WorkspaceKind | null;
  /** ISO time of the last prompt, else status change, else creation. */
  readonly activityAt?: string | null;
}

/** Running, waiting for input, needing attention, or failed. */
export function isBusyIndicator(indicator: Indicator): boolean {
  return indicator !== "done";
}

/** Waiting for input, needing attention, or failed. */
export function isAttentionIndicator(indicator: Indicator): boolean {
  return indicator === "needs_input" || indicator === "attention" || indicator === "failed";
}

/** Milliseconds since the entry's last activity, or null when unknown. Future times read as 0. */
export function activityAge(entry: ActivityEntry, now: number): number | null {
  const at = time(entry.activityAt);
  if (!Number.isFinite(at) || !Number.isFinite(now)) return null;
  return Math.max(0, now - at);
}

export interface QuickFilterContext {
  readonly activeKey?: string | null;
  readonly now?: number;
}

export function matchesQuickFilter(entry: ActivityEntry, filter: QuickFilter, context: QuickFilterContext = {}): boolean {
  switch (filter) {
    case "all":
      return true;
    case "attention":
      return isAttentionIndicator(entry.indicator);
    case "worktrees":
      return entry.kind === "worktree";
    case "active": {
      if (isBusyIndicator(entry.indicator) || entry.pinned) return true;
      if (context.activeKey != null && entry.key === context.activeKey) return true;
      const age = activityAge(entry, context.now ?? Date.now());
      return age !== null && age < ACTIVE_WINDOW_MS;
    }
    default:
      return true;
  }
}

/** Live count for each quick filter chip over the shown (non-archived) workspaces. */
export function countQuickFilters(
  entries: readonly (ActivityEntry & { readonly background: boolean })[],
  options: QuickFilterContext & { readonly showBackground?: boolean } = {},
): Record<QuickFilter, number> {
  const counts: Record<QuickFilter, number> = { all: 0, active: 0, attention: 0, worktrees: 0 };
  for (const entry of entries) {
    if (!options.showBackground && entry.background) continue;
    for (const filter of QUICK_FILTERS) if (matchesQuickFilter(entry, filter, options)) counts[filter] += 1;
  }
  return counts;
}

/**
 * Idle long enough to fold under Older: known activity older than `days`, not pinned, not open,
 * and resting (`done`). Unknown activity never counts as older, so nothing hides by accident.
 */
export function isOlderIdle(entry: ActivityEntry, days: number, now: number, activeKey: string | null = null): boolean {
  if (!(days > 0)) return false;
  if (entry.pinned || isBusyIndicator(entry.indicator)) return false;
  if (activeKey !== null && entry.key === activeKey) return false;
  const age = activityAge(entry, now);
  return age !== null && age > days * DAY;
}

// ---------------------------------------------------------------------------
// Collapse keys

export function toggleKey(keys: readonly string[], key: string): string[] {
  return keys.includes(key) ? keys.filter((item) => item !== key) : [...keys, key];
}

export function withKeys(keys: readonly string[], add: readonly string[]): string[] {
  const next = new Set(keys);
  for (const key of add) next.add(key);
  return Array.from(next);
}

/**
 * Host of a Paseo entity ref key. Keys are `JSON.stringify([hostId, id])`; anything else is
 * unknown and returns null.
 */
export function hostIdOfKey(key: string): string | null {
  if (!key.startsWith("[")) return null;
  try {
    const parsed: unknown = JSON.parse(key);
    return Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "string" ? parsed[0] : null;
  } catch {
    return null;
  }
}

/**
 * Drop keys for things that no longer exist so the stored lists do not grow forever.
 *
 * Only keys whose host is online and has delivered entities (some live key on that host) can be
 * judged missing. Keys of offline, connecting, or not-yet-loaded hosts, and keys with no
 * recognizable host, are kept untouched.
 */
export function pruneKeys(
  keys: readonly string[],
  live: ReadonlySet<string>,
  onlineHostIds: ReadonlySet<string> | readonly string[],
): string[] {
  const online = onlineHostIds instanceof Set ? onlineHostIds : new Set(onlineHostIds as readonly string[]);
  const loaded = new Set<string>();
  for (const key of live) {
    const host = hostIdOfKey(key);
    if (host !== null && online.has(host)) loaded.add(host);
  }
  return keys.filter((key) => {
    if (live.has(key)) return true;
    const host = hostIdOfKey(key);
    return host === null || !loaded.has(host);
  });
}

// ---------------------------------------------------------------------------
// Structure encoding: one grouped `useWorkspaces` query carries the whole tree shape.

export const GROUP_ALL = "all";
export const GROUP_PINNED = "pinned";
export const GROUP_BACKGROUND = "bg";
const PREFIX_PARENT = "parent:";
const PREFIX_PROJECT = "project:";
const PREFIX_INDICATOR = "ind:";
const PREFIX_KIND = "kind:";
const PREFIX_ACTIVITY = "at:";

export interface StructureSource {
  readonly ref: { readonly key: string };
  readonly project: { readonly key: string };
  readonly projectDisplayName: string;
  readonly parentWorkspace: { readonly key: string } | null;
  readonly indicator: string;
  readonly pinnedAt: string | null;
  readonly background: boolean;
  readonly kind?: WorkspaceKind;
  readonly lastPromptAt?: string | null;
  readonly statusEnteredAt?: string | null;
  readonly createdAt?: string | null;
}

export type StructureGroupKey = string | { readonly key: string; readonly title?: string };

/** Group keys for one workspace; pass this as `groupBy`. */
export function structureGroupKeys(workspace: StructureSource): StructureGroupKey[] {
  const keys: StructureGroupKey[] = [
    GROUP_ALL,
    { key: PREFIX_PROJECT + workspace.project.key, title: workspace.projectDisplayName },
    PREFIX_INDICATOR + workspace.indicator,
  ];
  if (workspace.parentWorkspace) keys.push(PREFIX_PARENT + workspace.parentWorkspace.key);
  if (workspace.pinnedAt !== null) keys.push(GROUP_PINNED);
  if (workspace.background) keys.push(GROUP_BACKGROUND);
  if (workspace.kind) keys.push(PREFIX_KIND + workspace.kind);
  const activityAt = effectiveTimestamp({
    lastPromptAt: workspace.lastPromptAt ?? null,
    statusEnteredAt: workspace.statusEnteredAt ?? null,
    createdAt: workspace.createdAt ?? null,
  });
  if (activityAt) keys.push(PREFIX_ACTIVITY + activityAt);
  return keys;
}

export interface StructureGroup<Ref extends { readonly key: string }> {
  readonly key: string;
  readonly title: string | null;
  readonly items: readonly Ref[];
}

export interface StructureEntry {
  readonly key: string;
  readonly parentKey: string | null;
  readonly projectKey: string;
  readonly indicator: Indicator;
  readonly pinned: boolean;
  readonly background: boolean;
  /** Absent in entries built by hand; quick filters then treat the kind as unknown. */
  readonly kind?: WorkspaceKind | null;
  /** ISO time of the last activity (see `effectiveTimestamp`), or null when unknown. */
  readonly activityAt?: string | null;
}

export interface Structure<Ref extends { readonly key: string }> {
  /** Every workspace in sort order. */
  readonly entries: readonly StructureEntry[];
  readonly refs: ReadonlyMap<string, Ref>;
  readonly projectTitles: ReadonlyMap<string, string>;
}

/** Inverse of `structureGroupKeys` over the grouped query result. */
export function decodeStructure<Ref extends { readonly key: string }>(
  groups: readonly StructureGroup<Ref>[],
): Structure<Ref> {
  const refs = new Map<string, Ref>();
  const parentOf = new Map<string, string>();
  const projectOf = new Map<string, string>();
  const indicatorOf = new Map<string, Indicator>();
  const pinned = new Set<string>();
  const background = new Set<string>();
  const kindOf = new Map<string, WorkspaceKind>();
  const activityOf = new Map<string, string>();
  const projectTitles = new Map<string, string>();
  let order: readonly Ref[] = [];

  for (const group of groups) {
    if (group.key === GROUP_ALL) {
      order = group.items;
    } else if (group.key === GROUP_PINNED) {
      for (const item of group.items) pinned.add(item.key);
    } else if (group.key === GROUP_BACKGROUND) {
      for (const item of group.items) background.add(item.key);
    } else if (group.key.startsWith(PREFIX_PARENT)) {
      const parentKey = group.key.slice(PREFIX_PARENT.length);
      for (const item of group.items) parentOf.set(item.key, parentKey);
    } else if (group.key.startsWith(PREFIX_PROJECT)) {
      const projectKey = group.key.slice(PREFIX_PROJECT.length);
      projectTitles.set(projectKey, group.title ?? projectKey);
      for (const item of group.items) projectOf.set(item.key, projectKey);
    } else if (group.key.startsWith(PREFIX_INDICATOR)) {
      const value = group.key.slice(PREFIX_INDICATOR.length);
      const indicator: Indicator = isIndicator(value) ? value : "done";
      for (const item of group.items) indicatorOf.set(item.key, indicator);
    } else if (group.key.startsWith(PREFIX_KIND)) {
      const kind = group.key.slice(PREFIX_KIND.length) as WorkspaceKind;
      for (const item of group.items) kindOf.set(item.key, kind);
    } else if (group.key.startsWith(PREFIX_ACTIVITY)) {
      const at = group.key.slice(PREFIX_ACTIVITY.length);
      for (const item of group.items) activityOf.set(item.key, at);
    }
  }

  const entries = order.map((ref) => {
    refs.set(ref.key, ref);
    return {
      key: ref.key,
      parentKey: parentOf.get(ref.key) ?? null,
      projectKey: projectOf.get(ref.key) ?? "",
      indicator: indicatorOf.get(ref.key) ?? "done",
      pinned: pinned.has(ref.key),
      background: background.has(ref.key),
      kind: kindOf.get(ref.key) ?? null,
      activityAt: activityOf.get(ref.key) ?? null,
    };
  });
  return { entries, refs, projectTitles };
}

// ---------------------------------------------------------------------------
// Tree building

export type DetachedReason = "archived" | "hidden";

export interface ProjectRow {
  readonly kind: "project";
  readonly id: string;
  readonly projectKey: string;
  readonly title: string;
  readonly rootCount: number;
  readonly totalCount: number;
  readonly collapsed: boolean;
  /** Active workspace is in this project and the project is collapsed. */
  readonly containsActive: boolean;
  readonly rollup: Rollup;
}

export interface WorkspaceRow {
  readonly kind: "workspace";
  readonly id: string;
  readonly workspaceKey: string;
  readonly projectKey: string;
  readonly depth: number;
  /** `depth` capped at MAX_INDENT_DEPTH. */
  readonly indent: number;
  readonly childCount: number;
  readonly descendantCount: number;
  readonly collapsed: boolean;
  /** Indicators of all descendants. */
  readonly rollup: Rollup;
  /** Active workspace is a hidden descendant of this collapsed row. */
  readonly containsActive: boolean;
  /** Child whose project differs from its parent's. */
  readonly crossProject: boolean;
  /** Has a recorded parent that is not shown, so it sits at the root. */
  readonly detached: DetachedReason | null;
  /** Shown only as context (an ancestor, or the open workspace) for a quick filter it does not match. */
  readonly contextOnly: boolean;
}

/** Toggle for the idle root trees of one project, listed after its recent ones. */
export interface OlderRow {
  readonly kind: "older";
  readonly id: string;
  readonly projectKey: string;
  /** Older root trees. */
  readonly count: number;
  /** Workspaces in those trees, roots and descendants. */
  readonly workspaceCount: number;
  readonly expanded: boolean;
  /** The `collapseOlderAfterDays` threshold that produced the bucket. */
  readonly days: number;
}

export type TreeRow = ProjectRow | WorkspaceRow | OlderRow;

export interface TreeOptions {
  readonly collapsedProjectKeys?: readonly string[];
  readonly collapsedWorkspaceKeys?: readonly string[];
  readonly activeKey?: string | null;
  readonly showBackground?: boolean;
  readonly sortOrder?: SortOrder;
  /** Projects to list even without workspaces (empty projects). */
  readonly extraProjects?: readonly { readonly key: string; readonly title: string }[];
  readonly projectTitles?: ReadonlyMap<string, string>;
  /** Show only matching workspaces, with their ancestors and the open workspace as context. */
  readonly quickFilter?: QuickFilter;
  /** A search is active: never fold anything under Older. */
  readonly searching?: boolean;
  /** Clock for activity windows; defaults to `Date.now()`. */
  readonly now?: number;
  /** Fold root trees idle for longer than this many days under Older; 0 or absent disables it. */
  readonly collapseOlderAfterDays?: number;
  /** Projects whose Older bucket is open. Buckets are closed by default. */
  readonly expandedOlderProjectKeys?: readonly string[];
}

export interface Tree {
  readonly rows: readonly TreeRow[];
  /** Pinned workspace keys, in sort order. */
  readonly pinned: readonly string[];
  /** Keys of every shown workspace that has shown children; the target of Collapse all. */
  readonly parentKeys: readonly string[];
  /** Keys of every shown project. */
  readonly projectKeys: readonly string[];
  /** Shown workspace count. */
  readonly total: number;
  /** Recent (non-older) root keys per shown project, in sort order. */
  readonly roots: ReadonlyMap<string, readonly string[]>;
  /** Older root keys per project that has any; their trees fold under the Older row. */
  readonly olderRoots: ReadonlyMap<string, readonly string[]>;
}

interface Node {
  readonly entry: StructureEntry;
  readonly children: Node[];
  detached: DetachedReason | null;
  descendants: StructureEntry[];
}

export function buildTree(entries: readonly StructureEntry[], options: TreeOptions = {}): Tree {
  const collapsedProjects = new Set(options.collapsedProjectKeys ?? []);
  const collapsedWorkspaces = new Set(options.collapsedWorkspaceKeys ?? []);
  const activeKey = options.activeKey ?? null;
  const now = options.now ?? Date.now();
  const filter: QuickFilter = options.quickFilter ?? "all";
  const filtering = filter !== "all";
  const allKeys = new Set(entries.map((entry) => entry.key));
  const unfiltered = entries.filter((entry) => options.showBackground || !entry.background);

  // Quick filter: keep matches, every ancestor of a match, and the open workspace as context.
  const matched = new Set<string>();
  for (const entry of unfiltered) {
    if (matchesQuickFilter(entry, filter, { activeKey, now })) matched.add(entry.key);
  }
  let shown = unfiltered;
  if (filtering) {
    const byKey = new Map(unfiltered.map((entry) => [entry.key, entry]));
    const keep = new Set<string>();
    const seeds = [...matched];
    if (activeKey !== null && byKey.has(activeKey)) seeds.push(activeKey);
    for (const seed of seeds) {
      let current = byKey.get(seed);
      while (current && !keep.has(current.key)) {
        keep.add(current.key);
        current = current.parentKey !== null ? byKey.get(current.parentKey) : undefined;
      }
    }
    shown = unfiltered.filter((entry) => keep.has(entry.key));
  }

  const nodes = new Map<string, Node>();
  for (const entry of shown) nodes.set(entry.key, { entry, children: [], detached: null, descendants: [] });

  const roots: Node[] = [];
  for (const entry of shown) {
    const node = nodes.get(entry.key)!;
    const parent = entry.parentKey !== null && entry.parentKey !== entry.key ? nodes.get(entry.parentKey) : undefined;
    if (parent) {
      parent.children.push(node);
    } else {
      if (entry.parentKey !== null) node.detached = allKeys.has(entry.parentKey) ? "hidden" : "archived";
      roots.push(node);
    }
  }

  // Parent cycles leave nodes unreachable from any root; promote the first of each cycle.
  const reachable = new Set<string>();
  const mark = (node: Node) => {
    const stack = [node];
    while (stack.length) {
      const current = stack.pop()!;
      if (reachable.has(current.entry.key)) continue;
      reachable.add(current.entry.key);
      stack.push(...current.children);
    }
  };
  roots.forEach(mark);
  for (const entry of shown) {
    if (reachable.has(entry.key)) continue;
    const node = nodes.get(entry.key)!;
    const parent = nodes.get(entry.parentKey ?? "");
    if (parent) {
      const index = parent.children.indexOf(node);
      if (index >= 0) parent.children.splice(index, 1);
    }
    roots.push(node);
    mark(node);
  }
  // Keep promoted roots in sort order.
  const position = new Map(shown.map((entry, index) => [entry.key, index]));
  roots.sort((a, b) => position.get(a.entry.key)! - position.get(b.entry.key)!);

  const collectDescendants = (node: Node, ancestors: Set<string>): StructureEntry[] => {
    const result: StructureEntry[] = [];
    for (const child of node.children) {
      if (ancestors.has(child.entry.key)) continue;
      ancestors.add(child.entry.key);
      result.push(child.entry, ...collectDescendants(child, ancestors));
      ancestors.delete(child.entry.key);
    }
    node.descendants = result;
    return result;
  };
  for (const root of roots) collectDescendants(root, new Set([root.entry.key]));

  // Group roots by their own project, ordered by first appearance or by title.
  const titles = options.projectTitles ?? new Map<string, string>();
  const projectRoots = new Map<string, Node[]>();
  for (const root of roots) {
    const list = projectRoots.get(root.entry.projectKey);
    if (list) list.push(root);
    else projectRoots.set(root.entry.projectKey, [root]);
  }
  for (const extra of filtering ? [] : (options.extraProjects ?? [])) {
    if (!projectRoots.has(extra.key)) projectRoots.set(extra.key, []);
  }
  const projectTitle = (key: string) =>
    titles.get(key) ?? options.extraProjects?.find((extra) => extra.key === key)?.title ?? (key || UNTITLED);
  let projectOrder = Array.from(projectRoots.keys());
  const emptyKeys = projectOrder.filter((key) => projectRoots.get(key)!.length === 0);
  const filledKeys = projectOrder.filter((key) => projectRoots.get(key)!.length > 0);
  const byTitle = (a: string, b: string) =>
    projectTitle(a).localeCompare(projectTitle(b), undefined, { sensitivity: "base", numeric: true });
  if (options.sortOrder === "name") filledKeys.sort(byTitle);
  emptyKeys.sort(byTitle);
  projectOrder = [...filledKeys, ...emptyKeys];

  const rows: TreeRow[] = [];
  const parentKeys: string[] = [];
  for (const node of nodes.values()) if (node.children.length > 0) parentKeys.push(node.entry.key);

  // A quick filter opens every kept parent so its matches are visible.
  const emit = (node: Node, depth: number, parentProject: string | null, ancestors: Set<string>) => {
    const collapsed = !filtering && node.children.length > 0 && collapsedWorkspaces.has(node.entry.key);
    rows.push({
      kind: "workspace",
      id: `w:${node.entry.key}`,
      workspaceKey: node.entry.key,
      projectKey: node.entry.projectKey,
      depth,
      indent: Math.min(depth, MAX_INDENT_DEPTH),
      childCount: node.children.length,
      descendantCount: node.descendants.length,
      collapsed,
      rollup: rollupIndicators(node.descendants.map((entry) => entry.indicator)),
      containsActive: collapsed && activeKey !== null && node.descendants.some((entry) => entry.key === activeKey),
      crossProject: parentProject !== null && parentProject !== node.entry.projectKey,
      detached: node.detached,
      contextOnly: filtering && !matched.has(node.entry.key),
    });
    if (collapsed) return;
    for (const child of node.children) {
      if (ancestors.has(child.entry.key)) continue;
      ancestors.add(child.entry.key);
      emit(child, depth + 1, node.entry.projectKey, ancestors);
      ancestors.delete(child.entry.key);
    }
  };

  const olderDays = options.collapseOlderAfterDays ?? 0;
  const folding = olderDays > 0 && !filtering && !options.searching;
  const expandedOlder = new Set(options.expandedOlderProjectKeys ?? []);
  const isOlderTree = (root: Node) =>
    [root.entry, ...root.descendants].every((entry) => isOlderIdle(entry, olderDays, now, activeKey));
  const recentRoots = new Map<string, string[]>();
  const olderRoots = new Map<string, string[]>();

  for (const projectKey of projectOrder) {
    const projectNodes = projectRoots.get(projectKey)!;
    const recent = folding ? projectNodes.filter((root) => !isOlderTree(root)) : projectNodes;
    const recentSet = new Set(recent);
    const older = folding ? projectNodes.filter((root) => !recentSet.has(root)) : [];
    recentRoots.set(projectKey, recent.map((root) => root.entry.key));
    if (older.length > 0) olderRoots.set(projectKey, older.map((root) => root.entry.key));
    const members = projectNodes.flatMap((root) => [root.entry, ...root.descendants]);
    // A quick filter opens collapsed projects too, so every match is visible (state is kept for All).
    const collapsed = !filtering && collapsedProjects.has(projectKey);
    rows.push({
      kind: "project",
      id: `p:${projectKey}`,
      projectKey,
      title: projectTitle(projectKey),
      rootCount: projectNodes.length,
      totalCount: members.length,
      collapsed,
      containsActive: collapsed && activeKey !== null && members.some((entry) => entry.key === activeKey),
      rollup: rollupIndicators(members.map((entry) => entry.indicator)),
    });
    if (collapsed) continue;
    for (const root of recent) emit(root, 0, null, new Set([root.entry.key]));
    if (older.length === 0) continue;
    const expanded = expandedOlder.has(projectKey);
    rows.push({
      kind: "older",
      id: `o:${projectKey}`,
      projectKey,
      count: older.length,
      workspaceCount: older.reduce((sum, root) => sum + 1 + root.descendants.length, 0),
      expanded,
      days: olderDays,
    });
    if (expanded) for (const root of older) emit(root, 0, null, new Set([root.entry.key]));
  }

  return {
    rows,
    pinned: shown.filter((entry) => entry.pinned && matched.has(entry.key)).map((entry) => entry.key),
    parentKeys,
    projectKeys: projectOrder,
    total: shown.length,
    roots: recentRoots,
    olderRoots,
  };
}

// ---------------------------------------------------------------------------
// Cascading row actions: pin, unpin, and archive apply to a workspace and its descendants.

interface CascadeEntry {
  readonly key: string;
  readonly parentKey: string | null;
  readonly background: boolean;
}

function childrenByParent<E extends CascadeEntry>(entries: readonly E[], showBackground: boolean): Map<string, E[]> {
  const children = new Map<string, E[]>();
  for (const entry of entries) {
    // A hidden background workspace is skipped with its subtree: its children show as roots in the tree.
    if (!showBackground && entry.background) continue;
    if (entry.parentKey === null || entry.parentKey === entry.key) continue;
    const list = children.get(entry.parentKey);
    if (list) list.push(entry);
    else children.set(entry.parentKey, [entry]);
  }
  return children;
}

function postOrderFrom<E extends CascadeEntry>(children: ReadonlyMap<string, readonly E[]>, key: string): E[] {
  const result: E[] = [];
  const seen = new Set<string>([key]);
  // Iterative post-order: each frame walks one parent's children; a child is emitted after its subtree.
  const stack: { readonly entry: E | null; readonly kids: readonly E[]; index: number }[] = [
    { entry: null, kids: children.get(key) ?? [], index: 0 },
  ];
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    if (frame.index < frame.kids.length) {
      const child = frame.kids[frame.index]!;
      frame.index += 1;
      if (seen.has(child.key)) continue;
      seen.add(child.key);
      stack.push({ entry: child, kids: children.get(child.key) ?? [], index: 0 });
      continue;
    }
    stack.pop();
    if (frame.entry) result.push(frame.entry);
  }
  return result;
}

/**
 * Every descendant of `key` (children, grandchildren, …) in post-order: each workspace comes after
 * all of its own descendants. Ignores quick filters and collapse state. Without `showBackground`,
 * background descendants and their subtrees are skipped. Parent cycles and duplicates are ignored.
 */
export function collectDescendants<E extends CascadeEntry>(
  entries: readonly E[],
  key: string,
  showBackground = false,
): E[] {
  return postOrderFrom(childrenByParent(entries, showBackground), key);
}

/** `collectDescendants` for every workspace that has any, keyed by workspace key. */
export function buildDescendantIndex<E extends CascadeEntry>(
  entries: readonly E[],
  showBackground = false,
): Map<string, E[]> {
  const children = childrenByParent(entries, showBackground);
  const index = new Map<string, E[]>();
  for (const parentKey of children.keys()) {
    const descendants = postOrderFrom(children, parentKey);
    if (descendants.length > 0) index.set(parentKey, descendants);
  }
  return index;
}

/** Archive order: descendants deepest first (post-order), the workspace itself last. */
export function archiveCascadeTargets<T>(root: T, descendantsPostOrder: readonly T[]): T[] {
  return [...descendantsPostOrder, root];
}

/** Pin or unpin order: the workspace itself, then descendants that are not already in that state. */
export function pinCascadeTargets<T extends { readonly pinned: boolean }>(
  root: T,
  descendants: readonly T[],
  pinned: boolean,
): T[] {
  return [root, ...descendants.filter((entry) => entry.pinned !== pinned)];
}

/** "Archive workspace and 2 child workspaces". */
export function cascadeActionLabel(action: string, descendantCount: number): string {
  if (descendantCount <= 0) return `${action} workspace`;
  return `${action} workspace and ${descendantCount} child workspace${descendantCount === 1 ? "" : "s"}`;
}

export type CascadeAction = "archive" | "pin" | "unpin";

/** The message of an Error, else null. */
export function errorDetail(error: unknown): string | null {
  return error instanceof Error && error.message.trim() ? error.message.trim() : null;
}

/**
 * One toast for a batch: null when nothing failed. One target keeps the single-workspace wording;
 * several name how many failed and the first failure's detail.
 */
export function formatBatchError(
  action: CascadeAction,
  total: number,
  failures: readonly (string | null)[],
): string | null {
  if (failures.length === 0) return null;
  const first = failures.find((detail): detail is string => !!detail) ?? null;
  const detail = first ? `: ${first}` : "";
  if (total <= 1) return `Could not ${action} workspace${detail}`;
  return `Could not ${action} ${failures.length} of ${total} workspaces${detail}`;
}

/**
 * Runs `task` for every target and collects failure details; one failure never stops the rest.
 * A task fails by throwing (sync or async) or by resolving with a non-empty error string.
 * Sequential by default, so order (such as children before parent) is kept.
 */
export async function runBatch<T>(
  targets: readonly T[],
  task: (target: T) => Promise<string | null | void> | string | null | void,
  options: { readonly concurrent?: boolean } = {},
): Promise<(string | null)[]> {
  const runOne = async (target: T): Promise<{ failed: boolean; detail: string | null }> => {
    try {
      const failure = await task(target);
      return typeof failure === "string" && failure.trim()
        ? { failed: true, detail: failure.trim() }
        : { failed: false, detail: null };
    } catch (error) {
      return { failed: true, detail: errorDetail(error) };
    }
  };
  const outcomes: { failed: boolean; detail: string | null }[] = [];
  if (options.concurrent) {
    outcomes.push(...(await Promise.all(targets.map(runOne))));
  } else {
    for (const target of targets) outcomes.push(await runOne(target));
  }
  return outcomes.filter((outcome) => outcome.failed).map((outcome) => outcome.detail);
}

// ---------------------------------------------------------------------------
// Default sidebar badge

export interface ChildSummary {
  readonly childCount: number;
  readonly rollup: Rollup;
}

/** Direct child count and a rollup over every descendant of `key`. */
export function summarizeChildren(entries: readonly StructureEntry[], key: string, showBackground = false): ChildSummary {
  const children = new Map<string, StructureEntry[]>();
  for (const entry of entries) {
    if (!showBackground && entry.background) continue;
    if (entry.parentKey === null || entry.parentKey === entry.key) continue;
    const list = children.get(entry.parentKey);
    if (list) list.push(entry);
    else children.set(entry.parentKey, [entry]);
  }
  const direct = children.get(key) ?? [];
  const seen = new Set<string>([key]);
  const indicators: Indicator[] = [];
  const stack = [...direct];
  while (stack.length) {
    const entry = stack.pop()!;
    if (seen.has(entry.key)) continue;
    seen.add(entry.key);
    indicators.push(entry.indicator);
    stack.push(...(children.get(entry.key) ?? []));
  }
  return { childCount: direct.length, rollup: rollupIndicators(indicators) };
}

export const BADGE_PARENT_CHARS = 18;

export interface BadgeInput {
  /** Undefined: not a child. Null: the recorded parent is archived or missing. */
  readonly parentTitle?: string | null;
  readonly childCount: number;
  readonly rollup?: Rollup;
}

export interface BadgeContent {
  readonly label: string;
  readonly tone: Tone;
  readonly icon: "CornerDownRight" | "GitFork";
  readonly accessibilityLabel: string;
}

export function formatHierarchyBadge(input: BadgeInput): BadgeContent | null {
  const isChild = input.parentTitle !== undefined;
  const isParent = input.childCount > 0;
  if (!isChild && !isParent) return null;

  const parts: string[] = [];
  const spoken: string[] = [];
  if (isChild) {
    if (input.parentTitle === null) {
      parts.push("↳ Archived parent");
      spoken.push("Parent workspace is archived");
    } else {
      parts.push(`↳ ${truncate(input.parentTitle ?? UNTITLED, BADGE_PARENT_CHARS)}`);
      spoken.push(`Child of ${input.parentTitle}`);
    }
  }
  let tone: Tone = "muted";
  if (isParent) {
    parts.push(`${input.childCount} sub`);
    spoken.push(`${input.childCount} child workspace${input.childCount === 1 ? "" : "s"}`);
    const summary = input.rollup ? rollupSummary(input.rollup) : null;
    if (summary && input.rollup) {
      parts.push(summary);
      spoken.push(summary);
      tone = indicatorTone(input.rollup.top);
    }
  }
  return {
    label: parts.join(" · "),
    tone,
    icon: isChild ? "CornerDownRight" : "GitFork",
    accessibilityLabel: spoken.join(", "),
  };
}

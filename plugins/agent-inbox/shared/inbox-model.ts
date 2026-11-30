/**
 * Pure inbox logic: priority ordering, filters, counts, sidebar selection, and permission
 * responses. Type-only imports so `node --test` can load it directly.
 */
import type { InboxItem, InboxKind, InboxPermission } from "./contracts";
import type { AgentInboxSettingsValues } from "./settings";

/** Serialized budget for the permission input kept on an approval item. Larger inputs are dropped. */
export const MAX_PERMISSION_INPUT_BYTES = 8 * 1024;
/** Upper bound on stored items. The oldest read items go first, then the oldest unread ones. */
export const MAX_INBOX_ITEMS = 300;

/** Lower sorts first: what blocks an agent comes before what only reports back. */
export const KIND_PRIORITY: Readonly<Record<InboxKind, number>> = {
  approval: 0,
  question: 1,
  error: 2,
  completed: 3,
};

export const KIND_LABELS: Readonly<Record<InboxKind, string>> = {
  approval: "Approval",
  question: "Question",
  error: "Error",
  completed: "Completed",
};

/** Short trailing pill for sidebar rows. */
export const KIND_PILL_LABELS: Readonly<Record<InboxKind, string>> = {
  approval: "Approve",
  question: "Question",
  error: "Error",
  completed: "Done",
};

/** Lucide icon names. */
export const KIND_ICONS: Readonly<Record<InboxKind, string>> = {
  approval: "ShieldAlert",
  question: "CircleHelp",
  error: "AlertCircle",
  completed: "CheckCircle2",
};

export type BadgeTone = "warning" | "danger" | "success" | "info" | "muted";

export const KIND_TONES: Readonly<Record<InboxKind, BadgeTone>> = {
  approval: "warning",
  question: "warning",
  error: "danger",
  completed: "success",
};

// ---------------------------------------------------------------------------
// Ordering and filtering

function timeOf(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function compareInboxItems(a: InboxItem, b: InboxItem): number {
  if (a.read !== b.read) return a.read ? 1 : -1;
  const priority = KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind];
  if (priority !== 0) return priority;
  const time = timeOf(b.updatedAt) - timeOf(a.updatedAt);
  if (time !== 0) return time;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Unread first, then approval > question > error > completed, then newest first. */
export function sortInboxItems(items: readonly InboxItem[]): InboxItem[] {
  return [...items].sort(compareInboxItems);
}

export type InboxVisibilitySettings = Pick<
  AgentInboxSettingsValues,
  | "includeApprovals"
  | "includeQuestions"
  | "includeCompleted"
  | "includeErrors"
  | "includeBackgroundAgents"
  | "includeSubagents"
>;

export function isKindIncluded(kind: InboxKind, settings: InboxVisibilitySettings): boolean {
  switch (kind) {
    case "approval":
      return settings.includeApprovals;
    case "question":
      return settings.includeQuestions;
    case "error":
      return settings.includeErrors;
    case "completed":
      return settings.includeCompleted;
  }
}

export function isItemVisible(item: InboxItem, settings: InboxVisibilitySettings): boolean {
  if (item.background && !settings.includeBackgroundAgents) return false;
  // A parent agent answers its subagents, so they stay out of the user's inbox by default.
  if (item.isSubagent && !settings.includeSubagents) return false;
  return isKindIncluded(item.kind, settings);
}

/** Items the settings allow, in inbox order. */
export function visibleInboxItems(items: readonly InboxItem[], settings: InboxVisibilitySettings): InboxItem[] {
  return sortInboxItems(items.filter((item) => isItemVisible(item, settings)));
}

export const INBOX_FILTERS = ["unread", "approval", "question", "completed", "error", "read"] as const;
export type InboxFilter = (typeof INBOX_FILTERS)[number];

export const FILTER_LABELS: Readonly<Record<InboxFilter, string>> = {
  unread: "Unread",
  approval: "Approvals",
  question: "Questions",
  completed: "Completed",
  error: "Errors",
  read: "Read",
};

export function matchesFilter(item: InboxItem, filter: InboxFilter): boolean {
  if (filter === "unread") return !item.read;
  if (filter === "read") return item.read;
  return item.kind === filter;
}

export function filterInboxItems(items: readonly InboxItem[], filter: InboxFilter): InboxItem[] {
  return items.filter((item) => matchesFilter(item, filter));
}

export interface InboxCounts {
  readonly total: number;
  readonly unread: number;
  readonly read: number;
  /** Unread items per kind. */
  readonly approval: number;
  readonly question: number;
  readonly error: number;
  readonly completed: number;
}

export function countInboxItems(items: readonly InboxItem[]): InboxCounts {
  const counts = { total: 0, unread: 0, read: 0, approval: 0, question: 0, error: 0, completed: 0 };
  for (const item of items) {
    counts.total += 1;
    if (item.read) {
      counts.read += 1;
      continue;
    }
    counts.unread += 1;
    counts[item.kind] += 1;
  }
  return counts;
}

/** Count shown for a filter chip: unread per kind, or the read/unread totals. */
export function filterCount(counts: InboxCounts, filter: InboxFilter): number {
  return counts[filter];
}

/** The most urgent unread kind, or null when nothing is unread. */
export function topUnreadKind(items: readonly InboxItem[]): InboxKind | null {
  let top: InboxKind | null = null;
  for (const item of items) {
    if (item.read) continue;
    if (top === null || KIND_PRIORITY[item.kind] < KIND_PRIORITY[top]) top = item.kind;
  }
  return top;
}

/**
 * Tone for the unread badge on the Inbox row, from the most urgent unread kind: warning for
 * approvals and questions, danger for errors, success for finished turns.
 */
export function badgeToneFor(items: readonly InboxItem[]): BadgeTone {
  const top = topUnreadKind(items);
  return top ? KIND_TONES[top] : "muted";
}

/** Unread items for the rows under the Inbox sidebar row, most urgent first. */
export function selectSidebarItems(
  items: readonly InboxItem[],
  options: { readonly max: number; readonly show: boolean },
): InboxItem[] {
  const max = Math.max(0, Math.floor(options.max));
  if (!options.show || max === 0) return [];
  return sortInboxItems(items.filter((item) => !item.read)).slice(0, max);
}

/** Keeps at most `max` items: drops the oldest read items first, then the oldest unread ones. */
export function pruneInboxItems(items: readonly InboxItem[], max: number = MAX_INBOX_ITEMS): InboxItem[] {
  if (items.length <= max) return [...items];
  const byAge = [...items].sort((a, b) => {
    if (a.read !== b.read) return a.read ? -1 : 1;
    return timeOf(a.updatedAt) - timeOf(b.updatedAt);
  });
  const drop = new Set(byAge.slice(0, items.length - max).map((item) => item.id));
  return items.filter((item) => !drop.has(item.id));
}

// ---------------------------------------------------------------------------
// Presentation helpers

export function describeLocation(item: Pick<InboxItem, "projectName" | "workspaceName" | "branch">): string | null {
  const parts: string[] = [];
  if (item.projectName) parts.push(item.projectName);
  if (item.workspaceName && item.workspaceName !== item.projectName) parts.push(item.workspaceName);
  const place = parts.join(" / ");
  if (item.branch) return place ? `${place} @ ${item.branch}` : item.branch;
  return place || null;
}

/** Compact sidebar label: agent title, then workspace or project when there is room. */
export function sidebarLabel(item: Pick<InboxItem, "agentTitle" | "workspaceName" | "projectName">, max = 40): string {
  const where = item.workspaceName ?? item.projectName;
  const label = where && where !== item.agentTitle ? `${item.agentTitle} · ${where}` : item.agentTitle;
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

export function formatRelativeTime(iso: string, now: number = Date.now()): string {
  const time = timeOf(iso);
  if (!time) return "";
  const seconds = Math.max(0, Math.round((now - time) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "Unknown error";
}

// ---------------------------------------------------------------------------
// Permissions

export interface PermissionRequestLike {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly title?: string;
  readonly description?: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly actions?: readonly {
    readonly id: string;
    readonly label: string;
    readonly behavior: "allow" | "deny";
    readonly variant?: "primary" | "secondary" | "danger";
  }[];
}

/** The stored copy of a request: drops an input larger than the byte budget and unknown fields. */
export function sanitizePermission(request: PermissionRequestLike): InboxPermission {
  let input: Record<string, unknown> | undefined;
  if (request.input && typeof request.input === "object") {
    try {
      const serialized = JSON.stringify(request.input);
      if (serialized.length <= MAX_PERMISSION_INPUT_BYTES) input = JSON.parse(serialized) as Record<string, unknown>;
    } catch {
      input = undefined;
    }
  }
  return {
    id: request.id,
    name: request.name,
    kind: request.kind,
    ...(request.title ? { title: request.title } : {}),
    ...(request.description ? { description: request.description } : {}),
    ...(input ? { input } : {}),
    ...(request.actions?.length
      ? {
          actions: request.actions.map((action) => ({
            id: action.id,
            label: action.label,
            behavior: action.behavior,
            ...(action.variant ? { variant: action.variant } : {}),
          })),
        }
      : {}),
  };
}

/** A short, human description of what a request wants to do. */
export function describePermission(request: PermissionRequestLike): { title: string; detail: string } {
  const input = request.input ?? {};
  const pick = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : null);
  const target = pick("command") ?? pick("file_path") ?? pick("path") ?? pick("url") ?? pick("pattern");
  const title = request.title?.trim() || request.name || "Permission request";
  const detail = request.description?.trim() || target || "";
  return { title, detail };
}

export type PermissionDecision = "allow" | "deny";

/** Structural copy of the SDK's `AgentPermissionResponse`; client code asserts compatibility. */
export type PermissionResponse =
  | { behavior: "allow"; selectedActionId?: string }
  | { behavior: "deny"; selectedActionId?: string; message?: string };

export const DENY_MESSAGE = "The user denied this request from Agent Inbox.";

function pickAction(request: Pick<PermissionRequestLike, "actions">, decision: PermissionDecision) {
  const actions = (request.actions ?? []).filter((action) => action.behavior === decision);
  if (actions.length === 0) return null;
  const preferred = decision === "allow" ? "primary" : "danger";
  return actions.find((action) => action.variant === preferred) ?? actions[0] ?? null;
}

/** The response for an explicit Approve or Deny press, selecting the matching offered action. */
export function buildPermissionResponse(
  request: Pick<PermissionRequestLike, "actions">,
  decision: PermissionDecision,
): PermissionResponse {
  const action = pickAction(request, decision);
  if (decision === "allow") {
    return action ? { behavior: "allow", selectedActionId: action.id } : { behavior: "allow" };
  }
  return action
    ? { behavior: "deny", selectedActionId: action.id, message: DENY_MESSAGE }
    : { behavior: "deny", message: DENY_MESSAGE };
}

/** Questions need typed answers, so they are answered in the agent view instead of inline. */
export function canRespondInline(request: Pick<PermissionRequestLike, "kind">): boolean {
  return request.kind !== "question";
}

export function permissionActionLabel(request: Pick<PermissionRequestLike, "actions">, decision: PermissionDecision): string {
  const action = pickAction(request, decision);
  if (action?.label) return action.label;
  return decision === "allow" ? "Approve" : "Deny";
}

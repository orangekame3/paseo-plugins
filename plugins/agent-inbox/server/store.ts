// Daemon-side inbox state: in-memory items, debounced atomic JSON persistence, and the Paseo
// lifecycle transitions. Shared logic is injected through `deps` so `node --test` can load this
// module directly without resolving extensionless imports.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { TimelineEntryLike, TurnClassification } from "../shared/classifier";
import type { InboxItem, InboxKind, InboxPermission, InboxSnapshot, InboxSource } from "../shared/contracts";
import type { PermissionRequestLike } from "../shared/inbox-model";

// ---------------------------------------------------------------------------
// Structural Paseo shapes (subsets of the SDK payloads, so real values pass without conversion)

export interface HookAgentLike {
  readonly id: string;
  readonly workspaceId: string | null;
  /** Set on agents started by another agent (`PluginHookAgent.parentAgentId`). */
  readonly parentAgentId?: string | null;
  readonly provider: string;
  readonly title: string | null;
  readonly background: boolean;
}

export interface PlacementLike {
  readonly projectName?: string;
  readonly workspaceName?: string | null;
  readonly checkout?: { readonly currentBranch?: string | null } | null;
}

export interface AgentSnapshotLike {
  readonly id: string;
  readonly provider: string;
  readonly status: string;
  readonly title?: string | null;
  readonly workspaceId?: string;
  readonly updatedAt?: string;
  readonly lastUserMessageAt?: string | null;
  readonly pendingPermissions?: readonly PermissionRequestLike[];
  readonly requiresAttention?: boolean;
  readonly attentionReason?: "finished" | "error" | "permission" | null;
  readonly attentionTimestamp?: string | null;
  readonly lastError?: string;
  readonly background?: boolean;
  readonly archivedAt?: string | null;
  /** Snapshots carry the parent in the `paseo.parent-agent-id` label instead of a field. */
  readonly labels?: Readonly<Record<string, string>>;
}

export interface AgentListEntryLike {
  readonly agent: AgentSnapshotLike;
  readonly project?: PlacementLike | null;
}

export interface PaseoLike {
  readonly agents: {
    list(options?: {
      includeBackground?: boolean;
      page?: { limit: number; cursor?: string };
    }): Promise<{
      readonly entries: readonly AgentListEntryLike[];
      readonly pageInfo?: { readonly nextCursor: string | null; readonly hasMore: boolean };
    }>;
    ref(agentId: string): {
      refresh(): Promise<{ readonly agent: AgentSnapshotLike; readonly project: PlacementLike | null } | null>;
      readonly timeline: {
        refetch(options: { direction: "tail"; limit: number; wholeTurns: boolean }): Promise<{
          readonly entries: readonly TimelineEntryLike[];
        }>;
      };
    };
  };
}

export type TurnOutcomeLike =
  | { readonly kind: "completed" }
  | { readonly kind: "failed"; readonly error: { readonly message: string; readonly code?: string } }
  | { readonly kind: "canceled"; readonly reason: string };

// ---------------------------------------------------------------------------

export interface InboxStoreDeps {
  classifyTurnMessage(text: string): TurnClassification;
  extractFinalAssistantText(entries: readonly TimelineEntryLike[], turnId: string | null): string;
  buildPreview(text: string, max?: number): string;
  truncate(text: string, max: number): string;
  sanitizePermission(request: PermissionRequestLike): InboxPermission;
  describePermission(request: PermissionRequestLike): { title: string; detail: string };
  pruneInboxItems(items: readonly InboxItem[], max?: number): InboxItem[];
  /** Validates one stored item; null drops it. */
  parseItem(value: unknown): InboxItem | null;
}

export interface InboxStoreOptions {
  readonly deps: InboxStoreDeps;
  /** State file. `null` keeps state in memory only. Defaults to `defaultStatePath()`. */
  readonly filePath?: string | null;
  readonly persistDebounceMs?: number;
  readonly now?: () => Date;
  readonly log?: (message: string, error?: unknown) => void;
  /** Most agents synced per pass that need a timeline read to classify. */
  readonly maxSyncTimelineReads?: number;
}

export type MarkReadInput = { itemId: string } | { agentId: string } | { all: true };

export interface InboxStore {
  load(): Promise<void>;
  getSnapshot(): InboxSnapshot;
  subscribe(listener: (snapshot: InboxSnapshot) => void): () => void;
  /** Runs the first sync with the live agent list once; later calls reuse it. */
  ensureSynced(paseo: PaseoLike): Promise<void>;
  sync(paseo: PaseoLike): Promise<{ ok: boolean; error: string | null }>;
  onTurnBefore(agent: HookAgentLike): void;
  onTurnAfter(paseo: PaseoLike, event: { agent: HookAgentLike; turnId: string | null; outcome: TurnOutcomeLike }): Promise<void>;
  onPermissionBefore(paseo: PaseoLike | null, agent: HookAgentLike, request: PermissionRequestLike): Promise<void>;
  onPermissionAfter(agent: HookAgentLike, requestId: string): void;
  removeAgent(agentId: string): void;
  markRead(input: MarkReadInput): number;
  dismiss(itemId: string): boolean;
  clearRead(): number;
  flush(): Promise<void>;
  dispose(): Promise<void>;
}

interface PersistedState {
  version: 1;
  items: InboxItem[];
  /** Dismissed item ids and when, so a resync never brings them back. */
  dismissed: Record<string, string>;
  /** When each agent last produced a turn item, so a resync does not seed a duplicate. */
  lastTurnItemAt: Record<string, string>;
}

interface AgentContext {
  agentTitle: string;
  provider: string | null;
  workspaceId: string | null;
  workspaceName: string | null;
  projectName: string | null;
  branch: string | null;
  background: boolean;
  isSubagent: boolean;
}

const MAX_DISMISSED = 1000;
const MAX_RESOLVED_REQUESTS = 500;
const AGENT_LIST_PAGE_LIMIT = 200;
const AGENT_LIST_MAX_PAGES = 20;

/** Label Paseo sets on a delegated agent's snapshot (`PARENT_AGENT_ID_LABEL` in the protocol). */
export const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";

/** Whether an agent was started by a parent agent, from a hook payload or a list snapshot. */
export function isSubagentAgent(agent: {
  readonly parentAgentId?: string | null;
  readonly labels?: Readonly<Record<string, string>>;
}): boolean {
  if (typeof agent.parentAgentId === "string" && agent.parentAgentId.trim()) return true;
  const label = agent.labels?.[PARENT_AGENT_ID_LABEL];
  return typeof label === "string" && label.trim().length > 0;
}

export function defaultStatePath(): string {
  const home = process.env.PASEO_HOME?.trim() || join(homedir(), ".paseo");
  return join(home, "plugin-data", "agent-inbox", "state.json");
}

export function permissionItemId(agentId: string, requestId: string): string {
  return `perm:${agentId}:${requestId}`;
}

export function turnItemId(agentId: string, turnId: string | null, at: string): string {
  return `turn:${agentId}:${turnId ?? at}`;
}

export function syncItemId(agentId: string, at: string): string {
  return `sync:${agentId}:${at}`;
}

function timeOf(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function capRecord(record: Record<string, string>, max: number): Record<string, string> {
  const keys = Object.keys(record);
  if (keys.length <= max) return record;
  const sorted = keys.sort((a, b) => timeOf(record[a]) - timeOf(record[b]));
  const next: Record<string, string> = {};
  for (const key of sorted.slice(keys.length - max)) next[key] = record[key]!;
  return next;
}

function placementFields(placement: PlacementLike | null | undefined) {
  return {
    projectName: placement?.projectName?.trim() || null,
    workspaceName: placement?.workspaceName?.trim() || null,
    branch: placement?.checkout?.currentBranch?.trim() || null,
  };
}

export function createInboxStore(options: InboxStoreOptions): InboxStore {
  const deps = options.deps;
  const filePath = options.filePath === undefined ? defaultStatePath() : options.filePath;
  const debounceMs = options.persistDebounceMs ?? 250;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message: string, error?: unknown) => console.error(`[agent-inbox] ${message}`, error ?? ""));
  const maxSyncReads = options.maxSyncTimelineReads ?? 20;

  let items = new Map<string, InboxItem>();
  let dismissed: Record<string, string> = {};
  let lastTurnItemAt: Record<string, string> = {};
  let revision = 0;
  let snapshotCache: InboxSnapshot | null = null;
  let syncError: string | null = null;
  let disposed = false;

  const listeners = new Set<(snapshot: InboxSnapshot) => void>();
  const placements = new Map<string, PlacementLike | null>();
  /** Bumped on every turn start; a turn end that resolves after a newer start is stale. */
  const turnEpochs = new Map<string, number>();
  /** Permission requests already answered, so a late `permission.before` cannot resurrect them. */
  const resolvedRequests = new Set<string>();
  /**
   * Bumped each time an agent is archived or closed. Work that awaited across a removal (a turn
   * read, a permission lookup, a sync) compares generations and drops its result.
   */
  const agentGenerations = new Map<string, number>();
  const generationOf = (agentId: string) => agentGenerations.get(agentId) ?? 0;
  const epochOf = (agentId: string) => turnEpochs.get(agentId) ?? 0;

  /** True once the stored state is merged. A store without a file has nothing to load. */
  let loadSettled = filePath === null;
  /** Mutations made while loading, replayed on the merged state so stored copies cannot undo them. */
  const loadReplays: (() => void)[] = [];
  function replayAfterLoad(operation: () => void): void {
    if (!loadSettled) loadReplays.push(operation);
  }

  let loadPromise: Promise<void> | null = null;
  let firstSync: Promise<void> | null = null;
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let writeChain: Promise<void> = Promise.resolve();

  const iso = () => now().toISOString();

  // -------------------------------------------------------------------------
  // Snapshot and change notification

  function getSnapshot(): InboxSnapshot {
    if (!snapshotCache) {
      const list = [...items.values()].sort((a, b) => timeOf(b.updatedAt) - timeOf(a.updatedAt));
      snapshotCache = { items: list, revision, updatedAt: iso(), syncError };
    }
    return snapshotCache;
  }

  function changed(): void {
    revision += 1;
    snapshotCache = null;
    schedulePersist();
    const snapshot = getSnapshot();
    for (const listener of [...listeners]) {
      try {
        listener(snapshot);
      } catch (error) {
        log("Inbox listener failed", error);
      }
    }
  }

  function setItems(next: Map<string, InboxItem>): void {
    const pruned = deps.pruneInboxItems([...next.values()]);
    items = new Map(pruned.map((item) => [item.id, item]));
  }

  // -------------------------------------------------------------------------
  // Persistence

  function serialize(): string {
    const state: PersistedState = {
      version: 1,
      items: [...items.values()],
      dismissed: capRecord(dismissed, MAX_DISMISSED),
      lastTurnItemAt,
    };
    return JSON.stringify(state);
  }

  function writeNow(): Promise<void> {
    if (!filePath) return Promise.resolve();
    const body = serialize();
    const target = filePath;
    writeChain = writeChain
      .then(async () => {
        await mkdir(dirname(target), { recursive: true });
        const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
        await writeFile(temp, body, "utf8");
        await rename(temp, target);
      })
      .catch((error) => log("Saving inbox state failed", error));
    return writeChain;
  }

  function schedulePersist(): void {
    if (!filePath || disposed) return;
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      void writeNow();
    }, debounceMs);
  }

  async function flush(): Promise<void> {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
      await writeNow();
      return;
    }
    await writeChain;
  }

  async function readStoredState(): Promise<Partial<PersistedState> | null> {
    if (!filePath) return null;
    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (error) {
      if ((error as { code?: string }).code !== "ENOENT") log("Reading inbox state failed", error);
      return null;
    }
    try {
      return JSON.parse(raw) as Partial<PersistedState>;
    } catch (error) {
      log("Inbox state is unreadable; starting empty", error);
      return null;
    }
  }

  function mergeStoredState(parsed: Partial<PersistedState>): void {
    const storedDismissed = stringRecord(parsed.dismissed);
    const merged = new Map<string, InboxItem>();
    for (const value of Array.isArray(parsed.items) ? parsed.items : []) {
      const item = deps.parseItem(value);
      if (item && !dismissed[item.id] && !storedDismissed[item.id]) merged.set(item.id, item);
    }
    // Hook events that arrived while loading win over the stored copy.
    for (const [id, item] of items) merged.set(id, item);
    setItems(merged);
    dismissed = { ...storedDismissed, ...dismissed };
    lastTurnItemAt = { ...stringRecord(parsed.lastTurnItemAt), ...lastTurnItemAt };
  }

  function load(): Promise<void> {
    if (!loadPromise) {
      loadPromise = (async () => {
        let merged = false;
        try {
          const parsed = await readStoredState();
          if (parsed) {
            mergeStoredState(parsed);
            merged = true;
          }
        } catch (error) {
          log("Merging inbox state failed", error);
        } finally {
          // Resolutions, removals, dismissals, and reads made while loading apply to stored items too.
          loadSettled = true;
          const replays = loadReplays.splice(0);
          for (const operation of replays) {
            try {
              operation();
            } catch (error) {
              log("Replaying an inbox change after load failed", error);
            }
          }
          if (merged || replays.length > 0) changed();
        }
      })();
    }
    return loadPromise;
  }

  // -------------------------------------------------------------------------
  // Item construction

  function contextFor(agent: HookAgentLike | AgentSnapshotLike, placement?: PlacementLike | null): AgentContext {
    const cached = placement === undefined ? placements.get(agent.id) : placement;
    const fields = placementFields(cached);
    const title = agent.title?.trim();
    return {
      agentTitle: title || `Agent ${agent.id.slice(0, 8)}`,
      provider: agent.provider || null,
      workspaceId: agent.workspaceId ?? null,
      ...fields,
      background: agent.background === true,
      isSubagent: isSubagentAgent(agent),
    };
  }

  function upsert(
    id: string,
    fields: {
      kind: InboxKind;
      source: InboxSource;
      agentId: string;
      context: AgentContext;
      title: string;
      preview: string;
      body: string;
      turnId?: string | null;
      requestId?: string | null;
      permission?: InboxPermission | null;
      read?: boolean;
    },
  ): InboxItem | null {
    if (dismissed[id]) return null;
    const at = iso();
    const existing = items.get(id);
    const read = existing ? existing.read : fields.read === true;
    const item: InboxItem = {
      id,
      kind: fields.kind,
      source: fields.source,
      agentId: fields.agentId,
      ...fields.context,
      title: fields.title,
      preview: fields.preview,
      body: fields.body,
      turnId: fields.turnId ?? null,
      requestId: fields.requestId ?? null,
      permission: fields.permission ?? null,
      createdAt: existing?.createdAt ?? at,
      updatedAt: existing ? existing.updatedAt : at,
      read,
      readAt: existing ? existing.readAt : read ? at : null,
    };
    const next = new Map(items);
    next.set(id, item);
    setItems(next);
    return item;
  }

  function permissionFields(agentId: string, request: PermissionRequestLike, context: AgentContext) {
    const description = deps.describePermission(request);
    const isQuestion = request.kind === "question";
    const body = deps.truncate(description.detail || description.title, 4000);
    return {
      kind: (isQuestion ? "question" : "approval") as InboxKind,
      source: "permission" as InboxSource,
      agentId,
      context,
      title: isQuestion ? description.title || "Question" : description.title,
      preview: deps.buildPreview(description.detail || description.title),
      body,
      requestId: request.id,
      permission: deps.sanitizePermission(request),
    };
  }

  // -------------------------------------------------------------------------
  // Placement lookup (project, workspace, branch), cached per agent

  async function resolvePlacement(paseo: PaseoLike, agentId: string): Promise<PlacementLike | null> {
    if (placements.has(agentId)) return placements.get(agentId) ?? null;
    try {
      const result = await paseo.agents.ref(agentId).refresh();
      const placement = result?.project ?? null;
      placements.set(agentId, placement);
      return placement;
    } catch (error) {
      log(`Reading placement for agent ${agentId} failed`, error);
      return null;
    }
  }

  async function readFinalText(paseo: PaseoLike, agentId: string, turnId: string | null): Promise<string> {
    try {
      const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
      return deps.extractFinalAssistantText(page?.entries ?? [], turnId);
    } catch (error) {
      log(`Reading the latest turn of agent ${agentId} failed`, error);
      return "";
    }
  }

  // -------------------------------------------------------------------------
  // Lifecycle transitions

  function onTurnBefore(agent: HookAgentLike): void {
    turnEpochs.set(agent.id, epochOf(agent.id) + 1);
    if (applyTurnStarted(agent.id) > 0) changed();
    replayAfterLoad(() => void applyTurnStarted(agent.id));
  }

  function applyTurnStarted(agentId: string): number {
    const at = iso();
    let count = 0;
    const next = new Map(items);
    for (const item of items.values()) {
      if (item.agentId !== agentId || item.read || item.source === "permission") continue;
      next.set(item.id, { ...item, read: true, readAt: at });
      count += 1;
    }
    if (count > 0) items = next;
    return count;
  }

  async function onTurnAfter(
    paseo: PaseoLike,
    event: { agent: HookAgentLike; turnId: string | null; outcome: TurnOutcomeLike },
  ): Promise<void> {
    const { agent, turnId, outcome } = event;
    if (outcome.kind === "canceled") return;
    const epoch = epochOf(agent.id);
    const generation = generationOf(agent.id);
    await load();

    const placement = await resolvePlacement(paseo, agent.id);
    const text = outcome.kind === "completed" ? await readFinalText(paseo, agent.id, turnId) : "";
    // The agent was archived or closed while its turn was being read: record nothing.
    if (disposed || generationOf(agent.id) !== generation) return;
    // A newer turn started while this one was being read: record it, but as already read.
    const stale = epochOf(agent.id) !== epoch;
    const at = iso();
    const id = turnItemId(agent.id, turnId, at);
    const context = contextFor(agent, placement);

    if (outcome.kind === "failed") {
      const message = outcome.error.message?.trim() || "The turn failed.";
      upsert(id, {
        kind: "error",
        source: "turn",
        agentId: agent.id,
        context,
        title: outcome.error.code ? `Turn failed (${outcome.error.code})` : "Turn failed",
        preview: deps.buildPreview(message),
        body: deps.truncate(message, 4000),
        turnId,
        read: stale,
      });
    } else {
      const classification = text ? deps.classifyTurnMessage(text) : null;
      const kind: InboxKind = classification?.kind ?? "completed";
      upsert(id, {
        kind,
        source: "turn",
        agentId: agent.id,
        context,
        title: kind === "question" ? "Asked a question" : "Turn finished",
        preview: classification?.preview || "The agent finished its turn.",
        body: classification?.body ?? "",
        turnId,
        read: stale,
      });
    }
    lastTurnItemAt[agent.id] = at;
    changed();
  }

  async function onPermissionBefore(
    paseo: PaseoLike | null,
    agent: HookAgentLike,
    request: PermissionRequestLike,
  ): Promise<void> {
    const key = permissionItemId(agent.id, request.id);
    const generation = generationOf(agent.id);
    const placement = paseo ? await resolvePlacement(paseo, agent.id) : undefined;
    await load();
    if (disposed || resolvedRequests.has(key) || generationOf(agent.id) !== generation) return;
    const item = upsert(key, permissionFields(agent.id, request, contextFor(agent, placement)));
    if (item) changed();
  }

  function rememberResolved(key: string): void {
    resolvedRequests.add(key);
    if (resolvedRequests.size > MAX_RESOLVED_REQUESTS) {
      const oldest = resolvedRequests.values().next().value;
      if (oldest !== undefined) resolvedRequests.delete(oldest);
    }
  }

  function onPermissionAfter(agent: HookAgentLike, requestId: string): void {
    const key = permissionItemId(agent.id, requestId);
    rememberResolved(key);
    if (deleteItem(key)) changed();
    replayAfterLoad(() => void deleteItem(key));
  }

  function deleteItem(id: string): boolean {
    if (!items.has(id)) return false;
    const next = new Map(items);
    next.delete(id);
    items = next;
    return true;
  }

  function removeAgent(agentId: string): void {
    agentGenerations.set(agentId, generationOf(agentId) + 1);
    placements.delete(agentId);
    // Keep the turn epoch: pending turn work compares against it, and it only ever grows.
    if (applyAgentRemoved(agentId)) changed();
    else schedulePersist();
    replayAfterLoad(() => void applyAgentRemoved(agentId));
  }

  function applyAgentRemoved(agentId: string): boolean {
    delete lastTurnItemAt[agentId];
    const next = new Map([...items].filter(([, item]) => item.agentId !== agentId));
    if (next.size === items.size) return false;
    items = next;
    return true;
  }

  // -------------------------------------------------------------------------
  // Sync with the live agent list

  async function listAllAgents(paseo: PaseoLike): Promise<{ entries: AgentListEntryLike[]; complete: boolean }> {
    const entries: AgentListEntryLike[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < AGENT_LIST_MAX_PAGES; page += 1) {
      const result = await paseo.agents.list({
        includeBackground: true,
        page: { limit: AGENT_LIST_PAGE_LIMIT, ...(cursor ? { cursor } : {}) },
      });
      entries.push(...result.entries);
      const info = result.pageInfo;
      if (!info || !info.hasMore || !info.nextCursor) return { entries, complete: true };
      cursor = info.nextCursor;
    }
    return { entries, complete: false };
  }

  async function sync(paseo: PaseoLike): Promise<{ ok: boolean; error: string | null }> {
    // The listing and timeline reads can be older than hooks that run meanwhile. Snapshot the
    // per-agent generations and turn epochs so removed agents and resumed turns are not re-added.
    const generations = new Map(agentGenerations);
    const epochs = new Map(turnEpochs);
    const stillPresent = (agentId: string) => generationOf(agentId) === (generations.get(agentId) ?? 0);
    const sameTurn = (agentId: string) => epochOf(agentId) === (epochs.get(agentId) ?? 0);
    await load();
    // Only items that existed before the listing was requested can be pruned by it. Items that
    // hooks add while the list is pending (a new permission, a new agent's turn) are newer than
    // the listing and must survive it.
    const prunable = new Set(items.keys());
    let listing: { entries: AgentListEntryLike[]; complete: boolean };
    try {
      listing = await listAllAgents(paseo);
    } catch (error) {
      syncError = error instanceof Error && error.message ? error.message : String(error);
      log("Syncing with the agent list failed", error);
      changed();
      return { ok: false, error: syncError };
    }
    if (disposed) return { ok: false, error: "The inbox stopped." };

    const live = new Set<string>();
    const seeds: { agent: AgentSnapshotLike; placement: PlacementLike | null }[] = [];
    let next = new Map(items);

    for (const entry of listing.entries) {
      const agent = entry.agent;
      if (agent.archivedAt || !stillPresent(agent.id)) continue;
      live.add(agent.id);
      const placement = entry.project ?? null;
      placements.set(agent.id, placement);
      const context = contextFor(agent, placement);

      // Pending permissions: add the missing ones, drop the ones no longer pending.
      const pending = agent.pendingPermissions ?? [];
      const pendingKeys = new Set(pending.map((request) => permissionItemId(agent.id, request.id)));
      for (const item of [...next.values()]) {
        if (item.agentId === agent.id && item.source === "permission" && !pendingKeys.has(item.id) && prunable.has(item.id)) {
          next.delete(item.id);
        }
      }
      items = next;
      for (const request of pending) {
        const key = permissionItemId(agent.id, request.id);
        if (resolvedRequests.has(key)) continue;
        upsert(key, permissionFields(agent.id, request, context));
      }
      next = new Map(items);

      // Refresh context on the agent's other items (title or workspace may have changed).
      for (const item of next.values()) {
        if (item.agentId === agent.id && item.source !== "permission") next.set(item.id, { ...item, ...context });
      }

      const needsYou =
        agent.status === "error" || (agent.requiresAttention === true && agent.attentionReason !== "permission");
      // A turn that started after the snapshot makes the listed attention state stale.
      if (!needsYou || !sameTurn(agent.id)) continue;
      // Skip when a turn item already covers the latest turn, even if it was read or dismissed.
      const turnStart = timeOf(agent.lastUserMessageAt ?? null);
      const covered = lastTurnItemAt[agent.id] !== undefined && timeOf(lastTurnItemAt[agent.id]) >= turnStart;
      if (covered) continue;
      seeds.push({ agent, placement });
    }

    if (listing.complete) {
      // Agents removed during the listing were skipped above; their items are already gone.
      for (const item of [...next.values()]) if (!live.has(item.agentId) && prunable.has(item.id)) next.delete(item.id);
    }
    items = next;
    setItems(items);

    let reads = 0;
    for (const { agent, placement } of seeds) {
      const at = agent.attentionTimestamp ?? agent.updatedAt ?? iso();
      const id = syncItemId(agent.id, at);
      if (dismissed[id] || items.has(id)) continue;
      if (!stillPresent(agent.id) || !sameTurn(agent.id)) continue;
      const context = contextFor(agent, placement);
      if (agent.status === "error" || agent.attentionReason === "error") {
        const message = agent.lastError?.trim() || "The agent reported an error.";
        upsert(id, {
          kind: "error",
          source: "sync",
          agentId: agent.id,
          context,
          title: "Agent error",
          preview: deps.buildPreview(message),
          body: deps.truncate(message, 4000),
        });
      } else {
        const text = reads < maxSyncReads ? await readFinalText(paseo, agent.id, null) : "";
        reads += 1;
        if (disposed) return { ok: false, error: "The inbox stopped." };
        // Revalidate after the read: the agent may have been removed or started a new turn.
        if (!stillPresent(agent.id) || !sameTurn(agent.id)) continue;
        const classification = text ? deps.classifyTurnMessage(text) : null;
        const kind: InboxKind = classification?.kind ?? "completed";
        upsert(id, {
          kind,
          source: "sync",
          agentId: agent.id,
          context,
          title: kind === "question" ? "Asked a question" : "Turn finished",
          preview: classification?.preview || "The agent finished its turn.",
          body: classification?.body ?? "",
        });
      }
      lastTurnItemAt[agent.id] = iso();
    }

    syncError = listing.complete ? null : "The agent list was too long to read completely.";
    changed();
    return { ok: true, error: syncError };
  }

  function ensureSynced(paseo: PaseoLike): Promise<void> {
    if (!firstSync) {
      firstSync = sync(paseo).then(
        (result) => {
          // Allow a later caller to retry when the first sync failed.
          if (!result.ok) firstSync = null;
        },
        (error) => {
          firstSync = null;
          log("Initial sync failed", error);
        },
      );
    }
    return firstSync;
  }

  // -------------------------------------------------------------------------
  // User actions

  function markRead(input: MarkReadInput): number {
    const count = applyMarkRead(input);
    if (count > 0) changed();
    replayAfterLoad(() => void applyMarkRead(input));
    return count;
  }

  function applyMarkRead(input: MarkReadInput): number {
    const at = iso();
    let count = 0;
    const next = new Map(items);
    for (const item of items.values()) {
      if (item.read) continue;
      const match = "itemId" in input ? item.id === input.itemId : "agentId" in input ? item.agentId === input.agentId : true;
      if (!match) continue;
      next.set(item.id, { ...item, read: true, readAt: at });
      count += 1;
    }
    if (count > 0) items = next;
    return count;
  }

  function dismiss(itemId: string): boolean {
    const present = items.has(itemId);
    // Before the stored state is merged the item may only exist on disk; the tombstone covers it.
    if (!present && loadSettled) return false;
    dismissed = capRecord({ ...dismissed, [itemId]: iso() }, MAX_DISMISSED);
    deleteItem(itemId);
    changed();
    replayAfterLoad(() => void deleteItem(itemId));
    return true;
  }

  function clearRead(): number {
    const count = applyClearRead();
    if (count > 0) changed();
    replayAfterLoad(() => void applyClearRead());
    return count;
  }

  function applyClearRead(): number {
    const at = iso();
    const next = new Map<string, InboxItem>();
    const cleared: Record<string, string> = {};
    for (const item of items.values()) {
      if (item.read) cleared[item.id] = at;
      else next.set(item.id, item);
    }
    const count = Object.keys(cleared).length;
    if (count === 0) return 0;
    items = next;
    dismissed = capRecord({ ...dismissed, ...cleared }, MAX_DISMISSED);
    return count;
  }

  function subscribe(listener: (snapshot: InboxSnapshot) => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  async function dispose(): Promise<void> {
    if (disposed) return;
    await flush();
    disposed = true;
    listeners.clear();
  }

  return {
    load,
    getSnapshot,
    subscribe,
    ensureSynced,
    sync,
    onTurnBefore,
    onTurnAfter,
    onPermissionBefore,
    onPermissionAfter,
    removeAgent,
    markRead,
    dismiss,
    clearRead,
    flush,
    dispose,
  };
}

function stringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) if (typeof entry === "string") out[key] = entry;
  return out;
}

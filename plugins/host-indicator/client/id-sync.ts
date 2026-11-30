// Pure keyed reconciliation for paged subscription lists (workspaces, agents). No imports, so tests
// can load it directly with Node.

// Capitalized aliases keep generic type arguments out of the client JSX-tag audit.
type EntityId = string;
type Done = void;

export interface IdEntry<Value> {
  id: EntityId;
  /** What the button depends on, for example an agent's workspace. */
  value: Value;
}

export interface IdPage<Value> {
  entries: readonly IdEntry<Value>[];
  pageInfo: { hasMore: boolean; nextCursor: string | null };
}

export interface IdSyncOptions<Value> {
  /** Called once per ID that gains a button. */
  add(id: EntityId, value: Value): void;
  /** Called when an ID that has a button gets a different value. */
  change(id: EntityId, value: Value, previous: Value): void;
  /** Called once per ID that loses its button. */
  remove(id: EntityId, value: Value): void;
  /** Fetches the page after `cursor`. Paging also stops between pages on abort. */
  fetchPage(cursor: string): Promise<IdPage<Value>>;
  signal: AbortSignal;
  equals?: (a: Value, b: Value) => boolean;
  log?: (message: string, error?: unknown) => void;
}

export interface IdSync<Value> {
  /** A subscription snapshot (first page): initial load or reconnect. Resolves when reconciled or superseded. */
  snapshot(page: IdPage<Value>): Promise<Done>;
  upsert(id: EntityId, value: Value): void;
  delete(id: EntityId): void;
  /** IDs that currently have a button, with the value they were added or last changed with. */
  readonly active: ReadonlyMap<EntityId, Value>;
  /** Live update IDs held for an in-flight reconciliation; 0 when none is running. */
  readonly trackedCount: number;
}

/**
 * Tracks which IDs have a button and the value each depends on. Each snapshot starts an epoch that
 * loads every remaining page, then removes IDs that no page listed. A newer snapshot or abort ends an
 * older epoch before it touches anything. Only this module applies page contents, and only after the
 * staleness check: an ID that a live update touched during the epoch ignores page contents, so a late
 * page never re-adds a deleted entity, drops a newly created one, or reverts a newer value.
 */
export function createIdSync<Value>({
  add,
  change,
  remove,
  fetchPage,
  signal,
  equals = Object.is,
  log = defaultLog,
}: IdSyncOptions<Value>): IdSync<Value> {
  const active = new Map<EntityId, Value>();
  let epoch = 0;
  // Live updates during the current epoch's paging; tracked only while a reconciliation runs.
  let syncing = false;
  const touchedDuringSync = new Set<EntityId>();

  const apply = (id: EntityId, value: Value) => {
    if (signal.aborted) return;
    if (!active.has(id)) {
      active.set(id, value);
      add(id, value);
      return;
    }
    const previous = active.get(id) as Value;
    if (equals(previous, value)) return;
    active.set(id, value);
    change(id, value, previous);
  };
  const drop = (id: EntityId) => {
    if (!active.has(id)) return;
    const value = active.get(id) as Value;
    active.delete(id);
    remove(id, value);
  };

  async function reconcile(first: IdPage<Value>, stale: () => boolean): Promise<Done> {
    const listed = new Set<EntityId>();
    const take = (page: IdPage<Value>) => {
      for (const { id, value } of page.entries) {
        listed.add(id);
        // A live update during this epoch is newer than any page.
        if (!touchedDuringSync.has(id)) apply(id, value);
      }
    };

    take(first);
    let info = first.pageInfo;
    while (info.hasMore && info.nextCursor) {
      let page: IdPage<Value>;
      try {
        page = await fetchPage(info.nextCursor);
      } catch (error) {
        // Without every page we cannot tell which buttons are stale, so keep them all.
        if (!stale()) log("Loading list page failed", error);
        return;
      }
      if (stale()) return;
      take(page);
      info = page.pageInfo;
    }
    if (stale()) return;

    for (const id of [...active.keys()]) {
      if (!listed.has(id) && !touchedDuringSync.has(id)) drop(id);
    }
  }

  return {
    active,
    get trackedCount() {
      return touchedDuringSync.size;
    },
    async snapshot(first) {
      if (signal.aborted) return;
      const current = ++epoch;
      syncing = true;
      touchedDuringSync.clear();
      try {
        await reconcile(first, () => signal.aborted || current !== epoch);
      } finally {
        // A superseded epoch leaves tracking to the newer one.
        if (current === epoch) {
          syncing = false;
          touchedDuringSync.clear();
        }
      }
    },
    upsert(id, value) {
      if (syncing) {
        touchedDuringSync.add(id);
      }
      apply(id, value);
    },
    delete(id) {
      if (syncing) {
        touchedDuringSync.add(id);
      }
      drop(id);
    },
  };
}

function defaultLog(message: string, error?: unknown) {
  console.error(`[host-indicator] ${message}`, error ?? "");
}

type PageInfo = IdPage<AnyValue>["pageInfo"];

/** Pure: workspace list page to keyed entries. Header buttons depend on nothing but the ID. */
export function toWorkspacePage(page: { entries: readonly { id: string }[]; pageInfo: PageInfo }): IdPage<Present> {
  return { entries: page.entries.map(({ id }) => ({ id, value: true as const })), pageInfo: page.pageInfo };
}

/**
 * Pure: agent list page to entries keyed by agent ID with the agent's workspace as the value.
 * Agents without a workspace are left out, so they get no pill.
 */
export function toAgentPage(page: {
  entries: readonly { agent: { id: string; workspaceId?: string | null } }[];
  pageInfo: PageInfo;
}): IdPage<WorkspaceIdValue> {
  const entries: IdEntry<WorkspaceIdValue>[] = [];
  for (const { agent } of page.entries) {
    if (agent.workspaceId) entries.push({ id: agent.id, value: agent.workspaceId });
  }
  return { entries, pageInfo: page.pageInfo };
}

type WorkspaceIdValue = string;
type AnyValue = unknown;
/** Value for entries whose button depends only on the ID. */
export type Present = true;

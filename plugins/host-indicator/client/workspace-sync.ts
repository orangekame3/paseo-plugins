// Pure workspace ID reconciliation. No imports, so tests can load it directly with Node.

// Capitalized aliases keep generic type arguments out of the client JSX-tag audit.
type WorkspaceId = string;
type Done = void;

export interface WorkspacePage {
  entries: readonly { id: string }[];
  pageInfo: { hasMore: boolean; nextCursor: string | null };
}

export interface WorkspaceSyncOptions {
  /** Called once per workspace that gains a button. */
  add(workspaceId: string): void;
  /** Called once per workspace that loses its button. */
  remove(workspaceId: string): void;
  /** Fetches the page after `cursor`. `workspaces.list` takes no signal, so paging stops between pages. */
  fetchPage(cursor: string): Promise<WorkspacePage>;
  signal: AbortSignal;
  log?: (message: string, error?: unknown) => void;
}

export interface WorkspaceSync {
  /** A subscription snapshot (first page): initial load or reconnect. Resolves when reconciled or superseded. */
  snapshot(page: WorkspacePage): Promise<Done>;
  upsert(workspaceId: string): void;
  delete(workspaceId: string): void;
  /** Workspace IDs that currently have a button. */
  readonly active: ReadonlySet<WorkspaceId>;
  /** Live update IDs held for an in-flight reconciliation; 0 when none is running. */
  readonly trackedCount: number;
}

/**
 * Tracks which workspaces have a header button. Each snapshot starts an epoch that loads every
 * remaining page, then removes workspaces that no page listed. A newer snapshot or abort ends an
 * older epoch before it removes anything. Live updates seen while paging win over page contents,
 * so a stale page never re-adds a deleted workspace or drops a newly created one.
 */
export function createWorkspaceSync({ add, remove, fetchPage, signal, log = defaultLog }: WorkspaceSyncOptions): WorkspaceSync {
  const active = new Set<WorkspaceId>();
  let epoch = 0;
  // Live updates during the current epoch's paging; tracked only while a reconciliation runs.
  let syncing = false;
  let upsertedDuringSync = new Set<WorkspaceId>();
  let deletedDuringSync = new Set<WorkspaceId>();

  const ensure = (id: string) => {
    if (signal.aborted || active.has(id)) return;
    active.add(id);
    add(id);
  };
  const drop = (id: string) => {
    if (!active.delete(id)) return;
    remove(id);
  };

  async function reconcile(first: WorkspacePage, stale: () => boolean): Promise<Done> {
    const listed = new Set<WorkspaceId>();
    const take = (page: WorkspacePage) => {
      for (const { id } of page.entries) {
        listed.add(id);
        if (!deletedDuringSync.has(id)) ensure(id);
      }
    };

    take(first);
    let info = first.pageInfo;
    while (info.hasMore && info.nextCursor) {
      let page: WorkspacePage;
      try {
        page = await fetchPage(info.nextCursor);
      } catch (error) {
        // Without every page we cannot tell which buttons are stale, so keep them all.
        if (!stale()) log("Loading workspace page failed", error);
        return;
      }
      if (stale()) return;
      take(page);
      info = page.pageInfo;
    }
    if (stale()) return;

    for (const id of [...active]) {
      if (!listed.has(id) && !upsertedDuringSync.has(id)) drop(id);
    }
  }

  return {
    active,
    get trackedCount() {
      return upsertedDuringSync.size + deletedDuringSync.size;
    },
    async snapshot(first) {
      if (signal.aborted) return;
      const current = ++epoch;
      syncing = true;
      upsertedDuringSync.clear();
      deletedDuringSync.clear();
      try {
        await reconcile(first, () => signal.aborted || current !== epoch);
      } finally {
        // A superseded epoch leaves tracking to the newer one.
        if (current === epoch) {
          syncing = false;
          upsertedDuringSync.clear();
          deletedDuringSync.clear();
        }
      }
    },
    upsert(id) {
      if (syncing) {
        deletedDuringSync.delete(id);
        upsertedDuringSync.add(id);
      }
      ensure(id);
    },
    delete(id) {
      if (syncing) {
        upsertedDuringSync.delete(id);
        deletedDuringSync.add(id);
      }
      drop(id);
    },
  };
}

function defaultLog(message: string, error?: unknown) {
  console.error(`[host-indicator] ${message}`, error ?? "");
}

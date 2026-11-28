// One shared pipeline feed per host, fanned out locally to every mounted badge and panel.
// Pure and framework free; only type imports so tests load it directly with Node.
import type { DisplaySettingsEvent, PipelineRun, PipelineUpdatesEvent } from "./contracts";

/** An open daemon subscription. Matches the handle `client.subscribe` returns. */
export interface PipelineFeed {
  readonly ready?: Promise<void>;
  release(): void | Promise<void>;
}

export type PipelineFeedStatus = "idle" | "connecting" | "live" | "error";

export interface PipelineStoreState {
  readonly workspaces: Readonly<Record<string, readonly PipelineRun[]>>;
  readonly status: PipelineFeedStatus;
  readonly error: string | null;
  /** Null until the daemon has pushed the display settings once. */
  readonly display: DisplaySettingsEvent | null;
}

export interface PipelineStoreOptions {
  /** Opens the daemon subscription. Called on the first acquire, never twice at once. */
  open(onEvent: (event: PipelineUpdatesEvent) => void): PipelineFeed;
  log?: (message: string, error?: unknown) => void;
}

export interface PipelineStore {
  getState(): PipelineStoreState;
  subscribe(listener: () => void): () => void;
  /** Holds the feed open until the returned release runs. The first holder opens it, the last closes it. */
  acquire(): () => void;
  setDisplay(display: DisplaySettingsEvent): void;
  /** Number of current holders. */
  holders(): number;
  /** True while a daemon subscription is open. */
  isOpen(): boolean;
  dispose(): Promise<void>;
}

const NO_WORKSPACES: Readonly<Record<string, readonly PipelineRun[]>> = Object.freeze({});

export function createPipelineStore(options: PipelineStoreOptions): PipelineStore {
  const log = options.log ?? ((message: string, error?: unknown) => console.error(`[role-pipeline] ${message}`, error ?? ""));
  let state: PipelineStoreState = { workspaces: NO_WORKSPACES, status: "idle", error: null, display: null };
  const listeners = new Set<() => void>();
  let holders = 0;
  let feed: PipelineFeed | null = null;
  /** Bumped on every open and close so events from a released feed are ignored. */
  let generation = 0;
  let disposed = false;

  const set = (next: PipelineStoreState) => {
    state = next;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        log("Pipeline store listener failed", error);
      }
    }
  };

  function open() {
    const current = ++generation;
    set({ ...state, status: "connecting", error: null });
    try {
      feed = options.open((event) => {
        if (current !== generation) return;
        // Every snapshot (first open and each reconnect) replaces all state, so runs the daemon no
        // longer knows about disappear. Updates replace one workspace's history.
        const workspaces =
          event.kind === "snapshot" ? { ...event.workspaces } : { ...state.workspaces, [event.workspaceId]: event.runs };
        set({ ...state, workspaces, status: "live", error: null });
      });
    } catch (error) {
      feed = null;
      set({ ...state, status: "error", error: error instanceof Error ? error.message : String(error) });
      return;
    }
    feed.ready?.then(
      () => {
        if (current === generation && state.status === "connecting") set({ ...state, status: "live" });
      },
      (error) => {
        if (current !== generation) return;
        set({ ...state, status: "error", error: error instanceof Error ? error.message : String(error) });
      },
    );
  }

  function close(): Promise<void> {
    generation += 1;
    const closing = feed;
    feed = null;
    if (state.status !== "idle" || state.workspaces !== NO_WORKSPACES) {
      set({ ...state, workspaces: NO_WORKSPACES, status: "idle", error: null });
    }
    if (!closing) return Promise.resolve();
    return Promise.resolve()
      .then(() => closing.release())
      .catch((error) => log("Releasing pipeline subscription failed", error));
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    acquire() {
      if (disposed) return () => {};
      holders += 1;
      if (holders === 1) open();
      let released = false;
      return () => {
        if (released || disposed) return;
        released = true;
        holders -= 1;
        if (holders === 0) void close();
      };
    },
    setDisplay(display) {
      if (disposed) return;
      const previous = state.display;
      if (
        previous &&
        previous.showComposerPill === display.showComposerPill &&
        previous.showWorkspaceBadges === display.showWorkspaceBadges &&
        previous.autoOpenPanel === display.autoOpenPanel
      ) {
        return;
      }
      set({ ...state, display: { ...display } });
    },
    holders: () => holders,
    isOpen: () => feed !== null,
    async dispose() {
      if (disposed) return;
      disposed = true;
      holders = 0;
      await close();
      listeners.clear();
    },
  };
}

/** Stores keyed by an object (the host's Paseo API identity). */
export function createPipelineStoreRegistry<Key extends object>() {
  const stores = new Map<Key, PipelineStore>();
  return {
    register(key: Key, store: PipelineStore): void {
      const previous = stores.get(key);
      if (previous && previous !== store) void previous.dispose();
      stores.set(key, store);
    },
    /** The store for `key`. Falls back to the only registered store when the key is unknown. */
    get(key: Key | null | undefined): PipelineStore | null {
      if (key && stores.has(key)) return stores.get(key) ?? null;
      return stores.size === 1 ? ([...stores.values()][0] ?? null) : null;
    },
    /** Disposes the store for `key`, or every store when no key is given. */
    async dispose(key?: Key): Promise<void> {
      const targets = key === undefined ? [...stores.entries()] : stores.has(key) ? [[key, stores.get(key)!] as const] : [];
      for (const [owner] of targets) stores.delete(owner);
      await Promise.all(targets.map(([, store]) => store.dispose()));
    },
    size: () => stores.size,
  };
}

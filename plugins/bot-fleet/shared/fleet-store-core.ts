/**
 * Framework-free core of the shared fleet store: a reducer over the agent list subscription and a
 * reference-counted source that owns exactly one live subscription per host. The client wraps it
 * with `useSyncExternalStore`; tests drive it with fakes.
 */
import type { FleetEntry } from "./fleet-model";

export type FleetStatus = "idle" | "loading" | "ready" | "error";

export interface FleetState {
  readonly status: FleetStatus;
  readonly entries: ReadonlyMap<string, FleetEntry>;
  readonly error: string | null;
}

export const INITIAL_FLEET_STATE: FleetState = { status: "idle", entries: new Map(), error: null };

export type AgentUpdatePayload =
  | { readonly kind: "upsert"; readonly agent: FleetEntry["agent"]; readonly project?: FleetEntry["project"] }
  | { readonly kind: "remove"; readonly agentId: string };

export type FleetEvent =
  | { readonly type: "loading" }
  | { readonly type: "snapshot"; readonly entries: readonly FleetEntry[] }
  | { readonly type: "agent_update"; readonly payload: AgentUpdatePayload }
  | { readonly type: "error"; readonly error: string }
  | { readonly type: "reset" };

function withoutAgent(entries: ReadonlyMap<string, FleetEntry>, agentId: string): ReadonlyMap<string, FleetEntry> {
  if (!entries.has(agentId)) return entries;
  const next = new Map(entries);
  next.delete(agentId);
  return next;
}

export function reduceFleet(state: FleetState, event: FleetEvent): FleetState {
  switch (event.type) {
    case "loading":
      // Keep the last known entries so a reconnect does not flash an empty fleet.
      return { ...state, status: "loading", error: null };
    case "snapshot": {
      const entries = new Map<string, FleetEntry>();
      for (const entry of event.entries) {
        if (!entry?.agent?.id || entry.agent.archivedAt) continue;
        entries.set(entry.agent.id, entry);
      }
      return { status: "ready", entries, error: null };
    }
    case "agent_update": {
      const payload = event.payload;
      if (payload.kind === "remove") {
        const entries = withoutAgent(state.entries, payload.agentId);
        return entries === state.entries ? state : { ...state, entries };
      }
      if (payload.kind !== "upsert" || !payload.agent?.id) return state;
      if (payload.agent.archivedAt) {
        const entries = withoutAgent(state.entries, payload.agent.id);
        return entries === state.entries ? state : { ...state, entries };
      }
      const previous = state.entries.get(payload.agent.id);
      // Upserts may omit the placement; keep the one we already know.
      const project = payload.project === undefined ? previous?.project : payload.project;
      const entries = new Map(state.entries);
      entries.set(payload.agent.id, { agent: payload.agent, project });
      return { ...state, entries };
    }
    case "error":
      return { ...state, status: "error", error: event.error };
    case "reset":
      return INITIAL_FLEET_STATE;
    default:
      return state;
  }
}

/** Structural subset of `OwnedSubscription` from `@getpaseo/client`. */
export interface FleetSubscriptionLike {
  subscribe(observer: {
    snapshot(snapshot: { readonly entries: readonly FleetEntry[] }): void;
    update(message: { readonly type: string; readonly payload?: unknown }): void;
    error?(error: unknown): void;
  }): () => void;
  release(): Promise<void>;
}

export interface FleetOpenResult {
  readonly entries: readonly FleetEntry[];
  readonly subscription: FleetSubscriptionLike;
}

/** What one mounted surface wants. `includeBackground` is undefined while its settings load. */
export interface FleetSubscriberPrefs<Api> {
  readonly api: Api;
  readonly includeBackground: boolean | undefined;
}

export interface FleetConfig<Api> {
  readonly api: Api;
  readonly includeBackground: boolean;
}

export interface HostFleetStoreOptions<Api> {
  /** Opens one live agent list observation. The signal aborts when the open is no longer wanted. */
  open(config: FleetConfig<Api>, signal: AbortSignal): Promise<FleetOpenResult>;
  /** Grace period before releasing after the last subscriber leaves, so remounts reuse it. */
  releaseDelayMs?: number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  onReleaseError?: (error: unknown) => void;
}

/**
 * The single, stable fleet store for one host. Reading it (`getState` / `subscribe`) never changes
 * its lifecycle; only committed subscribers (`upsertSubscriber` / `removeSubscriber`, called from
 * effects) decide what to observe. Transitions run through one serialized loop that fully awaits the
 * previous `release()` before opening again, so a host never holds two observations at once.
 */
export interface HostFleetStore<Api> {
  getState(): FleetState;
  /** Change notifications for readers. Does not open or release anything. */
  subscribe(listener: () => void): () => void;
  upsertSubscriber(id: string, prefs: FleetSubscriberPrefs<Api>): void;
  removeSubscriber(id: string): void;
  /** Reopens after an error. */
  retry(): void;
  /** Releases everything and resolves once teardown has finished. */
  dispose(): Promise<void>;
  /** Resolves when the transition loop is idle. Exposed for tests. */
  settled(): Promise<void>;
  /** True while a live observation is attached. */
  isOpen(): boolean;
}

function message(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "Could not load agents";
}

function sameConfig<Api>(a: FleetConfig<Api> | null, b: FleetConfig<Api> | null): boolean {
  if (a === null || b === null) return a === b;
  return a.api === b.api && a.includeBackground === b.includeBackground;
}

interface Connection<Api> {
  readonly config: FleetConfig<Api>;
  readonly controller: AbortController;
  subscription: FleetSubscriptionLike | null;
  detach: (() => void) | null;
  /** The observation reported an error; tear it down on the next pass. */
  broken: boolean;
}

export function createHostFleetStore<Api>(options: HostFleetStoreOptions<Api>): HostFleetStore<Api> {
  const releaseDelayMs = options.releaseDelayMs ?? 1500;
  const setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const onReleaseError = options.onReleaseError ?? ((error) => console.warn("[bot-fleet] release failed", error));

  const listeners = new Set<() => void>();
  const subscribers = new Map<string, { prefs: FleetSubscriberPrefs<Api>; seq: number }>();
  let seq = 0;
  let state: FleetState = INITIAL_FLEET_STATE;
  let current: Connection<Api> | null = null;
  /** The config last wanted while someone was subscribed; kept during the grace period. */
  let lastDesired: FleetConfig<Api> | null = null;
  /** A config that failed; not reopened until it changes or `retry()` runs. */
  let failed: FleetConfig<Api> | null = null;
  let graceTimer: unknown = null;
  let disposed = false;
  let loop: Promise<void> | null = null;
  let rerun = false;

  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        console.warn("[bot-fleet] listener failed", error);
      }
    }
  };

  const emit = (event: FleetEvent) => {
    const next = reduceFleet(state, event);
    if (next === state) return;
    state = next;
    notify();
  };

  /** Latest committed API; background preference from the latest subscriber that resolved it. */
  const computeDesired = (): FleetConfig<Api> | null => {
    if (disposed) return null;
    if (subscribers.size === 0) return graceTimer !== null ? lastDesired : null;
    let api: { value: Api; seq: number } | null = null;
    let background: { value: boolean; seq: number } | null = null;
    for (const { prefs, seq: at } of subscribers.values()) {
      if (!api || at > api.seq) api = { value: prefs.api, seq: at };
      if (prefs.includeBackground !== undefined && (!background || at > background.seq)) {
        background = { value: prefs.includeBackground, seq: at };
      }
    }
    if (!api || !background) return null; // Wait until some surface knows its settings.
    const desired = { api: api.value, includeBackground: background.value };
    lastDesired = sameConfig(lastDesired, desired) ? lastDesired : desired;
    return lastDesired;
  };

  const awaitRelease = async (subscription: FleetSubscriptionLike) => {
    try {
      await subscription.release();
    } catch (error) {
      onReleaseError(error);
    }
  };

  const teardown = async (connection: Connection<Api>) => {
    connection.controller.abort();
    if (connection.detach) {
      try {
        connection.detach();
      } catch (error) {
        onReleaseError(error);
      }
      connection.detach = null;
    }
    const subscription = connection.subscription;
    connection.subscription = null;
    if (subscription) await awaitRelease(subscription);
  };

  /** Attaches the observer. Events delivered synchronously inside `subscribe()` are kept in order. */
  const attach = (connection: Connection<Api>, result: FleetOpenResult): void => {
    const buffered: FleetEvent[] = [];
    let attaching = true;
    let attachError: unknown = null;
    const deliver = (event: FleetEvent) => {
      if (current !== connection || connection.broken) return;
      if (attaching) buffered.push(event);
      else emit(event);
    };
    const detach = result.subscription.subscribe({
      snapshot: (snapshot) => deliver({ type: "snapshot", entries: snapshot.entries ?? [] }),
      update: (update) => {
        if (update.type !== "agent_update" || !update.payload) return;
        deliver({ type: "agent_update", payload: update.payload as AgentUpdatePayload });
      },
      error: (error) => {
        if (current !== connection || connection.broken) return;
        if (attaching) {
          attachError = error ?? new Error("Subscription failed");
          return;
        }
        connection.broken = true;
        failed = connection.config;
        emit({ type: "error", error: message(error) });
        void reconcile();
      },
    });
    attaching = false;
    connection.detach = detach;
    if (attachError !== null) throw attachError;
    // The open's entries seed the store unless the SDK already replayed a fresher snapshot.
    if (!buffered.some((event) => event.type === "snapshot")) emit({ type: "snapshot", entries: result.entries });
    for (const event of buffered) emit(event);
  };

  const step = async (): Promise<boolean> => {
    const desired = computeDesired();
    if (current && (current.broken || !sameConfig(current.config, desired))) {
      const connection = current;
      await teardown(connection);
      if (current === connection) current = null;
      return true;
    }
    if (current || !desired || sameConfig(failed, desired)) return false;

    const connection: Connection<Api> = {
      config: desired,
      controller: new AbortController(),
      subscription: null,
      detach: null,
      broken: false,
    };
    current = connection;
    emit({ type: "loading" });
    let result: FleetOpenResult;
    try {
      result = await options.open(desired, connection.controller.signal);
    } catch (error) {
      if (current === connection) current = null;
      if (!connection.controller.signal.aborted) {
        failed = desired;
        emit({ type: "error", error: message(error) });
      }
      return true;
    }
    connection.subscription = result.subscription;
    if (connection.controller.signal.aborted || !sameConfig(computeDesired(), desired)) {
      await teardown(connection);
      if (current === connection) current = null;
      return true;
    }
    try {
      attach(connection, result);
    } catch (error) {
      // Includes the SDK's "Subscription released" throw and errors reported while attaching.
      await teardown(connection);
      if (current === connection) current = null;
      failed = desired;
      emit({ type: "error", error: message(error) });
    }
    return true;
  };

  /** Aborts a pending open that is no longer wanted so the loop can move on quickly. */
  const abortStaleOpen = () => {
    if (current && !current.subscription && !sameConfig(current.config, computeDesired())) current.controller.abort();
  };

  const reconcile = (): Promise<void> => {
    abortStaleOpen();
    if (loop) {
      rerun = true;
      return loop;
    }
    loop = (async () => {
      try {
        do {
          rerun = false;
          while (await step()) {
            // Re-check the desired state after every await.
          }
        } while (rerun);
      } catch (error) {
        console.warn("[bot-fleet] reconcile failed", error);
      } finally {
        loop = null;
      }
    })();
    return loop;
  };

  const cancelGrace = () => {
    if (graceTimer !== null) {
      clearTimer(graceTimer);
      graceTimer = null;
    }
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    upsertSubscriber(id, prefs) {
      if (disposed) return;
      const previous = subscribers.get(id);
      if (previous && previous.prefs.api === prefs.api && previous.prefs.includeBackground === prefs.includeBackground) {
        return;
      }
      cancelGrace();
      subscribers.set(id, { prefs, seq: ++seq });
      void reconcile();
    },
    removeSubscriber(id) {
      if (!subscribers.delete(id) || disposed) return;
      if (subscribers.size === 0) {
        cancelGrace();
        if (releaseDelayMs > 0) {
          graceTimer = setTimer(() => {
            graceTimer = null;
            void reconcile();
          }, releaseDelayMs);
          return;
        }
      }
      void reconcile();
    },
    retry() {
      if (disposed) return;
      failed = null;
      void reconcile();
    },
    async dispose() {
      if (!disposed) {
        disposed = true;
        cancelGrace();
        subscribers.clear();
      }
      while (loop || current) await reconcile();
      state = INITIAL_FLEET_STATE;
      notify();
      listeners.clear();
    },
    settled: async () => {
      while (loop) await loop;
    },
    isOpen: () => current?.detach != null,
  };
}

// ---------------------------------------------------------------------------
// Registry: exactly one stable store per host.

export interface HostFleetRegistry<Api> {
  /** Pure get-or-create. Never disposes or notifies, so it is safe during render. */
  get(hostId: string): HostFleetStore<Api>;
  /** Disposes every store and waits for all releases. */
  disposeAll(): Promise<void>;
  size(): number;
}

export function createHostFleetRegistry<Api>(
  createStore: (hostId: string) => HostFleetStore<Api>,
): HostFleetRegistry<Api> {
  const stores = new Map<string, HostFleetStore<Api>>();
  return {
    get(hostId) {
      let store = stores.get(hostId);
      if (!store) {
        store = createStore(hostId);
        stores.set(hostId, store);
      }
      return store;
    },
    async disposeAll() {
      const all = [...stores.values()];
      stores.clear();
      await Promise.all(all.map((store) => store.dispose().catch((error) => console.warn("[bot-fleet] dispose failed", error))));
    },
    size: () => stores.size,
  };
}

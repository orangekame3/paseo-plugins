import { usePaseo, useSettings, type PluginPaseoApi } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useSyncExternalStore } from "react";
import {
  buildFleetBots,
  errorMessage,
  rollupByWorkspace,
  summarizeFleetCounts,
  topFleetState,
  type AgentProfileLike,
  type BotState,
  type FleetBot,
  type FleetCounts,
  type FleetEntry,
  type WorkspaceBadge,
  type WorkspaceLike,
} from "../shared/fleet-model";
import {
  createHostFleetRegistry,
  createHostFleetStore,
  type FleetConfig,
  type FleetOpenResult,
  type FleetState,
  type FleetStatus,
  type FleetSubscriptionLike,
} from "../shared/fleet-store-core";
import {
  botFleetSettings,
  DEFAULT_BOT_FLEET_SETTINGS,
  HOST_DATA_QUERY_TIMING,
  type BotFleetSettingsValues,
} from "../shared/settings";

// Named aliases keep generic arguments capitalized for the mobile-compatibility audit.
type Text = string;
type Unknown = unknown;
type Void = void;

// ---------------------------------------------------------------------------
// One stable store per host, shared by every surface. Each store holds at most one live agent
// observation and switches it (background preference, reconnected host API) only after the previous
// observation has been fully released.

async function openFleet(
  paseo: PluginPaseoApi,
  includeBackground: boolean,
  signal: AbortSignal,
): Promise<FleetOpenResult> {
  let result;
  try {
    result = await paseo.agents.list({ subscribe: {}, signal, ...(includeBackground ? { includeBackground: true } : {}) });
  } catch (error) {
    // Older hosts without background agents reject the flag; fall back to the default list.
    if (!includeBackground || signal.aborted) throw error;
    result = await paseo.agents.list({ subscribe: {}, signal });
  }
  const entries: readonly FleetEntry[] = result.entries;
  const subscription = result.subscription as Unknown as FleetSubscriptionLike;
  return { entries, subscription };
}

const registry = createHostFleetRegistry<PluginPaseoApi>(() =>
  createHostFleetStore<PluginPaseoApi>({
    open: (config: FleetConfig<PluginPaseoApi>, signal: AbortSignal) =>
      openFleet(config.api, config.includeBackground, signal),
  }),
);

/** Releases every owned observation and waits for teardown. Called when the plugin unloads. */
export function disposeFleetSources(): Promise<Void> {
  return registry.disposeAll();
}

// ---------------------------------------------------------------------------
// Host data shared through React Query: one request per host regardless of how many rows mount.

const EMPTY_PROFILES: readonly AgentProfileLike[] = [];
const EMPTY_WORKSPACES: ReadonlyMap<Text, WorkspaceLike> = new Map();

export function useAgentProfiles(hostId: string) {
  const paseo = usePaseo();
  return useQuery({
    queryKey: ["bot-fleet", "agent-profiles", hostId],
    queryFn: async () => {
      const { config } = await paseo.config.get();
      const profiles: readonly AgentProfileLike[] = config.agentProfiles ?? EMPTY_PROFILES;
      return profiles;
    },
    ...HOST_DATA_QUERY_TIMING,
  });
}

export function useWorkspaceDirectory(hostId: string) {
  const paseo = usePaseo();
  return useQuery({
    queryKey: ["bot-fleet", "workspaces", hostId],
    queryFn: async () => {
      const result = await paseo.workspaces.list();
      const map = new Map<Text, WorkspaceLike>();
      for (const workspace of result.entries) map.set(workspace.id, workspace);
      const directory: ReadonlyMap<Text, WorkspaceLike> = map;
      return directory;
    },
    ...HOST_DATA_QUERY_TIMING,
  });
}

// ---------------------------------------------------------------------------
// Derived fleet, memoized per store state so N workspace rows share one computation.

interface DerivedFleet {
  readonly bots: readonly FleetBot[];
  readonly counts: FleetCounts;
  readonly top: BotState;
  readonly badges: ReadonlyMap<Text, WorkspaceBadge>;
}

interface DerivedCacheEntry {
  readonly profiles: readonly AgentProfileLike[];
  readonly workspaces: ReadonlyMap<Text, WorkspaceLike>;
  readonly includeBackground: boolean;
  readonly derived: DerivedFleet;
}

const derivedCache = new WeakMap<FleetState, DerivedCacheEntry>();

function deriveFleet(
  state: FleetState,
  profiles: readonly AgentProfileLike[],
  workspaces: ReadonlyMap<Text, WorkspaceLike>,
  includeBackground: boolean,
): DerivedFleet {
  const cached = derivedCache.get(state);
  if (
    cached &&
    cached.profiles === profiles &&
    cached.workspaces === workspaces &&
    cached.includeBackground === includeBackground
  ) {
    return cached.derived;
  }
  const bots = buildFleetBots(state.entries.values(), { profiles, workspaces, includeBackground });
  const derived: DerivedFleet = {
    bots,
    counts: summarizeFleetCounts(bots),
    top: topFleetState(bots),
    badges: rollupByWorkspace(bots),
  };
  derivedCache.set(state, { profiles, workspaces, includeBackground, derived });
  return derived;
}

// ---------------------------------------------------------------------------

export interface BotFleetView extends DerivedFleet {
  readonly status: FleetStatus;
  readonly error: string | null;
  readonly profilesError: string | null;
  readonly settings: BotFleetSettingsValues;
  retry(): void;
}

/** The live, attention-sorted fleet for `hostId`. Every caller shares one observation. */
export function useBotFleet(hostId: string): BotFleetView {
  const paseo = usePaseo();
  const settingsState = useSettings(botFleetSettings);
  const settings = settingsState.status === "ready" ? settingsState.values : DEFAULT_BOT_FLEET_SETTINGS;
  // Unknown while loading so a loading surface never outvotes one that has read its settings.
  // Unreadable or invalid settings fall back to the default so the fleet never waits forever.
  const committedBackground =
    settingsState.status === "ready"
      ? settingsState.values.includeBackgroundAgents
      : settingsState.status === "loading"
        ? undefined
        : DEFAULT_BOT_FLEET_SETTINGS.includeBackgroundAgents;
  const includeBackground = settings.includeBackgroundAgents;

  // Render only reads: a pure get-or-create with no disposal and no notifications.
  const store = registry.get(hostId);
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);

  // Lifecycle changes only from committed effects.
  const subscriberId = useId();
  useEffect(() => {
    store.upsertSubscriber(subscriberId, { api: paseo, includeBackground: committedBackground });
  }, [store, subscriberId, paseo, committedBackground]);
  useEffect(() => () => store.removeSubscriber(subscriberId), [store, subscriberId]);

  const profilesQuery = useAgentProfiles(hostId);
  const workspacesQuery = useWorkspaceDirectory(hostId);
  const profiles = profilesQuery.data ?? EMPTY_PROFILES;
  const workspaces = workspacesQuery.data ?? EMPTY_WORKSPACES;
  const derived = deriveFleet(state, profiles, workspaces, includeBackground);

  const refetchProfiles = profilesQuery.refetch;
  const refetchWorkspaces = workspacesQuery.refetch;
  const retry = useCallback(() => {
    store.retry();
    void refetchProfiles();
    void refetchWorkspaces();
  }, [store, refetchProfiles, refetchWorkspaces]);

  return {
    ...derived,
    status: state.status,
    error: state.error,
    profilesError: profilesQuery.error ? errorMessage(profilesQuery.error) : null,
    settings,
    retry,
  };
}

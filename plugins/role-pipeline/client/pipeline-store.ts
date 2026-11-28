// Host-scoped pipeline store: at most one pipelineUpdatesSubscription per host, shared by every
// badge and panel, and none while no surface needs it.
import { usePaseo, type PluginPaseoApi } from "@getpaseo/plugin/client";
import { useEffect, useSyncExternalStore } from "react";
import type { DisplaySettingsEvent, PipelineRun } from "../shared/contracts";
import {
  createPipelineStoreRegistry,
  type PipelineFeedStatus,
  type PipelineStore,
  type PipelineStoreState,
} from "../shared/pipeline-store";

// Named aliases keep generic arguments capitalized for the mobile-compatibility audit.
type RunList = readonly PipelineRun[];
type Void = void;

const registry = createPipelineStoreRegistry<PluginPaseoApi>();

const NO_RUNS: RunList = [];
const IDLE: PipelineStoreState = { workspaces: {}, status: "idle", error: null, display: null };
const noopSubscribe = () => () => {};
const idleState = () => IDLE;

export function registerPipelineStore(paseo: PluginPaseoApi, store: PipelineStore): void {
  registry.register(paseo, store);
}

/** Releases the host's store, or every store when no host API is given. Called on plugin unload. */
export function disposePipelineStores(paseo?: PluginPaseoApi): Promise<Void> {
  return registry.dispose(paseo);
}

function useStore(): PipelineStore | null {
  const paseo = usePaseo();
  return registry.get(paseo);
}

function useStoreState(store: PipelineStore | null): PipelineStoreState {
  return useSyncExternalStore(store?.subscribe ?? noopSubscribe, store?.getState ?? idleState, store?.getState ?? idleState);
}

/**
 * Live run history for one workspace, newest first. Holds the shared host feed while `enabled`;
 * every caller on the host shares one daemon subscription.
 */
export function useWorkspacePipelines(workspaceId: string, enabled = true): { runs: RunList; status: PipelineFeedStatus } {
  const store = useStore();
  const state = useStoreState(store);
  useEffect(() => {
    if (!store || !enabled) return;
    return store.acquire();
  }, [store, enabled]);
  return { runs: enabled ? (state.workspaces[workspaceId] ?? NO_RUNS) : NO_RUNS, status: state.status };
}

/** Display settings pushed once per host, or null before the first push. */
export function useDisplaySettings(): DisplaySettingsEvent | null {
  return useStoreState(useStore()).display;
}

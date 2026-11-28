import { usePaseo } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import {
  errorMessage,
  providerDefaultsFromSnapshot,
  type AgentProfileLike,
  type ProviderDefaults,
  type ProviderDefaultsState,
} from "../shared/profile-helpers";

export { applyProfileToComposer, errorMessage } from "../shared/profile-helpers";

const EMPTY_PROFILES: readonly AgentProfileLike[] = [];

// Named aliases keep generic arguments capitalized for the mobile-compatibility audit.
type Unknown = unknown;

export interface AgentProfilesState {
  readonly profiles: readonly AgentProfileLike[];
  readonly isLoading: boolean;
  /** True until the first lookup finished. */
  readonly isPending: boolean;
  readonly error: string | null;
  refetch(): Promise<Unknown>;
  readonly isRefetching: boolean;
}

/** Reads the host's Agent Profiles from its daemon config. */
export function useAgentProfiles(hostId?: string): AgentProfilesState {
  const paseo = usePaseo();
  const query = useQuery({
    queryKey: ["default-profile", "agent-profiles", hostId ?? "default"],
    queryFn: async () => {
      const { config } = await paseo.config.get();
      const profiles: readonly AgentProfileLike[] = config.agentProfiles ?? EMPTY_PROFILES;
      return profiles;
    },
    staleTime: 30_000,
  });
  return {
    profiles: query.data ?? EMPTY_PROFILES,
    isLoading: query.isLoading,
    isPending: query.isPending,
    error: query.error ? errorMessage(query.error) : null,
    refetch: () => query.refetch(),
    isRefetching: query.isRefetching,
  };
}


const NO_DEFAULTS: Readonly<Record<string, ProviderDefaults>> = {};

/**
 * Reset values per provider from the host's provider snapshot. Automatic applies wait for
 * `isReady`; after a failure (`isError`) they run with provider defaults marked unavailable.
 */
export function useProviderDefaults(hostId?: string): ProviderDefaultsState {
  const paseo = usePaseo();
  const query = useQuery({
    queryKey: ["default-profile", "provider-defaults", hostId ?? "default"],
    queryFn: async () => {
      const snapshot = await paseo.providers.snapshot();
      return providerDefaultsFromSnapshot(snapshot.entries);
    },
    staleTime: 5 * 60_000,
    retry: false,
  });
  return {
    defaultsByProvider: query.data ?? NO_DEFAULTS,
    isReady: !query.isPending,
    isError: query.isError,
  };
}

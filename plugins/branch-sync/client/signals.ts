// Module-level signals shared by the client entry and its components. Both run in one bundle.
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { createRefreshHub } from "./refresh-hub";

/** Every branch sync query starts with this key, so one invalidation refreshes badges and panels. */
export const QUERY_KEY_PREFIX = ["branch-sync"] as const;
export const STATUSES_QUERY_KEY = [...QUERY_KEY_PREFIX, "statuses"] as const;
export const detailQueryKey = (workspaceId: string) => [...QUERY_KEY_PREFIX, "detail", workspaceId] as const;

// One listener per QueryClient however many badge rows are mounted, so a refresh refetches once.
const refreshHub = createRefreshHub<QueryClient>();

/** Asks every branch sync query to refetch now, for example after a live update or a manual run. */
export function requestStatusRefresh(): void {
  refreshHub.request();
}

/** Invalidates branch sync queries whenever `requestStatusRefresh` is called. */
export function useStatusRefreshSignal(): void {
  const queryClient = useQueryClient();
  useEffect(
    () => refreshHub.attach(queryClient, () => void queryClient.invalidateQueries({ queryKey: QUERY_KEY_PREFIX })),
    [queryClient],
  );
}

type Listener = () => void;
type Flag = boolean;

let badgesVisible: Flag = true;
const badgeListeners = new Set<Listener>();

/** Set from the display settings subscription. */
export function setBadgesVisible(next: Flag): void {
  if (next === badgesVisible) return;
  badgesVisible = next;
  for (const listener of [...badgeListeners]) listener();
}

function subscribeBadges(listener: Listener): () => void {
  badgeListeners.add(listener);
  return () => badgeListeners.delete(listener);
}

export function useBadgesVisible(): Flag {
  return useSyncExternalStore(subscribeBadges, () => badgesVisible, () => badgesVisible);
}

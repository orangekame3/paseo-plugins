// Module-level signals shared by the client entry and its components. Both run in one bundle.
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { createRefreshHub } from "./refresh-hub";

export const STATUSES_QUERY_KEY = ["verify-gate", "statuses"] as const;

// One listener per QueryClient however many badge rows are mounted, so a refresh refetches once.
const refreshHub = createRefreshHub<QueryClient>();

/** Asks the shared statuses query to refetch now, for example right after a manual run. */
export function requestStatusRefresh(): void {
  refreshHub.request();
}

/** Invalidates the shared statuses query whenever `requestStatusRefresh` is called. */
export function useStatusRefreshSignal(): void {
  const queryClient = useQueryClient();
  useEffect(
    () => refreshHub.attach(queryClient, () => void queryClient.invalidateQueries({ queryKey: STATUSES_QUERY_KEY })),
    [queryClient],
  );
}

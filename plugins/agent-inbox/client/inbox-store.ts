import { useRpc, useSettings, useSubscription } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import {
  clearReadRpc,
  dismissItemRpc,
  inboxStreamSubscription,
  markReadRpc,
  refreshInboxRpc,
  type InboxItem,
  type InboxKind,
  type InboxSnapshot,
} from "../shared/contracts";
import {
  badgeToneFor,
  countInboxItems,
  errorMessage,
  selectSidebarItems,
  topUnreadKind,
  visibleInboxItems,
  type BadgeTone,
  type InboxCounts,
} from "../shared/inbox-model";
import { agentInboxSettings, DEFAULT_AGENT_INBOX_SETTINGS, type AgentInboxSettingsValues } from "../shared/settings";

// Named aliases keep generic arguments capitalized for the mobile-compatibility audit.
type Text = string;
type HostSnapshot = { readonly hostId: string; readonly snapshot: InboxSnapshot } | null;

/** Last snapshot per host, so a surface that mounts later (a popover) renders at once. */
const lastSnapshots = new Map<Text, InboxSnapshot>();

const EMPTY_INPUT = {};

export type InboxStatus = "connecting" | "live" | "closed" | "error";

export interface InboxView {
  readonly status: InboxStatus;
  readonly error: string | null;
  readonly syncError: string | null;
  /** Items the settings allow, in inbox order (unread first, then priority, then newest). */
  readonly items: readonly InboxItem[];
  readonly counts: InboxCounts;
  readonly topKind: InboxKind | null;
  readonly badgeTone: BadgeTone;
  readonly sidebarItems: readonly InboxItem[];
  readonly settings: AgentInboxSettingsValues;
  readonly loaded: boolean;
}

/** The live inbox for `hostId`, filtered by the host's display settings. */
export function useInbox(hostId: string): InboxView {
  const [state, setState] = useState<HostSnapshot>(() => {
    const cached = lastSnapshots.get(hostId);
    return cached ? { hostId, snapshot: cached } : null;
  });
  const onEvent = useCallback(
    (event: InboxSnapshot) => {
      lastSnapshots.set(hostId, event);
      setState({ hostId, snapshot: event });
    },
    [hostId],
  );
  const subscription = useSubscription(inboxStreamSubscription, EMPTY_INPUT, onEvent);
  const settingsState = useSettings(agentInboxSettings);
  const settings = settingsState.status === "ready" ? settingsState.values : DEFAULT_AGENT_INBOX_SETTINGS;
  // A snapshot cached for another host must not show while this host connects.
  const current = state && state.hostId === hostId ? state.snapshot : (lastSnapshots.get(hostId) ?? null);

  const derived = useMemo(() => {
    const items = visibleInboxItems(current?.items ?? [], settings);
    return {
      items,
      counts: countInboxItems(items),
      topKind: topUnreadKind(items),
      badgeTone: badgeToneFor(items),
      sidebarItems: selectSidebarItems(items, { show: settings.showSidebarItems, max: settings.maxSidebarItems }),
    };
  }, [current, settings]);

  return {
    ...derived,
    status: subscription.status,
    error: subscription.status === "error" ? errorMessage(subscription.error) : null,
    syncError: current?.syncError ?? null,
    settings,
    loaded: current !== null,
  };
}

export interface InboxActions {
  markRead(itemId: string): void;
  markAgentRead(agentId: string): void;
  markAllRead(): void;
  dismiss(itemId: string): void;
  clearRead(): void;
  refresh(): void;
  readonly busy: boolean;
}

/** RPC mutations. Each reports its failure as a toast; the stream delivers the new state. */
export function useInboxActions(): InboxActions {
  const toast = useToast();
  const markReadCall = useRpc(markReadRpc);
  const dismissCall = useRpc(dismissItemRpc);
  const clearReadCall = useRpc(clearReadRpc);
  const refreshCall = useRpc(refreshInboxRpc);
  const onError = (action: string) => (error: unknown) => toast.error(`Could not ${action}: ${errorMessage(error)}`);

  const markRead = useMutation({
    mutationFn: (input: { itemId: string } | { agentId: string } | { all: true }) => markReadCall(input),
    onError: onError("mark as read"),
  });
  const dismiss = useMutation({ mutationFn: (itemId: string) => dismissCall({ itemId }), onError: onError("dismiss") });
  const clearRead = useMutation({ mutationFn: () => clearReadCall({}), onError: onError("clear read items") });
  const refresh = useMutation({
    mutationFn: () => refreshCall({}),
    onSuccess: (result) => {
      if (!result.ok && result.error) toast.error(`Could not refresh: ${result.error}`);
    },
    onError: onError("refresh"),
  });

  return {
    markRead: (itemId) => markRead.mutate({ itemId }),
    markAgentRead: (agentId) => markRead.mutate({ agentId }),
    markAllRead: () => markRead.mutate({ all: true }),
    dismiss: (itemId) => dismiss.mutate(itemId),
    clearRead: () => clearRead.mutate(),
    refresh: () => refresh.mutate(),
    busy: markRead.isPending || dismiss.isPending || clearRead.isPending || refresh.isPending,
  };
}

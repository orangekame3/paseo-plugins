import type { PluginCleanup } from "@getpaseo/plugin";
import type {
  PluginButton,
  PluginButtonContentProps,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import type { ComponentType } from "react";
import { HostPopover } from "./client/host-popover";
import { createIdSync, toAgentPage, toWorkspacePage, type Present } from "./client/id-sync";
import { HostIndicatorSettingsScreen } from "./client/settings-screen";
import { HostWorkspaceBadge } from "./client/workspace-badge";
import { hostIdentitySubscription, type HostIdentity } from "./shared/contracts";

/** Same page size the Paseo client uses when it pages workspaces itself. */
const PAGE_SIZE = 200;

type IdentityListener = (identity: HostIdentity) => void;

/** One host identity subscription shared by header buttons and composer pills. */
interface IdentityHub {
  readonly current: HostIdentity | null;
  listen(listener: IdentityListener): () => void;
}

function createIdentityHub(client: PluginClientContext, signal: AbortSignal): IdentityHub {
  let current: HostIdentity | null = null;
  const listeners = new Set<IdentityListener>();
  // The daemon pushes its identity now and after every settings change; Paseo re-subscribes after reconnect.
  const watch = client.subscribe(hostIdentitySubscription, {}, (event) => {
    current = event;
    for (const listener of listeners) listener(event);
  });
  watch.ready.catch((error) => {
    if (!signal.aborted) console.error("[host-indicator] Host identity subscription failed", error);
  });
  signal.addEventListener(
    "abort",
    () => {
      listeners.clear();
      void watch.release().catch(() => {});
    },
    { once: true },
  );
  return {
    get current() {
      return current;
    },
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Button presentation; hidden until the daemon reports its identity so no placeholder name flashes. */
function presentation(identity: HostIdentity | null, visible: (identity: HostIdentity) => boolean): Partial<PluginButton> {
  if (!identity) return { visible: false };
  const detail = identity.hostname && identity.hostname !== identity.label ? ` (${identity.hostname})` : "";
  return {
    label: identity.label,
    icon: identity.icon,
    title: `Runs on ${identity.label}${detail}`,
    visible: visible(identity),
  };
}

function popoverContent(client: PluginClientContext) {
  const openSettings = () => client.openSettings("config");
  return function HostButtonPopover(props: PluginButtonContentProps) {
    return <HostPopover {...props} onOpenSettings={openSettings} />;
  };
}

function initialButton(
  hub: IdentityHub,
  visible: (identity: HostIdentity) => boolean,
  Content: ComponentType<PluginButtonContentProps>,
): PluginButton {
  return {
    title: "Paseo host",
    icon: "Server",
    visible: false,
    ...presentation(hub.current, visible),
    behavior: { kind: "popover", Content },
  };
}

function contributeHeaderButtons(client: PluginClientContext, hub: IdentityHub, signal: AbortSignal): PluginCleanup {
  const buttons = new Map<string, PluginButtonRegistration>();
  const visible = (identity: HostIdentity) => identity.showHeaderButton;
  const Content = popoverContent(client);

  const register = (workspaceId: string) => {
    if (signal.aborted || buttons.has(workspaceId)) return;
    buttons.set(
      workspaceId,
      client.addHeaderButton({ id: "host", workspaceId, button: initialButton(hub, visible, Content) }),
    );
  };
  const unregister = (workspaceId: string) => {
    buttons.get(workspaceId)?.remove();
    buttons.delete(workspaceId);
  };

  const stopListening = hub.listen((identity) => {
    const patch = presentation(identity, visible);
    for (const button of buttons.values()) button.update(patch);
  });

  const sync = createIdSync<Present>({
    add: register,
    change: () => {},
    remove: unregister,
    // workspaces.list takes no signal; the sync stops paging between pages once aborted.
    fetchPage: async (cursor) => toWorkspacePage(await client.paseo.workspaces.list({ page: { limit: PAGE_SIZE, cursor } })),
    signal,
  });

  // The owned list subscription delivers the first page, then updates, and a fresh first page after
  // each reconnect. The sync loads the remaining pages and reconciles buttons once all are in.
  void client.paseo.workspaces
    .list({ subscribe: {}, page: { limit: PAGE_SIZE } })
    .then(({ subscription }) => {
      if (signal.aborted) {
        void subscription.release().catch(() => {});
        return;
      }
      const unsubscribe = subscription.subscribe({
        snapshot: (page) => void sync.snapshot(toWorkspacePage(page)),
        update: (message) => {
          if (message.type !== "workspace_update") return;
          const update = message.payload;
          if (update.kind === "upsert") sync.upsert(update.workspace.id, true);
          else sync.delete(update.id);
        },
      });
      signal.addEventListener(
        "abort",
        () => {
          unsubscribe();
          void subscription.release().catch(() => {});
        },
        { once: true },
      );
      return undefined;
    })
    .catch((error) => {
      if (!signal.aborted) console.error("[host-indicator] Workspace observation failed", error);
    });

  return () => {
    stopListening();
    for (const button of buttons.values()) button.remove();
    buttons.clear();
  };
}

function contributeComposerPills(client: PluginClientContext, hub: IdentityHub, signal: AbortSignal): PluginCleanup {
  // Pills are only added, moved, and removed by the sync, which alone decides whether a page is current.
  const pills = new Map<string, PluginButtonRegistration>();
  const visible = (identity: HostIdentity) => identity.showComposerPill;
  const Content = popoverContent(client);

  const register = (agentId: string, workspaceId: string) => {
    if (signal.aborted || pills.has(agentId)) return;
    pills.set(
      agentId,
      client.addComposerPill({ id: "host", workspaceId, agentId, button: initialButton(hub, visible, Content) }),
    );
  };
  const unregister = (agentId: string) => {
    pills.get(agentId)?.remove();
    pills.delete(agentId);
  };

  const stopListening = hub.listen((identity) => {
    const patch = presentation(identity, visible);
    for (const pill of pills.values()) pill.update(patch);
  });

  const sync = createIdSync<string>({
    add: register,
    // A pill belongs to one workspace, so a moved agent gets a new pill there.
    change: (agentId, workspaceId) => {
      unregister(agentId);
      register(agentId, workspaceId);
    },
    remove: unregister,
    fetchPage: async (cursor) => toAgentPage(await client.paseo.agents.list({ page: { limit: PAGE_SIZE, cursor }, signal })),
    signal,
  });

  // Same owned-subscription pattern as workspaces: first page, updates, and a fresh first page after reconnect.
  void client.paseo.agents
    .list({ subscribe: {}, page: { limit: PAGE_SIZE }, signal })
    .then(({ subscription }) => {
      if (signal.aborted) {
        void subscription.release().catch(() => {});
        return;
      }
      const unsubscribe = subscription.subscribe({
        snapshot: (page) => void sync.snapshot(toAgentPage(page)),
        update: (message) => {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "upsert") {
            const { id, workspaceId } = update.agent;
            if (workspaceId) sync.upsert(id, workspaceId);
            else sync.delete(id);
          } else {
            sync.delete(update.agentId);
          }
        },
      });
      signal.addEventListener(
        "abort",
        () => {
          unsubscribe();
          void subscription.release().catch(() => {});
        },
        { once: true },
      );
      return undefined;
    })
    .catch((error) => {
      if (!signal.aborted) console.error("[host-indicator] Agent observation failed", error);
    });

  return () => {
    stopListening();
    for (const pill of pills.values()) pill.remove();
    pills.clear();
  };
}

export default function contribute(client: PluginClientContext) {
  const lifetime = new AbortController();
  const removers: PluginCleanup[] = [
    client.addSettingsScreen({
      id: "config",
      title: "Host Indicator",
      icon: "Server",
      Component: HostIndicatorSettingsScreen,
    }),
    client.addCommandCenterItem({
      id: "configure",
      title: "Configure Host Indicator",
      icon: "Server",
      keywords: ["host", "server", "daemon", "machine", "settings"],
      context: "global",
      onSelect: (command) => command.openSettings("config"),
    }),
  ];

  // Older clients predate workspace row badges, header buttons, and composer pills.
  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    removers.push(
      client.addWorkspaceRowBadgeItem({
        id: "host",
        title: "Host",
        icon: "Server",
        Component: HostWorkspaceBadge,
      }),
    );
  }
  const wantsHeader = typeof client.addHeaderButton === "function";
  const wantsPills = typeof client.addComposerPill === "function";
  if (wantsHeader || wantsPills) {
    const hub = createIdentityHub(client, lifetime.signal);
    if (wantsHeader) removers.push(contributeHeaderButtons(client, hub, lifetime.signal));
    if (wantsPills) removers.push(contributeComposerPills(client, hub, lifetime.signal));
  }

  return async () => {
    // Abort first so in-flight list pages and the identity subscription stop before buttons go away.
    lifetime.abort();
    for (const remove of removers.reverse()) await remove();
  };
}

import type { PluginCleanup } from "@getpaseo/plugin";
import type {
  PluginButton,
  PluginButtonContentProps,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import { HostPopover } from "./client/host-popover";
import { HostIndicatorSettingsScreen } from "./client/settings-screen";
import { HostWorkspaceBadge } from "./client/workspace-badge";
import { createWorkspaceSync } from "./client/workspace-sync";
import { hostIdentitySubscription, type HostIdentity } from "./shared/contracts";

/** Same page size the Paseo client uses when it pages workspaces itself. */
const WORKSPACE_PAGE_SIZE = 200;

function headerPresentation(identity: HostIdentity | null): Partial<PluginButton> {
  if (!identity) return { visible: false };
  const detail = identity.hostname && identity.hostname !== identity.label ? ` (${identity.hostname})` : "";
  return {
    label: identity.label,
    icon: identity.icon,
    title: `Runs on ${identity.label}${detail}`,
    visible: identity.showHeaderButton,
  };
}

function contributeHeaderButtons(client: PluginClientContext): PluginCleanup {
  const buttons = new Map<string, PluginButtonRegistration>();
  const lifetime = new AbortController();
  // Hidden until the daemon reports its identity, so the header never flashes a placeholder name.
  let identity: HostIdentity | null = null;

  const openSettings = () => client.openSettings("config");
  const Content = (props: PluginButtonContentProps) => <HostPopover {...props} onOpenSettings={openSettings} />;

  const register = (workspaceId: string) => {
    if (lifetime.signal.aborted || buttons.has(workspaceId)) return;
    buttons.set(
      workspaceId,
      client.addHeaderButton({
        id: "host",
        workspaceId,
        button: {
          title: "Paseo host",
          icon: "Server",
          visible: false,
          ...headerPresentation(identity),
          behavior: { kind: "popover", Content },
        },
      }),
    );
  };
  const unregister = (workspaceId: string) => {
    buttons.get(workspaceId)?.remove();
    buttons.delete(workspaceId);
  };
  const removeAll = () => {
    for (const button of buttons.values()) button.remove();
    buttons.clear();
  };

  // The daemon pushes its identity now and after every settings change; Paseo re-subscribes after reconnect.
  const watch = client.subscribe(hostIdentitySubscription, {}, (event) => {
    identity = event;
    const patch = headerPresentation(event);
    for (const button of buttons.values()) button.update(patch);
  });
  watch.ready.catch((error) => {
    if (!lifetime.signal.aborted) console.error("[host-indicator] Host identity subscription failed", error);
  });

  const sync = createWorkspaceSync({
    add: register,
    remove: unregister,
    fetchPage: (cursor) => client.paseo.workspaces.list({ page: { limit: WORKSPACE_PAGE_SIZE, cursor } }),
    signal: lifetime.signal,
  });

  // The owned list subscription delivers the first page, then updates, and a fresh first page after
  // each reconnect. The sync loads the remaining pages and reconciles buttons once all are in.
  void client.paseo.workspaces
    .list({ subscribe: {}, page: { limit: WORKSPACE_PAGE_SIZE } })
    .then(({ subscription }) => {
      if (lifetime.signal.aborted) {
        void subscription.release().catch(() => {});
        return;
      }
      const unsubscribe = subscription.subscribe({
        snapshot: (page) => void sync.snapshot(page),
        update: (message) => {
          if (message.type !== "workspace_update") return;
          const update = message.payload;
          if (update.kind === "upsert") sync.upsert(update.workspace.id);
          else sync.delete(update.id);
        },
      });
      lifetime.signal.addEventListener(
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
      if (!lifetime.signal.aborted) console.error("[host-indicator] Workspace observation failed", error);
    });

  return () => {
    lifetime.abort();
    void watch.release().catch(() => {});
    removeAll();
  };
}

export default function contribute(client: PluginClientContext) {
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

  // Older clients predate workspace row badges and header buttons.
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
  if (typeof client.addHeaderButton === "function") {
    removers.push(contributeHeaderButtons(client));
  }

  return async () => {
    for (const remove of removers.reverse()) await remove();
  };
}

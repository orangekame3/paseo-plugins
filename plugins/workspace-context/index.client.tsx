import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginButtonContentProps, PluginClientContext } from "@getpaseo/plugin/client";
import { createContextController, type ButtonPresentation, type ContextController } from "./client/context-controller";
import { ContextPopover } from "./client/context-popover";
import { createIdSync } from "./client/id-sync";
import { createProjectIconCache, type ProjectIcon } from "./client/project-icon";
import { WorkspaceContextSettingsScreen } from "./client/settings-screen";
import {
  agentContextValue,
  contextFromWorkspace,
  formatContextLabel,
  formatContextTitle,
  sameAgentContext,
  sameContext,
  toAgentContextPage,
  toWorkspaceContextPage,
  type AgentContextValue,
  type ContextInfo,
} from "./shared/context-format";
import { contextSettingsSubscription } from "./shared/contracts";

/** Same page size the Paseo client uses when it pages workspaces itself. */
const PAGE_SIZE = 200;
const BUTTON_ID = "context";
const LOG_PREFIX = "[workspace-context]";

function popoverContent(client: PluginClientContext) {
  const openSettings = () => client.openSettings("config");
  return function WorkspaceContextPopover(props: PluginButtonContentProps) {
    return <ContextPopover {...props} onOpenSettings={openSettings} />;
  };
}

function watchSettings(client: PluginClientContext, controller: ContextController, signal: AbortSignal): void {
  // The daemon pushes the settings now and after every change; Paseo re-subscribes after reconnect.
  const watch = client.subscribe(contextSettingsSubscription, {}, (event) => controller.setSettings(event));
  watch.ready.catch((error) => {
    if (!signal.aborted) console.error(`${LOG_PREFIX} Settings subscription failed`, error);
  });
  signal.addEventListener("abort", () => void watch.release().catch(() => {}), { once: true });
}

function observeWorkspaces(client: PluginClientContext, controller: ContextController, signal: AbortSignal): void {
  const sync = createIdSync<ContextInfo>({
    add: (id, info) => controller.setWorkspace(id, info),
    change: (id, info) => controller.setWorkspace(id, info),
    remove: (id) => controller.removeWorkspace(id),
    equals: sameContext,
    // workspaces.list takes no signal; the sync stops paging between pages once aborted.
    fetchPage: async (cursor) =>
      toWorkspaceContextPage(await client.paseo.workspaces.list({ page: { limit: PAGE_SIZE, cursor } })),
    signal,
  });

  // The owned list subscription delivers the first page, then updates, and a fresh first page after
  // each reconnect. The sync loads the remaining pages and reconciles once all are in.
  void client.paseo.workspaces
    .list({ subscribe: {}, page: { limit: PAGE_SIZE } })
    .then(({ subscription }) => {
      if (signal.aborted) {
        void subscription.release().catch(() => {});
        return;
      }
      const unsubscribe = subscription.subscribe({
        snapshot: (page) => void sync.snapshot(toWorkspaceContextPage(page)),
        update: (message) => {
          if (message.type !== "workspace_update") return;
          const update = message.payload;
          if (update.kind === "upsert") sync.upsert(update.workspace.id, contextFromWorkspace(update.workspace));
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
      if (!signal.aborted) console.error(`${LOG_PREFIX} Workspace observation failed`, error);
    });
}

function observeAgents(client: PluginClientContext, controller: ContextController, signal: AbortSignal): void {
  const sync = createIdSync<AgentContextValue>({
    add: (id, value) => controller.setAgent(id, value),
    change: (id, value) => controller.setAgent(id, value),
    remove: (id) => controller.removeAgent(id),
    equals: sameAgentContext,
    fetchPage: async (cursor) =>
      toAgentContextPage(await client.paseo.agents.list({ page: { limit: PAGE_SIZE, cursor }, signal })),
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
        snapshot: (page) => void sync.snapshot(toAgentContextPage(page)),
        update: (message) => {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "upsert") {
            // Archived, closed, and workspace-less agents lose their pill.
            const value = agentContextValue(update.agent, update.project);
            if (value) sync.upsert(update.agent.id, value);
            else sync.delete(update.agent.id);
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
      if (!signal.aborted) console.error(`${LOG_PREFIX} Agent observation failed`, error);
    });
}

function contributeContextButtons(
  client: PluginClientContext,
  wantsHeader: boolean,
  wantsPills: boolean,
  signal: AbortSignal,
): PluginCleanup {
  const Content = popoverContent(client);
  const behavior = { kind: "popover" as const, Content };
  const button = (presentation: ButtonPresentation<ProjectIcon>) => ({ ...presentation, behavior });

  const controller = createContextController<ProjectIcon>({
    createHeader: wantsHeader
      ? (workspaceId, presentation) =>
          client.addHeaderButton({ id: BUTTON_ID, workspaceId, button: button(presentation) })
      : undefined,
    createPill: wantsPills
      ? (agentId, workspaceId, presentation) =>
          client.addComposerPill({ id: BUTTON_ID, workspaceId, agentId, button: button(presentation) })
      : undefined,
    describe: (info, settings) => ({ label: formatContextLabel(info, settings), title: formatContextTitle(info) }),
    iconFor: createProjectIconCache(),
  });

  watchSettings(client, controller, signal);
  // Workspaces are always observed: header buttons need them, and pills read their context from them.
  observeWorkspaces(client, controller, signal);
  if (wantsPills) observeAgents(client, controller, signal);

  return () => controller.dispose();
}

export default function contribute(client: PluginClientContext) {
  const lifetime = new AbortController();
  const removers: PluginCleanup[] = [
    client.addSettingsScreen({
      id: "config",
      title: "Workspace Context",
      icon: "FolderGit2",
      Component: WorkspaceContextSettingsScreen,
    }),
    client.addCommandCenterItem({
      id: "configure",
      title: "Configure Workspace Context",
      icon: "FolderGit2",
      keywords: ["workspace", "project", "branch", "context", "header", "composer", "settings"],
      context: "global",
      onSelect: (command) => command.openSettings("config"),
    }),
  ];

  // Older clients predate header buttons and composer pills.
  const wantsHeader = typeof client.addHeaderButton === "function";
  const wantsPills = typeof client.addComposerPill === "function";
  if (wantsHeader || wantsPills) {
    removers.push(contributeContextButtons(client, wantsHeader, wantsPills, lifetime.signal));
  }

  return async () => {
    // Abort first so in-flight list pages and subscriptions stop before buttons go away.
    lifetime.abort();
    for (const remove of removers.reverse()) await remove();
  };
}

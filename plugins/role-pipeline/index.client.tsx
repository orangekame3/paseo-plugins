import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { PipelineCard } from "./client/pipeline-card";
import { PipelinePanel } from "./client/pipeline-panel";
import { RolePipelineSettingsScreen } from "./client/settings-screen";
import { disposePipelineStores, registerPipelineStore } from "./client/pipeline-store";
import { PipelineWorkspaceBadge } from "./client/workspace-badge";
import {
  displaySettingsSubscription,
  handoffGitOpsRpc,
  PIPELINE_CARD_KIND,
  pipelineUpdatesSubscription,
  PIPELINE_CARD_VERSION,
  pipelineCardSchema,
  startPipelineRpc,
  type StartPipelineResult,
} from "./shared/contracts";
import { createPipelineStore } from "./shared/pipeline-store";
import { DEFAULT_ROLE_PIPELINE_SETTINGS } from "./shared/settings";

const PANEL_ID = "pipeline";

interface DisplayState {
  showComposerPill: boolean;
  autoOpenPanel: boolean;
}

function contributeComposerPills(client: PluginClientContext, display: DisplayState, onVisibility: (listener: () => void) => void): PluginCleanup {
  const pills = new Map<string, PluginButtonRegistration>();
  const lifetime = new AbortController();

  const register = (agent: { id: string; workspaceId?: string | null }) => {
    if (lifetime.signal.aborted || !agent.workspaceId) return;
    const agentId = agent.id;
    const workspaceId = agent.workspaceId;
    pills.get(agentId)?.remove();
    pills.set(
      agentId,
      client.addComposerPill({
        id: "pipeline",
        workspaceId,
        agentId,
        button: {
          title: "Open Role Pipeline",
          icon: "Workflow",
          label: "Pipeline",
          visible: display.showComposerPill,
          behavior: { kind: "action", onPress: () => client.openPanel(PANEL_ID, { workspaceId, agentId }) },
        },
      }),
    );
  };
  const removeAll = () => {
    for (const pill of pills.values()) pill.remove();
    pills.clear();
  };
  onVisibility(() => {
    for (const pill of pills.values()) pill.update({ visible: display.showComposerPill });
  });

  // The owned list subscription delivers existing agents, then updates, and a fresh snapshot after reconnect.
  void client.paseo.agents
    .list({ subscribe: {}, signal: lifetime.signal })
    .then(({ subscription }) => {
      const unsubscribe = subscription.subscribe({
        snapshot: ({ entries }) => {
          removeAll();
          for (const { agent } of entries) register(agent);
        },
        update: (message) => {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "upsert") return register(update.agent);
          pills.get(update.agentId)?.remove();
          pills.delete(update.agentId);
        },
      });
      lifetime.signal.addEventListener("abort", unsubscribe, { once: true });
      return undefined;
    })
    .catch((error) => {
      if (!lifetime.signal.aborted) console.error("[role-pipeline] Agent observation failed", error);
    });

  return () => {
    lifetime.abort();
    removeAll();
  };
}

/** Paseo reports a thrown error to the user, which is how a refused run explains itself. */
function ensureStarted(result: StartPipelineResult): void {
  if (!result.started) throw new Error(result.reason ?? "The pipeline did not start.");
}

export default function contribute(client: PluginClientContext) {
  const display: DisplayState = {
    showComposerPill: DEFAULT_ROLE_PIPELINE_SETTINGS.showComposerPill,
    autoOpenPanel: DEFAULT_ROLE_PIPELINE_SETTINGS.autoOpenPanel,
  };
  const visibilityListeners = new Set<() => void>();
  let stopped = false;

  // One pipeline feed for this host, opened only while a badge or panel holds it.
  const store = createPipelineStore({
    open: (onEvent) => client.subscribe(pipelineUpdatesSubscription, {}, onEvent),
  });
  registerPipelineStore(client.paseo, store);

  // The daemon pushes the settings now and whenever any client changes them; Paseo re-subscribes after reconnect.
  const displaySubscription = client.subscribe(displaySettingsSubscription, {}, (event) => {
    const changed = event.showComposerPill !== display.showComposerPill;
    display.showComposerPill = event.showComposerPill;
    display.autoOpenPanel = event.autoOpenPanel;
    store.setDisplay(event);
    if (changed) for (const listener of visibilityListeners) listener();
  });
  displaySubscription.ready.catch((error) => {
    if (!stopped) console.error("[role-pipeline] Display settings subscription failed", error);
  });

  const openPanelIfWanted = (open: () => void) => {
    if (display.autoOpenPanel) open();
  };

  const removers: PluginCleanup[] = [
    client.addWorkspacePanel({ id: PANEL_ID, title: "Role Pipeline", icon: "Workflow", Component: PipelinePanel }),
    client.addTimelineRenderer({
      kind: PIPELINE_CARD_KIND,
      version: PIPELINE_CARD_VERSION,
      schema: pipelineCardSchema,
      Component: PipelineCard,
    }),
    client.addSettingsScreen({ id: "config", title: "Role Pipeline", icon: "Workflow", Component: RolePipelineSettingsScreen }),
    client.addSlashCommand({
      name: "qa",
      description: "Run a Reviewer & QA pass on this workspace's changes",
      argumentHint: "[focus]",
      context: "agent",
      onSubmit: async ({ agent, workspace, args, openPanel }) => {
        const result = await client.rpc(startPipelineRpc, {
          mode: "qa",
          workspaceId: workspace.id,
          agentId: agent.id,
          task: args.trim() || undefined,
        });
        ensureStarted(result);
        openPanelIfWanted(() => openPanel(PANEL_ID));
      },
    }),
    client.addSlashCommand({
      name: "ship",
      description: "Implement a task, review it, and loop on fixes until ready for Git Ops",
      argumentHint: "task description",
      context: "agent",
      onSubmit: async ({ agent, workspace, args, openPanel }) => {
        const task = args.trim();
        if (!task) throw new Error("Describe the task after /ship, for example /ship add input validation to the signup form.");
        const result = await client.rpc(startPipelineRpc, { mode: "ship", workspaceId: workspace.id, agentId: agent.id, task });
        ensureStarted(result);
        openPanelIfWanted(() => openPanel(PANEL_ID));
      },
    }),
    client.addSlashCommand({
      name: "gitops",
      description: "Hand the approved pipeline run to the Git Ops profile",
      argumentHint: "[instructions]",
      context: "agent",
      onSubmit: async ({ agent, workspace, args, openPanel }) => {
        const result = await client.rpc(handoffGitOpsRpc, {
          workspaceId: workspace.id,
          agentId: agent.id,
          instructions: args.trim() || undefined,
        });
        ensureStarted(result);
        openPanelIfWanted(() => openPanel(PANEL_ID));
      },
    }),
    client.addCommandCenterItem({
      id: "open-panel",
      title: "Open Role Pipeline",
      icon: "Workflow",
      keywords: ["pipeline", "role", "qa", "ship", "review", "git ops"],
      context: "workspace",
      onSelect: ({ openPanel }) => openPanel(PANEL_ID),
    }),
    client.addCommandCenterItem({
      id: "qa-agent",
      title: "Run QA review",
      icon: "ShieldCheck",
      keywords: ["qa", "review", "pipeline", "verify"],
      context: "agent",
      onSelect: async ({ agent, workspace, openPanel }) => {
        ensureStarted(await client.rpc(startPipelineRpc, { mode: "qa", workspaceId: workspace.id, agentId: agent.id }));
        openPanelIfWanted(() => openPanel(PANEL_ID));
      },
    }),
    client.addCommandCenterItem({
      id: "qa-workspace",
      title: "Run QA review",
      icon: "ShieldCheck",
      keywords: ["qa", "review", "pipeline", "verify"],
      context: "workspace",
      onSelect: async ({ workspace, openPanel }) => {
        ensureStarted(await client.rpc(startPipelineRpc, { mode: "qa", workspaceId: workspace.id }));
        openPanelIfWanted(() => openPanel(PANEL_ID));
      },
    }),
    client.addCommandCenterItem({
      id: "configure",
      title: "Configure Role Pipeline",
      icon: "Workflow",
      keywords: ["pipeline", "role", "profiles", "settings"],
      context: "global",
      onSelect: (command) => command.openSettings("config"),
    }),
  ];

  // Older clients predate workspace row badges and composer pills.
  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    removers.push(
      client.addWorkspaceRowBadgeItem({
        id: "status",
        title: "Role Pipeline status",
        icon: "Workflow",
        Component: PipelineWorkspaceBadge,
      }),
    );
  }
  if (typeof client.addComposerPill === "function") {
    removers.push(contributeComposerPills(client, display, (listener) => visibilityListeners.add(listener)));
  }

  return async () => {
    stopped = true;
    visibilityListeners.clear();
    void displaySubscription.release().catch(() => {});
    for (const remove of removers.reverse()) await remove();
    await disposePipelineStores(client.paseo);
  };
}

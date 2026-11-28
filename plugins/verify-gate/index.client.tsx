import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { EvidenceCard } from "./client/evidence-card";
import { VerifyGateSettingsScreen } from "./client/settings-screen";
import { requestStatusRefresh } from "./client/signals";
import { VerifyGateWorkspaceBadge } from "./client/workspace-badge";
import {
  displaySettingsSubscription,
  runVerifyRpc,
  VERIFICATION_CARD_KIND,
  VERIFICATION_CARD_VERSION,
  verificationCardSchema,
} from "./shared/contracts";

interface RunVerifyInput {
  workspaceId: string;
  agentId?: string;
  cwd?: string;
  command?: string;
}
type Done = void;
type RunVerify = (input: RunVerifyInput) => Promise<Done>;

function contributeComposerPills(client: PluginClientContext, runVerify: RunVerify): PluginCleanup {
  const pills = new Map<string, PluginButtonRegistration>();
  const lifetime = new AbortController();
  let visible = true;

  const register = (agent: { id: string; workspaceId?: string | null }) => {
    if (lifetime.signal.aborted || !agent.workspaceId) return;
    const agentId = agent.id;
    const workspaceId = agent.workspaceId;
    pills.get(agentId)?.remove();
    pills.set(
      agentId,
      client.addComposerPill({
        id: "verify",
        workspaceId,
        agentId,
        button: {
          title: "Run verification gate",
          icon: "ShieldCheck",
          label: "Verify",
          visible,
          behavior: { kind: "action", onPress: () => runVerify({ workspaceId, agentId }) },
        },
      }),
    );
  };
  const removeAll = () => {
    for (const pill of pills.values()) pill.remove();
    pills.clear();
  };
  const setVisible = (next: boolean) => {
    if (next === visible) return;
    visible = next;
    for (const pill of pills.values()) pill.update({ visible });
  };

  // The daemon pushes the setting now and whenever any client changes it; Paseo re-subscribes after reconnect.
  const visibility = client.subscribe(displaySettingsSubscription, {}, (event) => setVisible(event.showComposerPill));
  visibility.ready.catch((error) => {
    if (!lifetime.signal.aborted) console.error("[verify-gate] Display settings subscription failed", error);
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
      if (!lifetime.signal.aborted) console.error("[verify-gate] Agent observation failed", error);
    });

  return () => {
    lifetime.abort();
    void visibility.release().catch(() => {});
    removeAll();
  };
}

export default function contribute(client: PluginClientContext) {
  const runVerify: RunVerify = async (input) => {
    const result = await client.rpc(runVerifyRpc, input);
    requestStatusRefresh();
    // Paseo reports a thrown error to the user, which is how a skipped run explains itself.
    if (!result.started) throw new Error(result.reason ?? "Verification did not start.");
  };

  const removers: PluginCleanup[] = [
    client.addTimelineRenderer({
      kind: VERIFICATION_CARD_KIND,
      version: VERIFICATION_CARD_VERSION,
      schema: verificationCardSchema,
      Component: EvidenceCard,
    }),
    client.addSettingsScreen({
      id: "config",
      title: "Verify Gate",
      icon: "ShieldCheck",
      Component: VerifyGateSettingsScreen,
    }),
    client.addSlashCommand({
      name: "verify",
      description: "Run verification gate now",
      argumentHint: "[command]",
      context: "agent",
      onSubmit: ({ agent, workspace, args }) =>
        runVerify({
          agentId: agent.id,
          workspaceId: workspace.id,
          cwd: agent.cwd,
          command: args.trim() || undefined,
        }),
    }),
    client.addCommandCenterItem({
      id: "run-agent",
      title: "Run verification gate",
      icon: "ShieldCheck",
      keywords: ["verify", "test", "check", "proof"],
      context: "agent",
      onSelect: ({ agent, workspace }) => runVerify({ agentId: agent.id, workspaceId: workspace.id, cwd: agent.cwd }),
    }),
    client.addCommandCenterItem({
      id: "run-workspace",
      title: "Run verification gate",
      icon: "ShieldCheck",
      keywords: ["verify", "test", "check", "proof"],
      context: "workspace",
      onSelect: ({ workspace }) => runVerify({ workspaceId: workspace.id, cwd: workspace.directory }),
    }),
    client.addCommandCenterItem({
      id: "configure",
      title: "Configure Verify Gate",
      icon: "ShieldCheck",
      keywords: ["verify", "gate", "settings"],
      context: "global",
      onSelect: (command) => command.openSettings("config"),
    }),
  ];

  // Older clients predate workspace row badges and composer pills.
  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    removers.push(
      client.addWorkspaceRowBadgeItem({
        id: "status",
        title: "Verify Gate status",
        icon: "ShieldCheck",
        Component: VerifyGateWorkspaceBadge,
      }),
    );
  }
  if (typeof client.addComposerPill === "function") {
    removers.push(contributeComposerPills(client, runVerify));
  }

  return async () => {
    for (const remove of removers.reverse()) await remove();
  };
}

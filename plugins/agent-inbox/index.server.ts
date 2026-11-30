import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  clearReadRpc,
  dismissItemRpc,
  inboxStreamSubscription,
  markReadRpc,
  refreshInboxRpc,
} from "./shared/contracts";
import { agentInboxSettings } from "./shared/settings";
import { inboxStoreDeps } from "./server/deps";
import { createInboxStore } from "./server/store";

export default function contribute(server: PluginServerContext) {
  // Display settings are read and written by clients; registering makes the document available.
  server.registerSettings(agentInboxSettings);

  const store = createInboxStore({ deps: inboxStoreDeps });
  void store.load();

  // Full snapshot on subscribe, then one per change, until the subscriber releases. The handler
  // must stay synchronous: a returned promise closes the subscription when it settles.
  server.handle(inboxStreamSubscription, (_input, { paseo, push, signal }) => {
    const send = (snapshot: ReturnType<typeof store.getSnapshot>) => {
      if (signal.aborted) return;
      push(snapshot).catch((error) => console.error("[agent-inbox] Pushing the inbox failed", error));
    };
    const unsubscribe = store.subscribe(send);
    signal.addEventListener("abort", unsubscribe, { once: true });
    void store
      .load()
      .then(() => {
        send(store.getSnapshot());
        // The first subscriber seeds the inbox from the live agent list; later ones reuse it.
        return store.ensureSynced(paseo);
      })
      .catch((error) => console.error("[agent-inbox] Starting the inbox stream failed", error));
  });

  server.handle(markReadRpc, async (input) => {
    await store.load();
    return { updated: store.markRead("itemId" in input ? { itemId: input.itemId } : "agentId" in input ? { agentId: input.agentId } : { all: true }) };
  });

  server.handle(dismissItemRpc, async ({ itemId }) => {
    await store.load();
    return { removed: store.dismiss(itemId) };
  });

  server.handle(clearReadRpc, async () => {
    await store.load();
    return { removed: store.clearRead() };
  });

  server.handle(refreshInboxRpc, async (_input, { paseo }) => store.sync(paseo));

  const removers = [
    server.addHook("agent.turn.before", async ({ agent }) => {
      store.onTurnBefore(agent);
    }),
    // Notification hook: Paseo does not wait on it, but keep the work bounded and never throw.
    server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
      try {
        await store.onTurnAfter(paseo, { agent, turnId, outcome });
      } catch (error) {
        console.error("[agent-inbox] Recording a finished turn failed", error);
      }
    }),
    server.addHook("agent.permission.before", async ({ agent, request }, { paseo }) => {
      try {
        await store.onPermissionBefore(paseo, agent, request);
      } catch (error) {
        console.error("[agent-inbox] Recording a permission request failed", error);
      }
    }),
    server.addHook("agent.permission.after", async ({ agent, requestId }) => {
      store.onPermissionAfter(agent, requestId);
    }),
    server.addHook("agent.archive.after", async ({ agent }) => {
      store.removeAgent(agent.id);
    }),
    server.addHook("agent.close.after", async ({ agent }) => {
      store.removeAgent(agent.id);
    }),
  ];

  return async () => {
    for (const remove of removers.reverse()) {
      try {
        await remove();
      } catch (error) {
        console.warn("[agent-inbox] cleanup failed", error);
      }
    }
    await store.dispose();
  };
}

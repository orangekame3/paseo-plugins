import type { PluginServerContext } from "@getpaseo/plugin/server";
import { describeError, logError, logInfo } from "./server/log";
import { CleanupScheduler } from "./server/scheduler";
import { cleanupRun, cleanupStatus } from "./shared/rpc";
import { cleanupSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(cleanupSettings);
  const scheduler = new CleanupScheduler(settings);

  server.handle(cleanupRun, ({ dryRun }, { paseo }) => scheduler.runNow(paseo, dryRun));
  server.handle(cleanupStatus, (_input, { paseo }) => {
    scheduler.capture(paseo);
    return scheduler.status();
  });

  // Non-blocking lifecycle events give scheduled runs a PaseoApi when no app has called an RPC yet.
  const removeHooks = [
    server.addHook("agent.turn.after", async (_payload, { paseo }) => scheduler.capture(paseo)),
    server.addHook("agent.create.after", async (_payload, { paseo }) => scheduler.capture(paseo)),
    server.addHook("workspace.create.after", async (_payload, { paseo }) =>
      scheduler.capture(paseo),
    ),
  ];

  const unsubscribe = settings.subscribe((state) => scheduler.apply(state));
  void scheduler.start().catch((error: unknown) => {
    logError("start.failed", { message: describeError(error) });
  });
  logInfo("plugin.started");

  return () => {
    scheduler.stop();
    unsubscribe();
    for (const remove of removeHooks) remove();
    logInfo("plugin.stopped");
  };
}

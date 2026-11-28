// Streams display settings to a subscriber. Type-only imports so tests can load it directly.
import type { DisplaySettingsEvent } from "../shared/contracts";

type SettingsState =
  | { status: "ready"; revision: string; values: DisplaySettingsEvent }
  | { status: "invalid"; revision: string; error: string };

export interface DisplaySettingsSource {
  read(): Promise<SettingsState>;
  subscribe(listener: (state: SettingsState) => void | Promise<void>): () => void | Promise<void>;
}

/**
 * Pushes the current display settings, then every change, until `signal` aborts. Invalid stored
 * settings push `fallback`. Identical consecutive events are pushed once.
 */
export function streamDisplaySettings(
  source: DisplaySettingsSource,
  fallback: DisplaySettingsEvent,
  push: (event: DisplaySettingsEvent) => Promise<void>,
  signal: AbortSignal,
  log: (message: string, error?: unknown) => void = (message, error) => console.error(`[role-pipeline] ${message}`, error ?? ""),
): void {
  let last: string | null = null;
  let changed = false;

  const send = (state: SettingsState) => {
    if (signal.aborted) return;
    const event: DisplaySettingsEvent =
      state.status === "ready"
        ? {
            showComposerPill: state.values.showComposerPill,
            showWorkspaceBadges: state.values.showWorkspaceBadges,
            autoOpenPanel: state.values.autoOpenPanel,
          }
        : fallback;
    const key = JSON.stringify(event);
    if (key === last) return;
    last = key;
    push(event).catch((error) => log("Pushing display settings failed", error));
  };

  // Subscribe before reading so no change is missed; a change that arrives first wins over the read.
  const unsubscribe = source.subscribe((state) => {
    changed = true;
    send(state);
  });
  signal.addEventListener(
    "abort",
    () => {
      void Promise.resolve(unsubscribe()).catch((error) => log("Releasing settings subscription failed", error));
    },
    { once: true },
  );
  source
    .read()
    .then((state) => {
      if (!changed) send(state);
    })
    .catch((error) => {
      log("Reading settings failed", error);
      if (!changed) send({ status: "invalid", revision: "", error: String(error) });
    });
}

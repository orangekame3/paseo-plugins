// Streams display settings to a subscriber. Type-only imports so tests can load it directly.
import type { ContextSettingsEvent } from "../shared/contracts";

type SettingsState =
  | { status: "ready"; revision: string; values: ContextSettingsEvent }
  | { status: "invalid"; revision: string; error: string };

export interface ContextSettingsSource {
  read(): Promise<SettingsState>;
  subscribe(listener: (state: SettingsState) => void | Promise<void>): () => void | Promise<void>;
}

function toEvent(values: ContextSettingsEvent): ContextSettingsEvent {
  return {
    showHeaderButton: values.showHeaderButton,
    showComposerPill: values.showComposerPill,
    showWorkspaceName: values.showWorkspaceName,
    showBranch: values.showBranch,
    maxLabelLength: values.maxLabelLength,
  };
}

/**
 * Pushes the current settings, then every change, until `signal` aborts. Invalid or unreadable stored
 * settings push `fallback`. Identical consecutive events are pushed once. Synchronous on purpose: the
 * subscription stays open until `signal` aborts, not until a returned promise settles.
 */
export function streamContextSettings(
  source: ContextSettingsSource,
  fallback: ContextSettingsEvent,
  push: (event: ContextSettingsEvent) => Promise<void>,
  signal: AbortSignal,
  log: (message: string, error?: unknown) => void = (message, error) =>
    console.error(`[workspace-context] ${message}`, error ?? ""),
): void {
  // An already aborted signal never fires "abort", so a listener added now would never be released.
  if (signal.aborted) return;
  let last: string | null = null;
  let changed = false;

  const send = (state: SettingsState) => {
    if (signal.aborted) return;
    const event = state.status === "ready" ? toEvent(state.values) : toEvent(fallback);
    const key = JSON.stringify(event);
    if (key === last) return;
    last = key;
    push(event).catch((error) => log("Pushing settings failed", error));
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

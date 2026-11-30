// Type-only imports so tests can load this module directly with Node.
import type { HostIdentity } from "../shared/contracts";
import type { HostIndicatorSettingsValues } from "../shared/settings";

type SettingsState =
  | { status: "ready"; revision: string; values: HostIndicatorSettingsValues }
  | { status: "invalid"; revision: string; error: string };

export interface SettingsSource {
  read(): Promise<SettingsState>;
  subscribe(listener: (state: SettingsState) => void | Promise<void>): () => void | Promise<void>;
}

export interface StreamOptions {
  source: SettingsSource;
  /** Values used while stored settings are invalid or unreadable. */
  defaults: HostIndicatorSettingsValues;
  resolve: (values: HostIndicatorSettingsValues) => HostIdentity;
  push: (event: HostIdentity) => Promise<void>;
  signal: AbortSignal;
  log?: (message: string, error?: unknown) => void;
}

/**
 * Pushes the current identity, then a new one after every settings change, until `signal` aborts.
 * Identical consecutive events are pushed once.
 */
export function streamHostIdentity({ source, defaults, resolve, push, signal, log = defaultLog }: StreamOptions): void {
  // An abort listener added to an already-aborted signal never fires, so a listener registered now would leak.
  if (signal.aborted) return;
  let last: string | null = null;
  let changed = false;

  const send = (state: SettingsState) => {
    if (signal.aborted) return;
    const event = resolve(state.status === "ready" ? state.values : defaults);
    const key = JSON.stringify(event);
    if (key === last) return;
    last = key;
    push(event).catch((error) => log("Pushing host identity failed", error));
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

function defaultLog(message: string, error?: unknown) {
  console.error(`[host-indicator] ${message}`, error ?? "");
}

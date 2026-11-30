import { useSettings } from "@getpaseo/plugin/client";
import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";
import { createSettingsQueue, type Updater } from "../shared/settings-queue";
import { DEFAULT_SETTINGS, workspaceTreeSettings, type WorkspaceTreeSettingsValues } from "../shared/settings";

type Values = WorkspaceTreeSettingsValues;

export interface TreeSettings {
  readonly ready: boolean;
  readonly values: Values;
  /** Apply immediately, then persist. The updater is re-run on the newest stored values. */
  update(change: Updater<Values>): void;
}

/**
 * One queue per plugin bundle, shared by the sidebar view, the settings screen, and the badges.
 * It outlives any component, so an update queued just before an unmount is still saved.
 */
const queue = createSettingsQueue<Values>({
  onDrop: (error) => console.warn("[workspace-tree] Dropped a settings change after repeated save failures", error),
});

export function useTreeSettings(): TreeSettings {
  const state = useSettings(workspaceTreeSettings);
  const ready = state.status === "ready";
  const stored = ready ? state.values : null;
  const revision = ready ? state.revision : null;
  const { save, reload } = state;

  useLayoutEffect(() => {
    if (stored !== null && revision !== null) queue.observe({ values: stored, revision, save, reload });
  }, [stored, revision, save, reload]);

  useSyncExternalStore(queue.subscribe, queue.version, queue.version);

  const update = useCallback((change: Updater<Values>) => queue.enqueue(change), []);
  return { ready, values: queue.view(stored ?? DEFAULT_SETTINGS), update };
}

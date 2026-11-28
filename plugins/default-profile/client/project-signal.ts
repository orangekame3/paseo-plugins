import { useNewWorkspace, type PluginNewWorkspaceItemProps } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useSyncExternalStore } from "react";

/**
 * Project selected on the New workspace screen, per host.
 * `undefined` means no watcher has reported yet; `null` means no project is chosen.
 */
type ProjectSignal = string | null | undefined;

const projects = new Map<string, string | null>();
const listeners = new Map<string, Set<() => void>>();

export function publishNewWorkspaceProject(hostId: string, projectId: string | null): void {
  if (projects.has(hostId) && projects.get(hostId) === projectId) return;
  projects.set(hostId, projectId);
  for (const listener of listeners.get(hostId) ?? []) listener();
}

export function readNewWorkspaceProject(hostId: string): ProjectSignal {
  return projects.has(hostId) ? projects.get(hostId) : undefined;
}

export function subscribeNewWorkspaceProject(hostId: string, listener: () => void): () => void {
  let set = listeners.get(hostId);
  if (!set) {
    set = new Set();
    listeners.set(hostId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(hostId);
  };
}

/** The New workspace project for a host, re-rendering when it changes. */
export function useNewWorkspaceProject(hostId: string): ProjectSignal {
  const subscribe = useCallback(
    (listener: () => void) => subscribeNewWorkspaceProject(hostId, listener),
    [hostId],
  );
  const read = useCallback(() => readNewWorkspaceProject(hostId), [hostId]);
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * Invisible New workspace item. Paseo remounts these items when the project changes, so the
 * composer item can tell a project switch apart from a plain re-render.
 */
export function NewWorkspaceProjectWatcher({ host }: PluginNewWorkspaceItemProps) {
  const newWorkspace = useNewWorkspace();
  const projectId = newWorkspace.project?.id ?? null;
  useEffect(() => {
    publishNewWorkspaceProject(host.id, projectId);
  }, [host.id, projectId]);
  return null;
}

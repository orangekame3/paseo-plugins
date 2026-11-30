// Keeps header buttons and composer pills in step with workspace context and display settings.
// Type-only imports, so tests can load it directly with Node.
import type { AgentContextValue, ContextInfo } from "../shared/context-format";
import type { ContextSettingsEvent } from "../shared/contracts";

// Capitalized aliases keep primitive type arguments out of the client JSX-tag audit.
type EntityId = string;

export interface ButtonPresentation<Icon> {
  label: string;
  title: string;
  icon: Icon;
  visible: boolean;
}

export interface ButtonHandle<Icon> {
  update(patch: Partial<ButtonPresentation<Icon>>): void;
  remove(): void;
}

export interface ContextControllerOptions<Icon> {
  /** Adds a header button; omit when the client has no header buttons. */
  createHeader?: (workspaceId: EntityId, presentation: ButtonPresentation<Icon>) => ButtonHandle<Icon>;
  /** Adds a composer pill; omit when the client has no composer pills. */
  createPill?: (agentId: EntityId, workspaceId: EntityId, presentation: ButtonPresentation<Icon>) => ButtonHandle<Icon>;
  /** Label and tooltip for a context under the current settings. */
  describe(info: ContextInfo, settings: ContextSettingsEvent): { label: string; title: string };
  /** Icon for a context. Return the same value for the same project so unchanged icons are not resent. */
  iconFor(info: ContextInfo): Icon;
}

export interface ContextController {
  /** Settings from the daemon. Buttons stay hidden until the first settings arrive. */
  setSettings(settings: ContextSettingsEvent): void;
  setWorkspace(workspaceId: EntityId, info: ContextInfo): void;
  removeWorkspace(workspaceId: EntityId): void;
  setAgent(agentId: EntityId, value: AgentContextValue): void;
  removeAgent(agentId: EntityId): void;
  /** Removes every button. Later calls do nothing. */
  dispose(): void;
  readonly headerCount: number;
  readonly pillCount: number;
}

interface Tracked<Icon> {
  handle: ButtonHandle<Icon>;
  shown: ButtonPresentation<Icon>;
}

interface PillEntry<Icon> extends Tracked<Icon> {
  value: AgentContextValue;
}

function diff<Icon>(previous: ButtonPresentation<Icon>, next: ButtonPresentation<Icon>): Partial<ButtonPresentation<Icon>> | null {
  const patch: Partial<ButtonPresentation<Icon>> = {};
  let changed = false;
  if (previous.label !== next.label) {
    patch.label = next.label;
    changed = true;
  }
  if (previous.title !== next.title) {
    patch.title = next.title;
    changed = true;
  }
  if (previous.icon !== next.icon) {
    patch.icon = next.icon;
    changed = true;
  }
  if (previous.visible !== next.visible) {
    patch.visible = next.visible;
    changed = true;
  }
  return changed ? patch : null;
}

export function createContextController<Icon>(options: ContextControllerOptions<Icon>): ContextController {
  const { createHeader, createPill, describe, iconFor } = options;
  let settings: ContextSettingsEvent | null = null;
  let disposed = false;
  const workspaces = new Map<EntityId, ContextInfo>();
  const headers = new Map<EntityId, Tracked<Icon>>();
  const pills = new Map<EntityId, PillEntry<Icon>>();

  const present = (info: ContextInfo, shown: (s: ContextSettingsEvent) => boolean): ButtonPresentation<Icon> => {
    if (!settings) {
      // Hidden until the daemon reports settings, so a disabled button never flashes.
      return { label: "", title: "Workspace context", icon: iconFor(info), visible: false };
    }
    const { label, title } = describe(info, settings);
    return { label, title, icon: iconFor(info), visible: shown(settings) };
  };
  const headerPresentation = (info: ContextInfo) => present(info, (s) => s.showHeaderButton);
  const pillInfo = (value: AgentContextValue) => workspaces.get(value.workspaceId) ?? value.fallback;
  const pillPresentation = (value: AgentContextValue) => present(pillInfo(value), (s) => s.showComposerPill);

  const refresh = (tracked: Tracked<Icon>, next: ButtonPresentation<Icon>) => {
    const patch = diff(tracked.shown, next);
    if (!patch) return;
    tracked.shown = next;
    tracked.handle.update(patch);
  };

  const addPill = (agentId: EntityId, value: AgentContextValue) => {
    if (!createPill) return;
    const shown = pillPresentation(value);
    pills.set(agentId, { handle: createPill(agentId, value.workspaceId, shown), shown, value });
  };
  const dropPill = (agentId: EntityId) => {
    pills.get(agentId)?.handle.remove();
    pills.delete(agentId);
  };
  const refreshPillsOf = (workspaceId: EntityId) => {
    for (const pill of pills.values()) {
      if (pill.value.workspaceId === workspaceId) refresh(pill, pillPresentation(pill.value));
    }
  };

  return {
    get headerCount() {
      return headers.size;
    },
    get pillCount() {
      return pills.size;
    },
    setSettings(next) {
      if (disposed) return;
      settings = next;
      for (const [workspaceId, header] of headers) {
        const info = workspaces.get(workspaceId);
        if (info) refresh(header, headerPresentation(info));
      }
      for (const pill of pills.values()) refresh(pill, pillPresentation(pill.value));
    },
    setWorkspace(workspaceId, info) {
      if (disposed) return;
      workspaces.set(workspaceId, info);
      const header = headers.get(workspaceId);
      if (header) refresh(header, headerPresentation(info));
      else if (createHeader) {
        const shown = headerPresentation(info);
        headers.set(workspaceId, { handle: createHeader(workspaceId, shown), shown });
      }
      refreshPillsOf(workspaceId);
    },
    removeWorkspace(workspaceId) {
      if (disposed) return;
      workspaces.delete(workspaceId);
      headers.get(workspaceId)?.handle.remove();
      headers.delete(workspaceId);
      // Pills of a workspace that left the list fall back to their agent's own placement.
      refreshPillsOf(workspaceId);
    },
    setAgent(agentId, value) {
      if (disposed) return;
      const pill = pills.get(agentId);
      if (!pill) return addPill(agentId, value);
      if (pill.value.workspaceId !== value.workspaceId) {
        // A pill belongs to one workspace, so a moved agent gets a new pill there.
        dropPill(agentId);
        return addPill(agentId, value);
      }
      pill.value = value;
      refresh(pill, pillPresentation(value));
    },
    removeAgent(agentId) {
      if (disposed) return;
      dropPill(agentId);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const header of headers.values()) header.handle.remove();
      for (const pill of pills.values()) pill.handle.remove();
      headers.clear();
      pills.clear();
      workspaces.clear();
    },
  };
}

// Pure label formatting. No imports, so tests can load it directly with Node.

/** What the plugin knows about where an agent or workspace works. Empty strings mean unknown. */
export interface ContextInfo {
  projectName: string;
  workspaceName: string;
  branch: string;
  directory: string;
}

export interface ContextFormatSettings {
  showWorkspaceName: boolean;
  showBranch: boolean;
  maxLabelLength: number;
}

export const ELLIPSIS = "…";
const WORKSPACE_SEPARATOR = " / ";
const BRANCH_SEPARATOR = " @ ";
/** Shortest clipped workspace name worth showing; shorter ones are dropped. */
const MIN_WORKSPACE_CHARS = 6;
/** Shortest clipped branch worth showing; shorter ones are dropped. */
const MIN_BRANCH_CHARS = 5;
/** Share of the room the project keeps when project and branch both have to shrink. */
const PROJECT_SHARE = 0.55;
const FALLBACK_PROJECT = "workspace";

export const EMPTY_CONTEXT: ContextInfo = { projectName: "", workspaceName: "", branch: "", directory: "" };

/** Last path segment, ignoring trailing separators. Works for POSIX and Windows paths. */
export function basename(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

/** Length in code points, so an emoji or other astral character counts once. */
export function charCount(text: string): number {
  return Array.from(text).length;
}

/** Cuts `text` to at most `max` code points, ending with an ellipsis when cut. Never splits a surrogate pair. */
export function clip(text: string, max: number): string {
  if (max <= 0) return "";
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  if (max === 1) return ELLIPSIS;
  return chars.slice(0, max - 1).join("").trimEnd() + ELLIPSIS;
}

interface ContextParts {
  project: string;
  workspace: string;
  branch: string;
}

/** The project name, else the workspace name, else the directory name, else a generic name. */
export function resolveProjectName(info: ContextInfo): string {
  return info.projectName.trim() || info.workspaceName.trim() || basename(info.directory) || FALLBACK_PROJECT;
}

function parts(info: ContextInfo, showWorkspaceName: boolean, showBranch: boolean): ContextParts {
  const project = resolveProjectName(info);
  const branch = showBranch ? info.branch.trim() : "";
  let workspace = showWorkspaceName ? info.workspaceName.trim() : "";
  // A workspace named like its project or branch adds nothing to the label.
  if (workspace === project || workspace === branch) workspace = "";
  return { project, workspace, branch };
}

function join({ project, workspace, branch }: ContextParts): string {
  return project + (workspace ? WORKSPACE_SEPARATOR + workspace : "") + (branch ? BRANCH_SEPARATOR + branch : "");
}

/**
 * Short label such as `paseo-plugins / feat-inbox @ feat/inbox`, at most `maxLabelLength`
 * characters. When too long, the workspace name shrinks first and is dropped if little would be
 * left, then the project and branch share the room, the project keeping the larger part. The branch
 * is dropped only when almost nothing of it would fit.
 */
export function formatContextLabel(info: ContextInfo, settings: ContextFormatSettings): string {
  const max = Math.max(1, Math.floor(settings.maxLabelLength));
  const label = parts(info, settings.showWorkspaceName, settings.showBranch);
  const full = join(label);
  if (charCount(full) <= max) return full;

  let { project, workspace, branch } = label;
  const branchCost = branch ? BRANCH_SEPARATOR.length + charCount(branch) : 0;

  if (workspace) {
    const room = max - charCount(project) - branchCost - WORKSPACE_SEPARATOR.length;
    if (room >= MIN_WORKSPACE_CHARS) return join({ project, workspace: clip(workspace, room), branch });
    workspace = "";
  }

  if (branch) {
    const room = max - BRANCH_SEPARATOR.length;
    if (charCount(project) + charCount(branch) <= room) return join({ project, workspace, branch });
    // The project keeps its share; anything it does not need goes to the branch, and vice versa.
    const projectRoom = Math.min(charCount(project), Math.max(Math.ceil(room * PROJECT_SHARE), room - charCount(branch)));
    const branchRoom = room - projectRoom;
    if (branchRoom >= MIN_BRANCH_CHARS) {
      return join({ project: clip(project, projectRoom), workspace, branch: clip(branch, branchRoom) });
    }
    branch = "";
  }

  return clip(project, max);
}

/** Full untruncated description for tooltips and accessibility: `project / workspace @ branch (directory)`. */
export function formatContextTitle(info: ContextInfo): string {
  const base = join(parts(info, true, true));
  const directory = info.directory.trim();
  return directory ? `${base} (${directory})` : base;
}

/** Structural subset of a Paseo workspace descriptor. */
export interface WorkspaceDescriptorLike {
  id: string;
  name?: string | null;
  title?: string | null;
  projectDisplayName?: string | null;
  projectCustomName?: string | null;
  projectRootPath?: string | null;
  workspaceDirectory?: string | null;
  gitRuntime?: { currentBranch?: string | null } | null;
  project?: ProjectPlacementLike | null;
}

/** Structural subset of a Paseo project placement, as found on agents and workspaces. */
export interface ProjectPlacementLike {
  projectName?: string | null;
  workspaceName?: string | null;
  checkout?: { cwd?: string | null; currentBranch?: string | null } | null;
}

const text = (value: string | null | undefined): string => value?.trim() ?? "";

/**
 * The branch from live Git state, or undefined when the workspace reports none. An explicit null
 * (detached HEAD, no branch) is known state and yields "" so a stale placement branch is not used.
 */
function liveBranch(workspace: WorkspaceDescriptorLike): string | undefined {
  const branch = workspace.gitRuntime?.currentBranch;
  if (branch === undefined) return undefined;
  return text(branch);
}

/** Pure: workspace descriptor to context. Live Git state wins over the placement's checkout. */
export function contextFromWorkspace(workspace: WorkspaceDescriptorLike): ContextInfo {
  const placement = workspace.project ?? null;
  return {
    projectName: text(workspace.projectCustomName) || text(workspace.projectDisplayName) || text(placement?.projectName),
    workspaceName: text(workspace.title) || text(workspace.name) || text(placement?.workspaceName),
    branch: liveBranch(workspace) ?? text(placement?.checkout?.currentBranch),
    directory:
      text(workspace.workspaceDirectory) || text(placement?.checkout?.cwd) || text(workspace.projectRootPath),
  };
}

/** Pure: an agent's own placement and working directory, used until its workspace is known. */
export function contextFromAgent(agent: { cwd?: string | null }, placement?: ProjectPlacementLike | null): ContextInfo {
  return {
    projectName: text(placement?.projectName),
    workspaceName: text(placement?.workspaceName),
    branch: text(placement?.checkout?.currentBranch),
    directory: text(placement?.checkout?.cwd) || text(agent.cwd),
  };
}

export function sameContext(a: ContextInfo, b: ContextInfo): boolean {
  return (
    a.projectName === b.projectName &&
    a.workspaceName === b.workspaceName &&
    a.branch === b.branch &&
    a.directory === b.directory
  );
}

// Paged list mapping, shaped for the keyed sync in client/id-sync.ts.

export interface ListPageInfo {
  hasMore: boolean;
  nextCursor: string | null;
}

export interface KeyedPage<Value> {
  entries: { id: string; value: Value }[];
  pageInfo: ListPageInfo;
}

/** What a composer pill depends on: the agent's workspace and its own placement as a fallback. */
export interface AgentContextValue {
  workspaceId: string;
  fallback: ContextInfo;
}

export function sameAgentContext(a: AgentContextValue, b: AgentContextValue): boolean {
  return a.workspaceId === b.workspaceId && sameContext(a.fallback, b.fallback);
}

/** Structural subset of a Paseo agent snapshot. */
export interface AgentLike {
  id: string;
  workspaceId?: string | null;
  cwd?: string | null;
  status?: string | null;
  archivedAt?: string | null;
}

/** Pure: the pill value for an agent, or null when it should have no pill (no workspace, archived, closed). */
export function agentContextValue(agent: AgentLike, placement?: ProjectPlacementLike | null): AgentContextValue | null {
  if (!agent.workspaceId || agent.archivedAt || agent.status === "closed") return null;
  return { workspaceId: agent.workspaceId, fallback: contextFromAgent(agent, placement) };
}

/** Pure: workspace list page to entries keyed by workspace ID with the workspace's context. */
export function toWorkspaceContextPage(page: {
  entries: readonly WorkspaceDescriptorLike[];
  pageInfo: ListPageInfo;
}): KeyedPage<ContextInfo> {
  return {
    entries: page.entries.map((workspace) => ({ id: workspace.id, value: contextFromWorkspace(workspace) })),
    pageInfo: page.pageInfo,
  };
}

/** Pure: agent list page to entries keyed by agent ID. Agents that get no pill are left out. */
export function toAgentContextPage(page: {
  entries: readonly { agent: AgentLike; project?: ProjectPlacementLike | null }[];
  pageInfo: ListPageInfo;
}): KeyedPage<AgentContextValue> {
  const entries: { id: string; value: AgentContextValue }[] = [];
  for (const { agent, project } of page.entries) {
    const value = agentContextValue(agent, project);
    if (value) entries.push({ id: agent.id, value });
  }
  return { entries, pageInfo: page.pageInfo };
}

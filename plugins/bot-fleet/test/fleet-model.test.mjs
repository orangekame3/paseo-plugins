import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildFleetBots,
  buildPermissionResponse,
  canRespondInline,
  classifyBotState,
  describeLocation,
  DENY_MESSAGE,
  filterFleetBots,
  isFleetMember,
  matchAgentProfile,
  matchAgentProfileName,
  permissionActionLabel,
  rollupByWorkspace,
  rollupWorkspaceBadge,
  selectSidebarBots,
  sortFleetBots,
  summarizeFleetCounts,
  summarizePermission,
  topFleetState,
} from "../shared/fleet-model.ts";

function agent(overrides = {}) {
  return {
    id: "a1",
    provider: "provider-a",
    model: "model-1",
    currentModeId: null,
    status: "idle",
    title: "Agent",
    workspaceId: "w1",
    updatedAt: "2026-01-01T00:00:00.000Z",
    pendingPermissions: [],
    ...overrides,
  };
}

const permission = (overrides = {}) => ({ id: "p1", name: "Bash", kind: "tool", ...overrides });

describe("classifyBotState", () => {
  it("puts pending permissions and attention first", () => {
    assert.equal(classifyBotState(agent({ status: "running", pendingPermissions: [permission()] })), "needs_attention");
    assert.equal(classifyBotState(agent({ status: "error", requiresAttention: true })), "needs_attention");
    assert.equal(classifyBotState(agent({ requiresAttention: true })), "needs_attention");
  });

  it("maps lifecycle statuses", () => {
    assert.equal(classifyBotState(agent({ status: "error" })), "error");
    assert.equal(classifyBotState(agent({ status: "running" })), "working");
    assert.equal(classifyBotState(agent({ status: "initializing" })), "working");
    assert.equal(classifyBotState(agent({ status: "idle" })), "idle");
    assert.equal(classifyBotState(agent({ status: "closed" })), "idle");
  });

  it("tolerates a missing permission list", () => {
    assert.equal(classifyBotState({ status: "running" }), "working");
    assert.equal(classifyBotState({ status: "idle", requiresAttention: false }), "idle");
  });
});

describe("isFleetMember", () => {
  it("drops archived, closed and internal agents", () => {
    assert.equal(isFleetMember(agent()), true);
    assert.equal(isFleetMember(agent({ archivedAt: "2026-01-01" })), false);
    assert.equal(isFleetMember(agent({ status: "closed" })), false);
    assert.equal(isFleetMember(agent({ internal: true }), { includeBackground: true }), false);
  });

  it("includes background agents only when asked", () => {
    assert.equal(isFleetMember(agent({ background: true })), false);
    assert.equal(isFleetMember(agent({ background: true }), { includeBackground: true }), true);
  });
});

describe("matchAgentProfileName", () => {
  const profiles = [
    { id: "any", name: "Generalist", provider: "provider-a" },
    { id: "m1", name: "Model one", provider: "provider-a", model: "model-1" },
    { id: "m1-plan", name: "Planner", provider: "provider-a", model: "model-1", modeId: "plan" },
    { id: "b", name: "Other", provider: "provider-b", model: "model-x" },
  ];

  it("prefers a provider and model match over a provider-only profile", () => {
    assert.equal(matchAgentProfileName(agent(), profiles), "Model one");
  });

  it("uses modeId as a tie-breaker", () => {
    assert.equal(matchAgentProfileName(agent({ currentModeId: "plan" }), profiles), "Planner");
    assert.equal(matchAgentProfileName(agent({ currentModeId: "build" }), profiles), "Model one");
  });

  it("falls back to a provider-only profile when the model differs", () => {
    assert.equal(matchAgentProfileName(agent({ model: "model-9" }), profiles), "Generalist");
  });

  it("falls back to the provider id when nothing matches", () => {
    assert.equal(matchAgentProfileName(agent({ provider: "provider-c" }), profiles), "provider-c");
    assert.equal(matchAgentProfileName(agent({ provider: "provider-b", model: "model-y" }), profiles), "provider-b");
    assert.equal(matchAgentProfileName(agent(), []), "provider-a");
    assert.equal(matchAgentProfileName(agent(), undefined), "provider-a");
  });

  it("ignores profiles with a blank name", () => {
    assert.equal(matchAgentProfileName(agent(), [{ id: "x", name: "  ", provider: "provider-a" }]), "provider-a");
  });

  it("keeps the earlier profile on equal scores", () => {
    const tied = [
      { id: "first", name: "First", provider: "provider-a", model: "model-1" },
      { id: "second", name: "Second", provider: "provider-a", model: "model-1" },
    ];
    assert.equal(matchAgentProfile(agent(), tied)?.id, "first");
  });
});

describe("sortFleetBots", () => {
  it("orders by state, then newest update, then id", () => {
    const bots = [
      { id: "idle-new", state: "idle", updatedAt: "2026-01-03T00:00:00Z" },
      { id: "work-old", state: "working", updatedAt: "2026-01-01T00:00:00Z" },
      { id: "err", state: "error", updatedAt: "2026-01-01T00:00:00Z" },
      { id: "work-new", state: "working", updatedAt: "2026-01-02T00:00:00Z" },
      { id: "need-b", state: "needs_attention", updatedAt: "2026-01-01T00:00:00Z" },
      { id: "need-a", state: "needs_attention", updatedAt: "2026-01-01T00:00:00Z" },
      { id: "no-time", state: "working" },
    ];
    assert.deepEqual(
      sortFleetBots(bots).map((bot) => bot.id),
      ["need-a", "need-b", "err", "work-new", "work-old", "no-time", "idle-new"],
    );
  });

  it("does not mutate its input", () => {
    const bots = [
      { id: "b", state: "idle" },
      { id: "a", state: "error" },
    ];
    sortFleetBots(bots);
    assert.deepEqual(bots.map((bot) => bot.id), ["b", "a"]);
  });
});

describe("summarizeFleetCounts and topFleetState", () => {
  it("counts each state", () => {
    const bots = [{ state: "needs_attention" }, { state: "error" }, { state: "working" }, { state: "working" }, { state: "idle" }];
    assert.deepEqual(summarizeFleetCounts(bots), { total: 5, needsAttention: 1, error: 1, working: 2, idle: 1 });
    assert.equal(topFleetState(bots), "needs_attention");
    assert.equal(topFleetState([{ state: "working" }, { state: "error" }]), "error");
    assert.equal(topFleetState([]), "idle");
  });
});

describe("rollupWorkspaceBadge", () => {
  const bot = (state, pendingPermissions = []) => ({ state, pendingPermissions });

  it("returns null without agents", () => {
    assert.equal(rollupWorkspaceBadge([]), null);
  });

  it("picks the highest priority state", () => {
    assert.deepEqual(rollupWorkspaceBadge([bot("idle"), bot("needs_attention", [permission()])]), {
      state: "needs_attention",
      label: "Approval",
      tone: "warning",
      count: 1,
    });
    assert.equal(rollupWorkspaceBadge([bot("needs_attention")]).label, "Attention");
    assert.deepEqual(rollupWorkspaceBadge([bot("working"), bot("error"), bot("error")]), {
      state: "error",
      label: "Error",
      tone: "danger",
      count: 2,
    });
    assert.equal(rollupWorkspaceBadge([bot("idle"), bot("working")]).tone, "info");
    assert.deepEqual(rollupWorkspaceBadge([bot("idle")]), { state: "idle", label: "Ready", tone: "success", count: 1 });
  });
});

describe("buildFleetBots", () => {
  const profiles = [{ id: "p", name: "Implementer", provider: "provider-a", model: "model-1" }];
  const workspaces = new Map([["w1", { id: "w1", name: "feature-x", title: null, projectDisplayName: "Repo" }]]);

  it("filters, enriches and sorts entries", () => {
    const entries = [
      { agent: agent({ id: "idle" }) },
      { agent: agent({ id: "busy", status: "running", workspaceId: "w2" }), project: { projectName: "Other", workspaceName: "main", checkout: { currentBranch: "main" } } },
      { agent: agent({ id: "gone", archivedAt: "2026-01-01" }) },
      { agent: agent({ id: "bg", background: true }) },
    ];
    const bots = buildFleetBots(entries, { profiles, workspaces });
    assert.deepEqual(bots.map((b) => b.id), ["busy", "idle"]);
    const idle = bots[1];
    assert.equal(idle.profileName, "Implementer");
    assert.equal(idle.profileMatched, true);
    assert.equal(idle.workspaceLabel, "feature-x");
    assert.equal(idle.projectName, "Repo");
    assert.equal(describeLocation(idle), "Repo / feature-x");
    assert.equal(describeLocation(bots[0]), "Other / main @ main");
    assert.equal(buildFleetBots(entries, { includeBackground: true }).length, 3);
  });

  it("titles untitled agents and falls back to the provider", () => {
    const [bot] = buildFleetBots([{ agent: agent({ title: null, provider: "provider-z" }) }]);
    assert.equal(bot.title, "Untitled agent");
    assert.equal(bot.profileName, "provider-z");
    assert.equal(bot.profileMatched, false);
  });

  it("rolls badges up per workspace", () => {
    const bots = buildFleetBots([
      { agent: agent({ id: "1", workspaceId: "w1", status: "running" }) },
      { agent: agent({ id: "2", workspaceId: "w1", pendingPermissions: [permission()] }) },
      { agent: agent({ id: "3", workspaceId: "w2" }) },
      { agent: agent({ id: "4", workspaceId: undefined }) },
    ]);
    const badges = rollupByWorkspace(bots);
    assert.equal(badges.size, 2);
    assert.equal(badges.get("w1").label, "Approval");
    assert.equal(badges.get("w2").label, "Ready");
  });
});

describe("filters and sidebar selection", () => {
  const bots = buildFleetBots([
    { agent: agent({ id: "n", requiresAttention: true }) },
    { agent: agent({ id: "e", status: "error" }) },
    { agent: agent({ id: "w", status: "running" }) },
    { agent: agent({ id: "i" }) },
  ]);

  it("filters by chip", () => {
    assert.deepEqual(filterFleetBots(bots, "all").map((b) => b.id), ["n", "e", "w", "i"]);
    assert.deepEqual(filterFleetBots(bots, "needs_attention").map((b) => b.id), ["n", "e"]);
    assert.deepEqual(filterFleetBots(bots, "working").map((b) => b.id), ["w"]);
    assert.deepEqual(filterFleetBots(bots, "idle").map((b) => b.id), ["i"]);
  });

  it("limits and hides idle bots in the sidebar", () => {
    assert.deepEqual(selectSidebarBots(bots, { max: 2, hideIdle: false }).map((b) => b.id), ["n", "e"]);
    assert.deepEqual(selectSidebarBots(bots, { max: 10, hideIdle: true }).map((b) => b.id), ["n", "e", "w"]);
    assert.deepEqual(selectSidebarBots(bots, { max: 0, hideIdle: false }), []);
  });
});

describe("buildPermissionResponse", () => {
  it("allows and denies plain requests", () => {
    assert.deepEqual(buildPermissionResponse(permission(), "allow"), { behavior: "allow" });
    assert.deepEqual(buildPermissionResponse(permission(), "deny"), { behavior: "deny", message: DENY_MESSAGE });
  });

  it("selects the matching action when the request offers actions", () => {
    const request = permission({
      kind: "plan",
      actions: [
        { id: "keep", label: "Keep planning", behavior: "deny", variant: "secondary" },
        { id: "reject", label: "Reject", behavior: "deny", variant: "danger" },
        { id: "go", label: "Implement", behavior: "allow", variant: "secondary" },
        { id: "go-now", label: "Implement now", behavior: "allow", variant: "primary" },
      ],
    });
    assert.deepEqual(buildPermissionResponse(request, "allow"), { behavior: "allow", selectedActionId: "go-now" });
    assert.deepEqual(buildPermissionResponse(request, "deny"), {
      behavior: "deny",
      selectedActionId: "reject",
      message: DENY_MESSAGE,
    });
    assert.equal(permissionActionLabel(request, "allow"), "Implement now");
    assert.equal(permissionActionLabel(permission(), "deny"), "Deny");
  });

  it("falls back to the first action of the right behavior", () => {
    const request = permission({ actions: [{ id: "ok", label: "OK", behavior: "allow" }] });
    assert.deepEqual(buildPermissionResponse(request, "allow"), { behavior: "allow", selectedActionId: "ok" });
    assert.deepEqual(buildPermissionResponse(request, "deny"), { behavior: "deny", message: DENY_MESSAGE });
  });

  it("leaves questions to the agent view", () => {
    assert.equal(canRespondInline(permission()), true);
    assert.equal(canRespondInline(permission({ kind: "question" })), false);
  });
});

describe("summarizePermission", () => {
  it("reads commands, paths and titles", () => {
    assert.deepEqual(summarizePermission(permission({ input: { command: "rm -rf build" } })), {
      title: "Bash",
      description: null,
      target: "rm -rf build",
    });
    assert.equal(summarizePermission(permission({ detail: { type: "edit", filePath: "/a.ts" } })).target, "/a.ts");
    assert.equal(summarizePermission(permission({ input: { command: ["git", "push"] } })).target, "git push");
    assert.equal(summarizePermission(permission({ title: "Run tests", description: "npm test" })).title, "Run tests");
    assert.equal(summarizePermission({ id: "x", name: "", kind: "other" }).title, "Permission request");
  });

  it("truncates long targets", () => {
    const target = summarizePermission(permission({ input: { command: "x".repeat(500) } })).target;
    assert.equal(target.length, 240);
  });
});

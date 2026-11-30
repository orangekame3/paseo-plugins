import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  badgeToneFor,
  buildPermissionResponse,
  canRespondInline,
  countInboxItems,
  DENY_MESSAGE,
  describeLocation,
  describePermission,
  filterInboxItems,
  formatRelativeTime,
  isItemVisible,
  MAX_PERMISSION_INPUT_BYTES,
  permissionActionLabel,
  pruneInboxItems,
  sanitizePermission,
  selectSidebarItems,
  sidebarLabel,
  sortInboxItems,
  topUnreadKind,
  visibleInboxItems,
} from "../shared/inbox-model.ts";
import { DEFAULT_AGENT_INBOX_SETTINGS } from "../shared/settings.ts";

function item(overrides = {}) {
  return {
    id: "i1",
    kind: "completed",
    source: "turn",
    agentId: "a1",
    agentTitle: "Agent",
    provider: "provider-a",
    workspaceId: "w1",
    workspaceName: null,
    projectName: null,
    branch: null,
    background: false,
    isSubagent: false,
    title: "Turn finished",
    preview: "",
    body: "",
    turnId: null,
    requestId: null,
    permission: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    read: false,
    readAt: null,
    ...overrides,
  };
}

const ids = (items) => items.map((entry) => entry.id);

describe("sortInboxItems", () => {
  it("orders unread first, then approval > question > error > completed, then newest", () => {
    const items = [
      item({ id: "done-old", kind: "completed", updatedAt: "2026-01-01T00:00:00Z" }),
      item({ id: "done-new", kind: "completed", updatedAt: "2026-01-02T00:00:00Z" }),
      item({ id: "error", kind: "error" }),
      item({ id: "question", kind: "question" }),
      item({ id: "approval-read", kind: "approval", read: true }),
      item({ id: "approval", kind: "approval" }),
    ];
    assert.deepEqual(ids(sortInboxItems(items)), ["approval", "question", "error", "done-new", "done-old", "approval-read"]);
  });

  it("does not mutate the input", () => {
    const items = [item({ id: "b", kind: "completed" }), item({ id: "a", kind: "approval" })];
    sortInboxItems(items);
    assert.deepEqual(ids(items), ["b", "a"]);
  });
});

describe("visibility and filters", () => {
  it("hides background agents unless included", () => {
    const background = item({ background: true });
    assert.equal(isItemVisible(background, DEFAULT_AGENT_INBOX_SETTINGS), false);
    assert.equal(isItemVisible(background, { ...DEFAULT_AGENT_INBOX_SETTINGS, includeBackgroundAgents: true }), true);
  });

  it("hides subagent items by default and shows them when included", () => {
    const items = [item({ id: "parent" }), item({ id: "child", agentId: "a2", isSubagent: true, kind: "question" })];
    assert.equal(DEFAULT_AGENT_INBOX_SETTINGS.includeSubagents, false);
    assert.deepEqual(ids(visibleInboxItems(items, DEFAULT_AGENT_INBOX_SETTINGS)), ["parent"]);
    assert.deepEqual(ids(visibleInboxItems(items, { ...DEFAULT_AGENT_INBOX_SETTINGS, includeSubagents: true })), ["child", "parent"]);
  });

  it("applies the background and subagent filters independently", () => {
    const both = item({ background: true, isSubagent: true });
    const settings = { ...DEFAULT_AGENT_INBOX_SETTINGS, includeSubagents: true };
    assert.equal(isItemVisible(both, settings), false);
    assert.equal(isItemVisible(both, { ...settings, includeBackgroundAgents: true }), true);
  });

  it("does not count or list hidden subagent items in the sidebar", () => {
    const visible = visibleInboxItems([item({ id: "s", isSubagent: true, kind: "approval" }), item({ id: "c" })], DEFAULT_AGENT_INBOX_SETTINGS);
    assert.equal(countInboxItems(visible).unread, 1);
    assert.deepEqual(ids(selectSidebarItems(visible, { max: 5, show: true })), ["c"]);
  });

  it("hides disabled categories", () => {
    const settings = { ...DEFAULT_AGENT_INBOX_SETTINGS, includeCompleted: false, includeErrors: false };
    const items = [item({ id: "c" }), item({ id: "e", kind: "error" }), item({ id: "q", kind: "question" })];
    assert.deepEqual(ids(visibleInboxItems(items, settings)), ["q"]);
  });

  it("filters by read state and kind", () => {
    const items = [
      item({ id: "a", kind: "approval" }),
      item({ id: "q", kind: "question", read: true }),
      item({ id: "c", kind: "completed" }),
    ];
    assert.deepEqual(ids(filterInboxItems(items, "unread")), ["a", "c"]);
    assert.deepEqual(ids(filterInboxItems(items, "read")), ["q"]);
    assert.deepEqual(ids(filterInboxItems(items, "question")), ["q"]);
  });
});

describe("counts", () => {
  it("counts unread per kind and read totals", () => {
    const counts = countInboxItems([
      item({ kind: "approval" }),
      item({ kind: "approval" }),
      item({ kind: "question" }),
      item({ kind: "error", read: true }),
      item({ kind: "completed" }),
    ]);
    assert.deepEqual(counts, { total: 5, unread: 4, read: 1, approval: 2, question: 1, error: 0, completed: 1 });
  });

  it("finds the most urgent unread kind and its badge tone", () => {
    assert.equal(topUnreadKind([]), null);
    assert.equal(badgeToneFor([]), "muted");
    assert.equal(badgeToneFor([item({ kind: "completed" })]), "success");
    assert.equal(badgeToneFor([item({ kind: "completed" }), item({ kind: "error" })]), "danger");
    assert.equal(badgeToneFor([item({ kind: "error" }), item({ kind: "question" })]), "warning");
    assert.equal(topUnreadKind([item({ kind: "approval", read: true }), item({ kind: "error" })]), "error");
  });
});

describe("selectSidebarItems", () => {
  const items = [
    item({ id: "c", kind: "completed" }),
    item({ id: "a", kind: "approval" }),
    item({ id: "r", kind: "approval", read: true }),
    item({ id: "e", kind: "error" }),
  ];

  it("returns unread items in priority order up to max", () => {
    assert.deepEqual(ids(selectSidebarItems(items, { max: 2, show: true })), ["a", "e"]);
    assert.deepEqual(ids(selectSidebarItems(items, { max: 10, show: true })), ["a", "e", "c"]);
  });

  it("returns nothing when hidden or max is zero", () => {
    assert.deepEqual(selectSidebarItems(items, { max: 5, show: false }), []);
    assert.deepEqual(selectSidebarItems(items, { max: 0, show: true }), []);
  });
});

describe("pruneInboxItems", () => {
  it("drops the oldest read items first", () => {
    const items = [
      item({ id: "unread-old", updatedAt: "2026-01-01T00:00:00Z" }),
      item({ id: "read-old", read: true, updatedAt: "2026-01-02T00:00:00Z" }),
      item({ id: "read-new", read: true, updatedAt: "2026-01-03T00:00:00Z" }),
    ];
    assert.deepEqual(ids(pruneInboxItems(items, 2)), ["unread-old", "read-new"]);
    assert.deepEqual(ids(pruneInboxItems(items, 1)), ["unread-old"]);
    assert.equal(pruneInboxItems(items, 10).length, 3);
  });
});

describe("presentation", () => {
  it("describes the location", () => {
    assert.equal(describeLocation(item({ projectName: "repo", workspaceName: "feature", branch: "main" })), "repo / feature @ main");
    assert.equal(describeLocation(item({ projectName: "repo", workspaceName: "repo" })), "repo");
    assert.equal(describeLocation(item()), null);
  });

  it("builds short sidebar labels", () => {
    assert.equal(sidebarLabel(item({ agentTitle: "Fix bug", workspaceName: "ws" })), "Fix bug · ws");
    assert.equal(sidebarLabel(item({ agentTitle: "x".repeat(60) })).length, 40);
  });

  it("formats relative times", () => {
    const now = Date.parse("2026-01-01T12:00:00Z");
    assert.equal(formatRelativeTime("2026-01-01T11:59:50Z", now), "just now");
    assert.equal(formatRelativeTime("2026-01-01T11:55:00Z", now), "5m ago");
    assert.equal(formatRelativeTime("2026-01-01T09:00:00Z", now), "3h ago");
    assert.equal(formatRelativeTime("2025-12-30T12:00:00Z", now), "2d ago");
    assert.equal(formatRelativeTime("nonsense", now), "");
  });
});

describe("permissions", () => {
  const request = (overrides = {}) => ({ id: "p1", name: "Bash", kind: "tool", ...overrides });

  it("allows and denies without actions", () => {
    assert.deepEqual(buildPermissionResponse(request(), "allow"), { behavior: "allow" });
    assert.deepEqual(buildPermissionResponse(request(), "deny"), { behavior: "deny", message: DENY_MESSAGE });
  });

  it("selects the preferred offered action", () => {
    const actions = [
      { id: "once", label: "Allow once", behavior: "allow", variant: "secondary" },
      { id: "always", label: "Always allow", behavior: "allow", variant: "primary" },
      { id: "no", label: "Reject", behavior: "deny" },
    ];
    assert.deepEqual(buildPermissionResponse(request({ actions }), "allow"), { behavior: "allow", selectedActionId: "always" });
    assert.deepEqual(buildPermissionResponse(request({ actions }), "deny"), {
      behavior: "deny",
      selectedActionId: "no",
      message: DENY_MESSAGE,
    });
    assert.equal(permissionActionLabel(request({ actions }), "allow"), "Always allow");
    assert.equal(permissionActionLabel(request(), "deny"), "Deny");
  });

  it("answers questions in the agent view", () => {
    assert.equal(canRespondInline(request({ kind: "question" })), false);
    assert.equal(canRespondInline(request()), true);
  });

  it("sanitizes stored requests and drops large inputs", () => {
    const small = sanitizePermission(request({ input: { command: "ls" }, provider: "x", detail: { a: 1 } }));
    assert.deepEqual(small, { id: "p1", name: "Bash", kind: "tool", input: { command: "ls" } });
    const large = sanitizePermission(request({ input: { command: "x".repeat(MAX_PERMISSION_INPUT_BYTES) } }));
    assert.equal(large.input, undefined);
  });

  it("describes a request", () => {
    assert.deepEqual(describePermission(request({ input: { command: "rm -rf build" } })), { title: "Bash", detail: "rm -rf build" });
    assert.deepEqual(describePermission(request({ title: "Edit file", description: "Update config" })), {
      title: "Edit file",
      detail: "Update config",
    });
  });
});

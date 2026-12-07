import assert from "node:assert/strict";
import { describe, it } from "node:test";

const model = await import("../shared/tree-model.ts");
const {
  workspaceTreeSettings,
  DEFAULT_SETTINGS,
  SORT_ORDERS,
  HOST_MODES,
  ROLE_MODES,
  QUICK_FILTER_VALUES,
  OLDER_AFTER_DAYS_VALUES,
} = await import(
  "../shared/settings.ts"
);
const { composeUpdaters, createSettingsQueue, MAX_SAVE_ATTEMPTS } = await import("../shared/settings-queue.ts");
const {
  buildTree,
  compareWorkspaces,
  agentBadgeState,
  archiveCascadeTargets,
  archiveResultError,
  buildDescendantIndex,
  cascadeActionLabel,
  collectDescendants,
  errorDetail,
  formatBatchError,
  pinCascadeTargets,
  runBatch,
  compareStripAgents,
  includeInRoleStrip,
  inferAgentRole,
  projectAccentIndex,
  projectMonogram,
  decodeStructure,
  effectiveTimestamp,
  formatDiffStat,
  formatHierarchyBadge,
  formatRelativeTime,
  formatVisibleLabels,
  shouldShowHost,
  workspaceKindIcon,
  workspaceKindLabel,
  hostIdOfKey,
  indicatorTone,
  matchesSearch,
  MAX_INDENT_DEPTH,
  pruneKeys,
  resolveTitle,
  rollupIndicators,
  rollupSummary,
  structureGroupKeys,
  summarizeChildren,
  toggleKey,
  truncate,
  withKeys,
} = model;

/** Structure entry shorthand. */
const e = (key, parentKey = null, projectKey = "p1", extra = {}) => ({
  key,
  parentKey,
  projectKey,
  indicator: "done",
  pinned: false,
  background: false,
  ...extra,
});

const workspaceRows = (tree) => tree.rows.filter((row) => row.kind === "workspace");
const outline = (tree) =>
  tree.rows.map((row) => (row.kind === "project" ? `#${row.projectKey}` : `${"  ".repeat(row.depth)}${row.workspaceKey}`));

describe("settings", () => {
  it("has device-scoped defaults", () => {
    assert.equal(workspaceTreeSettings.scope, "device");
    assert.equal(workspaceTreeSettings.id, "workspace-tree");
    assert.equal(workspaceTreeSettings.version, 1);
    assert.deepEqual(DEFAULT_SETTINGS, {
      sortOrder: "recent",
      showBranch: true,
      showEmptyProjects: false,
      showBackgroundWorkspaces: false,
      showDefaultSidebarBadges: true,
      showDiffStat: true,
      showRelativeTime: true,
      showStatusLabel: true,
      showLabels: true,
      showWorkspaceKind: true,
      showHost: "multi",
      showRowActions: true,
      showAgentRoles: "active",
      collapsedProjectKeys: [],
      collapsedWorkspaceKeys: [],
      quickFilter: "all",
      collapseOlderAfterDays: 3,
      expandedOlderProjectKeys: [],
    });
    assert.deepEqual([...SORT_ORDERS], ["recent", "created", "name"]);
  });

  it("fills new row-detail fields into documents saved before they existed", () => {
    const old = { sortOrder: "name", showBranch: false, collapsedWorkspaceKeys: ["k"] };
    const parsed = workspaceTreeSettings.schema.parse(old);
    assert.equal(parsed.sortOrder, "name");
    assert.equal(parsed.showBranch, false);
    assert.deepEqual(parsed.collapsedWorkspaceKeys, ["k"]);
    assert.equal(parsed.showDiffStat, true);
    assert.equal(parsed.showHost, "multi");
    assert.equal(parsed.showRowActions, true);
    assert.deepEqual([...HOST_MODES], ["multi", "always", "never"]);
    assert.equal(workspaceTreeSettings.schema.safeParse({ showHost: "sometimes" }).success, false);
  });

  it("validates the agent role mode", () => {
    assert.deepEqual([...ROLE_MODES], ["active", "all", "never"]);
    assert.equal(workspaceTreeSettings.schema.parse({}).showAgentRoles, "active");
    assert.equal(workspaceTreeSettings.schema.parse({ showAgentRoles: "all" }).showAgentRoles, "all");
    assert.equal(workspaceTreeSettings.schema.safeParse({ showAgentRoles: "some" }).success, false);
  });

  it("validates the quick filter and older threshold, defaulting older documents", () => {
    const parsed = workspaceTreeSettings.schema.parse({ sortOrder: "name" });
    assert.equal(parsed.quickFilter, "all");
    assert.equal(parsed.collapseOlderAfterDays, 3);
    assert.deepEqual(parsed.expandedOlderProjectKeys, []);
    assert.deepEqual([...QUICK_FILTER_VALUES], [...model.QUICK_FILTERS]);
    assert.deepEqual([...OLDER_AFTER_DAYS_VALUES], [...model.OLDER_AFTER_DAYS]);
    for (const days of [0, 1, 3, 7]) {
      assert.equal(workspaceTreeSettings.schema.parse({ collapseOlderAfterDays: days }).collapseOlderAfterDays, days);
    }
    assert.equal(workspaceTreeSettings.schema.safeParse({ collapseOlderAfterDays: 2 }).success, false);
    assert.equal(workspaceTreeSettings.schema.safeParse({ quickFilter: "pinned" }).success, false);
    assert.equal(workspaceTreeSettings.schema.parse({ quickFilter: "worktrees" }).quickFilter, "worktrees");
  });

  it("rejects an unknown sort order", () => {
    assert.equal(workspaceTreeSettings.schema.safeParse({ sortOrder: "random" }).success, false);
  });
});

describe("text helpers", () => {
  it("resolves titles with fallbacks", () => {
    assert.equal(resolveTitle("  Fix bug ", "ws-1"), "Fix bug");
    assert.equal(resolveTitle(null, "ws-1"), "ws-1");
    assert.equal(resolveTitle("   ", ""), "Untitled");
  });

  it("truncates by characters with an ellipsis", () => {
    assert.equal(truncate("short", 10), "short");
    assert.equal(truncate("abcdefghij", 5), "abcd…");
    assert.equal(truncate("日本語のタイトル", 4), "日本語…");
    assert.equal(truncate("abc", 1), "…");
    assert.equal(truncate("abc", 0), "");
    assert.equal(truncate("abc d", 5), "abc d");
    assert.equal(truncate("abc defg", 5), "abc…");
  });
});

describe("row details", () => {
  const NOW = Date.parse("2026-11-30T12:00:00Z");
  const ago = (ms) => new Date(NOW - ms).toISOString();
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  it("picks the effective timestamp", () => {
    assert.equal(effectiveTimestamp({ lastPromptAt: "p", statusEnteredAt: "s", createdAt: "c" }), "p");
    assert.equal(effectiveTimestamp({ lastPromptAt: null, statusEnteredAt: "s", createdAt: "c" }), "s");
    assert.equal(effectiveTimestamp({ lastPromptAt: null, statusEnteredAt: null, createdAt: "c" }), "c");
    assert.equal(effectiveTimestamp({ lastPromptAt: null, statusEnteredAt: null, createdAt: null }), null);
  });

  it("formats relative time compactly", () => {
    assert.equal(formatRelativeTime(ago(0), NOW), "now");
    assert.equal(formatRelativeTime(ago(59 * 1000), NOW), "now");
    assert.equal(formatRelativeTime(ago(MIN), NOW), "1m");
    assert.equal(formatRelativeTime(ago(59 * MIN), NOW), "59m");
    assert.equal(formatRelativeTime(ago(HOUR), NOW), "1h");
    assert.equal(formatRelativeTime(ago(23 * HOUR + 59 * MIN), NOW), "23h");
    assert.equal(formatRelativeTime(ago(DAY), NOW), "1d");
    assert.equal(formatRelativeTime(ago(29 * DAY), NOW), "29d");
    assert.equal(formatRelativeTime(ago(30 * DAY), NOW), "1mo");
    assert.equal(formatRelativeTime(ago(364 * DAY), NOW), "12mo");
    assert.equal(formatRelativeTime(ago(365 * DAY), NOW), "1y");
    assert.equal(formatRelativeTime(ago(800 * DAY), NOW), "2y");
  });

  it("handles missing, invalid, and future times", () => {
    assert.equal(formatRelativeTime(null, NOW), null);
    assert.equal(formatRelativeTime("", NOW), null);
    assert.equal(formatRelativeTime("not a date", NOW), null);
    assert.equal(formatRelativeTime(ago(-5 * MIN), NOW), "now");
    assert.equal(typeof formatRelativeTime(new Date().toISOString()), "string");
  });

  it("formats diff stats", () => {
    assert.equal(formatDiffStat(null), null);
    assert.equal(formatDiffStat({ additions: 0, deletions: 0 }), null);
    assert.deepEqual(formatDiffStat({ additions: 12, deletions: 3 }), { additions: "+12", deletions: "-3" });
    assert.deepEqual(formatDiffStat({ additions: 5, deletions: 0 }), { additions: "+5", deletions: null });
    assert.deepEqual(formatDiffStat({ additions: 0, deletions: 7 }), { additions: null, deletions: "-7" });
  });

  it("maps workspace kinds to icons and labels", () => {
    assert.equal(workspaceKindIcon("worktree"), "GitBranch");
    assert.equal(workspaceKindIcon("local_checkout"), "FolderGit2");
    assert.equal(workspaceKindIcon("checkout"), "FolderGit2");
    assert.equal(workspaceKindIcon("directory"), "Folder");
    assert.equal(workspaceKindLabel("worktree"), "worktree");
    assert.equal(workspaceKindLabel("checkout"), "local");
    assert.equal(workspaceKindLabel("directory"), "dir");
  });

  it("limits visible labels", () => {
    assert.deepEqual(formatVisibleLabels([]), { visible: [], overflow: 0 });
    assert.deepEqual(formatVisibleLabels(["a", "b"]), { visible: ["a", "b"], overflow: 0 });
    assert.deepEqual(formatVisibleLabels(["a", "b", "c", "d"]), { visible: ["a", "b"], overflow: 2 });
    assert.deepEqual(formatVisibleLabels(["a", "b", "c"], 1), { visible: ["a"], overflow: 2 });
    assert.deepEqual(formatVisibleLabels([" a ", "", "b"], 5), { visible: ["a", "b"], overflow: 0 });
    assert.deepEqual(formatVisibleLabels(["a"], 0), { visible: [], overflow: 1 });
  });

  it("reads failures from archive results", () => {
    assert.equal(archiveResultError({ archivedAt: "2026-11-30T00:00:00Z", error: null }), null);
    assert.equal(archiveResultError({ archivedAt: null, error: "  Worktree has uncommitted changes " }), "Worktree has uncommitted changes");
    assert.equal(archiveResultError({ archivedAt: null, error: "   " }), null);
    assert.equal(archiveResultError(null), null);
    assert.equal(archiveResultError(undefined), null);
  });

  it("builds project monograms", () => {
    assert.equal(projectMonogram("paseo-plugins"), "PP");
    assert.equal(projectMonogram("qdash"), "QD");
    assert.equal(projectMonogram("oqtopus-team/qdash"), "QD");
    assert.equal(projectMonogram("/Users/me/src/dotfiles/"), "DO");
    assert.equal(projectMonogram("paseoPlugins"), "PP");
    assert.equal(projectMonogram("my_cool_repo"), "MC");
    assert.equal(projectMonogram("hello world"), "HW");
    assert.equal(projectMonogram("x"), "X");
    assert.equal(projectMonogram("  "), "?");
    assert.equal(projectMonogram("---"), "?");
    assert.equal(projectMonogram("日本語"), "日本");
  });

  it("picks a stable palette slot per project", () => {
    const key = JSON.stringify(["host-1", "project-1"]);
    assert.equal(projectAccentIndex(key, 8), projectAccentIndex(key, 8));
    for (const sample of ["", "a", "b", key, "paseo-plugins", "dotfiles"]) {
      const index = projectAccentIndex(sample, 6);
      assert.ok(Number.isInteger(index) && index >= 0 && index < 6, `${sample} -> ${index}`);
    }
    const spread = new Set(Array.from({ length: 64 }, (_, i) => projectAccentIndex(`project-${i}`, 8)));
    assert.ok(spread.size >= 6, "keys spread across the palette");
    assert.equal(projectAccentIndex("a", 0), 0);
    assert.equal(projectAccentIndex("a", -3), 0);
    assert.equal(projectAccentIndex("a", 1), 0);
  });

  it("decides when to show hosts", () => {
    assert.equal(shouldShowHost("multi", 1), false);
    assert.equal(shouldShowHost("multi", 2), true);
    assert.equal(shouldShowHost("always", 1), true);
    assert.equal(shouldShowHost("always", 0), true);
    assert.equal(shouldShowHost("never", 5), false);
  });
});

describe("agent roles", () => {
  const agent = (extra = {}) => ({ provider: "claude", model: null, title: null, ...extra });

  it("prefers an explicit role label", () => {
    assert.equal(inferAgentRole(agent({ model: "claude-opus-5-5", labels: { role: "Designer" } })), "Designer");
    assert.equal(inferAgentRole(agent({ model: "claude-opus-5-5", labels: { role: "  " } })), "Implementer");
  });

  it("maps the team's models to roles", () => {
    assert.equal(inferAgentRole(agent({ provider: "antigravity", model: "gemini-4-neon" })), "Orchestrator");
    assert.equal(inferAgentRole(agent({ provider: "antigravity", model: null })), "Orchestrator");
    assert.equal(inferAgentRole(agent({ model: "claude-opus-5-5" })), "Implementer");
    assert.equal(inferAgentRole(agent({ provider: "codex", model: "gpt-6-astra" })), "Reviewer");
    assert.equal(inferAgentRole(agent({ provider: "codex", model: "gpt-6.1-sol" })), "Git Ops");
    assert.equal(inferAgentRole(agent({ provider: "codex", model: "GPT-6.1-SOL" })), "Git Ops");
  });

  it("maps titles to roles", () => {
    assert.equal(inferAgentRole(agent({ title: "Implement workspace tree" })), "Implementer");
    assert.equal(inferAgentRole(agent({ title: "Review the plugin" })), "Reviewer");
    assert.equal(inferAgentRole(agent({ title: "QA pass" })), "Reviewer");
    assert.equal(inferAgentRole(agent({ title: "Git Ops: commit" })), "Git Ops");
    assert.equal(inferAgentRole(agent({ title: "gitops" })), "Git Ops");
    assert.equal(inferAgentRole(agent({ title: "Reviewing… no", provider: "pi" })), "Pi");
  });

  it("does not find short role words inside other words", () => {
    assert.equal(inferAgentRole(agent({ provider: "codex", model: "console-model" })), "Codex");
    assert.equal(inferAgentRole(agent({ title: "Quality review" })), "Claude");
  });

  it("falls back to the provider name", () => {
    assert.equal(inferAgentRole(agent()), "Claude");
    assert.equal(inferAgentRole(agent({ provider: "codex" })), "Codex");
    assert.equal(inferAgentRole(agent({ provider: "opencode" })), "OpenCode");
    assert.equal(inferAgentRole(agent({ provider: "pi" })), "Pi");
    assert.equal(inferAgentRole(agent({ provider: "aider" })), "Aider");
    assert.equal(inferAgentRole(agent({ provider: "" })), "Agent");
  });

  it("derives the badge state", () => {
    const state = (status, attentionReason = null) =>
      agentBadgeState({ status, requiresAttention: attentionReason !== null, attentionReason });
    assert.deepEqual(state("idle", "permission"), { kind: "permission", label: "Approval" });
    assert.deepEqual(state("running", "permission"), { kind: "permission", label: "Approval" });
    assert.deepEqual(state("error"), { kind: "error", label: "Error" });
    assert.deepEqual(state("idle", "error"), { kind: "error", label: "Error" });
    assert.deepEqual(state("running"), { kind: "running", label: null });
    assert.deepEqual(state("initializing"), { kind: "running", label: null });
    assert.deepEqual(state("idle"), { kind: "idle", label: null });
    assert.deepEqual(state("idle", "finished"), { kind: "idle", label: null });
  });

  const strip = (status, extra = {}) => ({
    status,
    requiresAttention: false,
    attentionReason: null,
    background: false,
    lastActivityAt: "2026-11-30T10:00:00Z",
    workspace: { key: "ws" },
    ...extra,
  });

  it("filters agents for each role mode", () => {
    assert.equal(includeInRoleStrip(strip("running"), "ws", "active"), true);
    assert.equal(includeInRoleStrip(strip("idle"), "ws", "active"), false);
    assert.equal(includeInRoleStrip(strip("idle", { attentionReason: "permission" }), "ws", "active"), true);
    assert.equal(includeInRoleStrip(strip("idle"), "ws", "all"), true);
    assert.equal(includeInRoleStrip(strip("closed"), "ws", "all"), false);
    assert.equal(includeInRoleStrip(strip("running", { background: true }), "ws", "all"), false);
    assert.equal(includeInRoleStrip(strip("running"), "other", "all"), false);
    assert.equal(includeInRoleStrip(strip("running"), "ws", "never"), false);
  });

  it("orders approval, error, running, idle, then newest activity", () => {
    const list = [
      strip("idle", { id: "idle-new", lastActivityAt: "2026-11-30T12:00:00Z" }),
      strip("running", { id: "run-old", lastActivityAt: "2026-11-30T08:00:00Z" }),
      strip("running", { id: "run-new", lastActivityAt: "2026-11-30T11:00:00Z" }),
      strip("error", { id: "err" }),
      strip("idle", { id: "perm", attentionReason: "permission" }),
      strip("idle", { id: "idle-old", lastActivityAt: "2026-11-29T12:00:00Z" }),
    ];
    assert.deepEqual(
      [...list].sort(compareStripAgents).map((item) => item.id),
      ["perm", "err", "run-new", "run-old", "idle-new", "idle-old"],
    );
  });
});

describe("indicators", () => {
  it("rolls up by priority and ignores done", () => {
    const rollup = rollupIndicators(["done", "running", "needs_input", "running"]);
    assert.equal(rollup.top, "needs_input");
    assert.equal(rollup.counts.running, 2);
    assert.equal(rollup.counts.done, 1);
    assert.equal(rollupIndicators(["done", "done"]).top, null);
    assert.equal(rollupIndicators(["attention", "failed", "needs_input"]).top, "failed");
    assert.equal(rollupIndicators(["running", "attention"]).top, "attention");
  });

  it("maps tones danger > warning > info > muted", () => {
    assert.equal(indicatorTone("failed"), "danger");
    assert.equal(indicatorTone("needs_input"), "warning");
    assert.equal(indicatorTone("attention"), "warning");
    assert.equal(indicatorTone("running"), "info");
    assert.equal(indicatorTone("done"), "muted");
    assert.equal(indicatorTone(null), "muted");
  });

  it("summarizes the top indicator", () => {
    assert.equal(rollupSummary(rollupIndicators(["needs_input", "running"])), "1 input");
    assert.equal(rollupSummary(rollupIndicators(["running", "running"])), "2 running");
    assert.equal(rollupSummary(rollupIndicators(["done"])), null);
  });
});

describe("compareWorkspaces", () => {
  const w = (id, title, createdAt, lastPromptAt = null) => ({ id, title, name: id, createdAt, lastPromptAt });
  const a = w("a", "Alpha", "2026-01-01T00:00:00Z", "2026-03-01T00:00:00Z");
  const b = w("b", "beta", "2026-02-01T00:00:00Z");
  const c = w("c", null, null);
  const sorted = (order, list) => [...list].sort(compareWorkspaces(order)).map((item) => item.id);

  it("orders recent by latest prompt or creation", () => {
    assert.deepEqual(sorted("recent", [c, b, a]), ["a", "b", "c"]);
  });

  it("orders created newest first with missing dates last", () => {
    assert.deepEqual(sorted("created", [a, c, b]), ["b", "a", "c"]);
  });

  it("orders by name case-insensitively and numerically", () => {
    const n2 = w("n2", "task 2", null);
    const n10 = w("n10", "task 10", null);
    assert.deepEqual(sorted("name", [b, n10, a, n2]), ["a", "b", "n2", "n10"]);
  });

  it("falls back to name for ties", () => {
    const x = w("x", "Zed", "2026-01-01T00:00:00Z");
    const y = w("y", "Ann", "2026-01-01T00:00:00Z");
    assert.deepEqual(sorted("created", [x, y]), ["y", "x"]);
  });
});

describe("matchesSearch", () => {
  const ws = { title: "Fix login", name: "ws-42", branch: "feat/auth-flow", projectDisplayName: "dotfiles" };
  it("matches every token across fields", () => {
    assert.equal(matchesSearch(ws, ""), true);
    assert.equal(matchesSearch(ws, "LOGIN"), true);
    assert.equal(matchesSearch(ws, "auth dot"), true);
    assert.equal(matchesSearch(ws, "ws-42"), true);
    assert.equal(matchesSearch(ws, "login missing"), false);
    assert.equal(matchesSearch({ ...ws, title: null, branch: null }, "auth"), false);
  });
});

describe("collapse keys", () => {
  it("toggles, adds, and prunes", () => {
    assert.deepEqual(toggleKey(["a"], "b"), ["a", "b"]);
    assert.deepEqual(toggleKey(["a", "b"], "a"), ["b"]);
    assert.deepEqual(withKeys(["a"], ["a", "b"]).sort(), ["a", "b"]);
  });
});

describe("hostIdOfKey", () => {
  it("reads the host of Paseo ref keys", () => {
    assert.equal(hostIdOfKey(JSON.stringify(["srv-1", "ws-9"])), "srv-1");
    assert.equal(hostIdOfKey(JSON.stringify(["srv:with:colons", "x"])), "srv:with:colons");
  });

  it("returns null for anything else", () => {
    assert.equal(hostIdOfKey("plain-key"), null);
    assert.equal(hostIdOfKey("[not json"), null);
    assert.equal(hostIdOfKey(JSON.stringify([1, "x"])), null);
    assert.equal(hostIdOfKey(JSON.stringify(["only-one"])), null);
  });
});

describe("pruneKeys", () => {
  const k = (host, id) => JSON.stringify([host, id]);

  it("prunes deleted keys on online hosts that have loaded", () => {
    const live = new Set([k("on", "a")]);
    assert.deepEqual(pruneKeys([k("on", "a"), k("on", "deleted")], live, new Set(["on"])), [k("on", "a")]);
  });

  it("preserves keys of offline, connecting, or errored hosts", () => {
    const live = new Set([k("on", "a")]);
    const keys = [k("off", "x"), k("connecting", "y"), k("err", "z"), k("on", "gone")];
    assert.deepEqual(pruneKeys(keys, live, ["on"]), [k("off", "x"), k("connecting", "y"), k("err", "z")]);
  });

  it("preserves keys of an online host that has not delivered entities yet", () => {
    const keys = [k("on", "x"), k("loaded", "gone")];
    const live = new Set([k("loaded", "a")]);
    assert.deepEqual(pruneKeys(keys, live, new Set(["on", "loaded"])), [k("on", "x")]);
    assert.deepEqual(pruneKeys(keys, new Set(), new Set(["on", "loaded"])), keys);
  });

  it("preserves keys without a recognizable host", () => {
    assert.deepEqual(pruneKeys(["legacy"], new Set([k("on", "a")]), ["on"]), ["legacy"]);
  });
});

describe("settings queue", () => {
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  /** A store with revision checks, like useSettings. `observe` plays the role of a render. */
  function fakeStore(initial, { reject = false } = {}) {
    let values = initial;
    let revision = 0;
    const saves = [];
    const store = {
      saves,
      reloads: 0,
      get values() {
        return values;
      },
      snapshot() {
        return { values, revision: String(revision), save: store.save, reload: store.reload };
      },
      async save(next, from) {
        saves.push({ next, from });
        if (reject || from !== String(revision)) return false;
        values = next;
        revision += 1;
        return true;
      },
      async reload() {
        store.reloads += 1;
      },
      externalWrite(change) {
        values = change(values);
        revision += 1;
      },
    };
    return store;
  }

  const toggle = (key) => (current) => ({ ...current, keys: toggleKey(current.keys, key) });
  const setFlag = (flag) => (current) => ({ ...current, flag });

  it("composes updaters in order", () => {
    assert.deepEqual(composeUpdaters({ keys: [] }, [toggle("a"), toggle("b"), toggle("a")]), { keys: ["b"] });
    assert.deepEqual(composeUpdaters({ n: 1 }, []), { n: 1 });
  });

  it("waits for a snapshot before saving", async () => {
    const store = fakeStore({ keys: [] });
    const queue = createSettingsQueue();
    queue.enqueue(toggle("a"));
    assert.deepEqual(queue.view({ keys: [] }), { keys: ["a"] });
    await tick();
    assert.equal(store.saves.length, 0);
    queue.observe(store.snapshot());
    await tick();
    assert.deepEqual(store.values, { keys: ["a"] });
  });

  it("saves the next batch against the new revision and onto the new values", async () => {
    const store = fakeStore({ keys: [], flag: false });
    const queue = createSettingsQueue();
    queue.observe(store.snapshot());
    queue.enqueue(toggle("a"));
    queue.enqueue(toggle("b")); // still in flight: queued
    await tick();
    assert.equal(store.saves.length, 1);
    assert.deepEqual(queue.view(store.values), { keys: ["a", "b"], flag: false });
    // Another writer (the settings screen) changes a field before this client re-renders.
    store.externalWrite(setFlag(true));
    queue.observe(store.snapshot());
    await tick();
    assert.equal(store.saves.length, 2);
    assert.equal(store.saves[1].from, "2");
    assert.deepEqual(store.values, { keys: ["a", "b"], flag: true });
    queue.observe(store.snapshot());
    assert.equal(queue.pendingCount(), 0);
    assert.deepEqual(queue.view({}), { keys: ["a", "b"], flag: true });
  });

  it("re-applies updaters onto fresh values after a conflict", async () => {
    const store = fakeStore({ keys: ["x"], flag: false });
    const queue = createSettingsQueue();
    queue.observe(store.snapshot()); // revision 0
    store.externalWrite(setFlag(true)); // store moves to 1; this client has not seen it
    queue.enqueue(toggle("a"));
    await tick();
    assert.equal(store.saves[0].from, "0");
    assert.equal(store.reloads, 1);
    assert.deepEqual(store.values, { keys: ["x"], flag: true }, "stale document must not overwrite");
    queue.observe(store.snapshot()); // the reload re-renders with revision 1
    await tick();
    assert.deepEqual(store.values, { keys: ["x", "a"], flag: true });
    assert.equal(store.saves.length, 2);
  });

  it("keeps queued updates across an unmount and drains them on the next snapshot", async () => {
    const store = fakeStore({ keys: [] });
    const queue = createSettingsQueue();
    queue.observe(store.snapshot());
    queue.enqueue(toggle("a"));
    queue.enqueue(toggle("b"));
    await tick();
    // The component unmounted: nothing observes the new revision for a while.
    await tick();
    assert.equal(store.saves.length, 1);
    assert.equal(queue.pendingCount(), 2);
    queue.observe(store.snapshot()); // any instance mounts again
    await tick();
    assert.deepEqual(store.values, { keys: ["a", "b"] });
  });

  it("drains immediately when the new revision was observed before the save settled", async () => {
    const store = fakeStore({ keys: [] });
    const queue = createSettingsQueue();
    queue.observe(store.snapshot());
    const originalSave = store.save;
    let release;
    store.save = (next, from) =>
      new Promise((resolve) => {
        release = async () => resolve(await originalSave(next, from));
      });
    queue.observe(store.snapshot());
    queue.enqueue(toggle("a"));
    queue.enqueue(toggle("b"));
    store.save = originalSave;
    await release();
    queue.observe(store.snapshot()); // render with revision 1 lands while the promise is resolving
    await tick();
    await tick();
    assert.deepEqual(store.values, { keys: ["a", "b"] });
  });

  it("never applies a saved toggle twice in the view", async () => {
    const store = fakeStore({ keys: [] });
    const queue = createSettingsQueue();
    queue.observe(store.snapshot());
    queue.enqueue(toggle("a"));
    await tick();
    assert.deepEqual(queue.view({ keys: [] }), { keys: ["a"] }, "unconfirmed save stays visible");
    queue.observe(store.snapshot());
    assert.deepEqual(queue.view({ keys: [] }), { keys: ["a"] });
  });

  it("drops a batch after repeated rejections without stalling", async () => {
    const store = fakeStore({ keys: [] }, { reject: true });
    const dropped = [];
    const queue = createSettingsQueue({ onDrop: (error) => dropped.push(error), schedule: (run) => setImmediate(run) });
    queue.observe(store.snapshot());
    queue.enqueue(toggle("a"));
    for (let i = 0; i < MAX_SAVE_ATTEMPTS * 4; i += 1) await tick();
    assert.equal(store.saves.length, MAX_SAVE_ATTEMPTS);
    assert.equal(dropped.length, 1);
    assert.equal(queue.pendingCount(), 0);
  });

  it("notifies subscribers on changes", () => {
    const queue = createSettingsQueue();
    let calls = 0;
    const unsubscribe = queue.subscribe(() => (calls += 1));
    const before = queue.version();
    queue.enqueue(toggle("a"));
    assert.ok(calls >= 1);
    assert.notEqual(queue.version(), before);
    unsubscribe();
  });
});

describe("structure encoding", () => {
  const snapshot = (key, extra = {}) => ({
    ref: { key },
    project: { key: "proj-1" },
    projectDisplayName: "Paseo plugins",
    parentWorkspace: null,
    indicator: "done",
    pinnedAt: null,
    background: false,
    ...extra,
  });

  it("round-trips through grouped query results", () => {
    const list = [
      snapshot("root", { pinnedAt: "2026-01-01" }),
      snapshot("child", { parentWorkspace: { key: "root" }, indicator: "running" }),
      snapshot("helper", { parentWorkspace: { key: "root" }, background: true, indicator: "weird" }),
      snapshot("other", { project: { key: "proj-2" }, projectDisplayName: "dotfiles" }),
    ];
    // Emulate the SDK projection: groups keyed in first-seen order, items in input order.
    const groups = new Map();
    for (const item of list) {
      for (const value of structureGroupKeys(item)) {
        const descriptor = typeof value === "string" ? { key: value } : value;
        if (!groups.has(descriptor.key)) groups.set(descriptor.key, { key: descriptor.key, title: descriptor.title ?? null, items: [] });
        groups.get(descriptor.key).items.push(item.ref);
      }
    }
    const structure = decodeStructure([...groups.values()]);
    assert.deepEqual(
      structure.entries.map((entry) => [entry.key, entry.parentKey, entry.projectKey, entry.indicator, entry.pinned, entry.background]),
      [
        ["root", null, "proj-1", "done", true, false],
        ["child", "root", "proj-1", "running", false, false],
        ["helper", "root", "proj-1", "done", false, true],
        ["other", null, "proj-2", "done", false, false],
      ],
    );
    assert.equal(structure.projectTitles.get("proj-2"), "dotfiles");
    assert.equal(structure.refs.get("child").key, "child");
  });

  it("carries the workspace kind and activity time", () => {
    const list = [
      snapshot("wt", { kind: "worktree", lastPromptAt: "2026-02-01T00:00:00Z", createdAt: "2026-01-01T00:00:00Z" }),
      snapshot("dir", { kind: "directory", statusEnteredAt: "2026-01-05T00:00:00Z" }),
      snapshot("bare"),
    ];
    const groups = new Map();
    for (const item of list) {
      for (const value of structureGroupKeys(item)) {
        const descriptor = typeof value === "string" ? { key: value } : value;
        if (!groups.has(descriptor.key)) groups.set(descriptor.key, { key: descriptor.key, title: descriptor.title ?? null, items: [] });
        groups.get(descriptor.key).items.push(item.ref);
      }
    }
    const structure = decodeStructure([...groups.values()]);
    assert.deepEqual(
      structure.entries.map((entry) => [entry.key, entry.kind, entry.activityAt]),
      [
        ["wt", "worktree", "2026-02-01T00:00:00Z"],
        ["dir", "directory", "2026-01-05T00:00:00Z"],
        ["bare", null, null],
      ],
    );
  });

  it("keeps keys that contain the prefix separator", () => {
    const structure = decodeStructure([
      { key: "all", title: null, items: [{ key: "h:1" }, { key: "h:2" }] },
      { key: "parent:h:1", title: null, items: [{ key: "h:2" }] },
      { key: "project:host:p", title: "P", items: [{ key: "h:1" }, { key: "h:2" }] },
    ]);
    assert.equal(structure.entries[1].parentKey, "h:1");
    assert.equal(structure.entries[1].projectKey, "host:p");
  });

  it("returns nothing for no groups", () => {
    assert.deepEqual(decodeStructure([]).entries, []);
  });
});

describe("buildTree", () => {
  it("nests children recursively under parents within projects", () => {
    const tree = buildTree([e("a"), e("a1", "a"), e("a1x", "a1"), e("b"), e("c", null, "p2")]);
    assert.deepEqual(outline(tree), ["#p1", "a", "  a1", "    a1x", "b", "#p2", "c"]);
    const a = workspaceRows(tree).find((row) => row.workspaceKey === "a");
    assert.equal(a.childCount, 1);
    assert.equal(a.descendantCount, 2);
    const project = tree.rows[0];
    assert.equal(project.rootCount, 2);
    assert.equal(project.totalCount, 4);
    assert.deepEqual([...tree.parentKeys].sort(), ["a", "a1"]);
    assert.equal(tree.total, 5);
  });

  it("keeps cross-project children under their parent with a project flag", () => {
    const tree = buildTree([e("parent", null, "plugins"), e("child", "parent", "dotfiles")]);
    assert.deepEqual(outline(tree), ["#plugins", "parent", "  child"]);
    const child = workspaceRows(tree).find((row) => row.workspaceKey === "child");
    assert.equal(child.crossProject, true);
    assert.equal(workspaceRows(tree)[0].crossProject, false);
    assert.deepEqual(tree.projectKeys, ["plugins"]);
  });

  it("promotes children of archived parents to roots in their own project", () => {
    const tree = buildTree([e("orphan", "gone", "p2"), e("x")]);
    assert.deepEqual(outline(tree), ["#p2", "orphan", "#p1", "x"]);
    assert.equal(workspaceRows(tree)[0].detached, "archived");
    assert.equal(workspaceRows(tree)[1].detached, null);
  });

  it("hides background workspaces and marks their children as hidden-parent roots", () => {
    const entries = [e("bg", null, "p1", { background: true }), e("kid", "bg")];
    const hidden = buildTree(entries);
    assert.deepEqual(outline(hidden), ["#p1", "kid"]);
    assert.equal(workspaceRows(hidden)[0].detached, "hidden");
    const shown = buildTree(entries, { showBackground: true });
    assert.deepEqual(outline(shown), ["#p1", "bg", "  kid"]);
  });

  it("survives parent cycles and self-parents", () => {
    const tree = buildTree([e("a", "b"), e("b", "a"), e("self", "self"), e("c", "a")]);
    const keys = workspaceRows(tree).map((row) => row.workspaceKey);
    assert.deepEqual([...keys].sort(), ["a", "b", "c", "self"]);
    assert.equal(new Set(keys).size, keys.length);
    assert.deepEqual(outline(tree), ["#p1", "a", "  b", "  c", "self"]);
  });

  it("caps the visual indent but keeps logical depth", () => {
    const chain = [e("d0")];
    for (let i = 1; i <= 7; i += 1) chain.push(e(`d${i}`, `d${i - 1}`));
    const rows = workspaceRows(buildTree(chain));
    assert.equal(rows.at(-1).depth, 7);
    assert.equal(rows.at(-1).indent, MAX_INDENT_DEPTH);
  });

  it("collapses parents with a rollup and active indicator", () => {
    const entries = [
      e("root"),
      e("k1", "root", "p1", { indicator: "running" }),
      e("k2", "root", "p1", { indicator: "needs_input" }),
      e("k2a", "k2", "p1", { indicator: "failed" }),
    ];
    const tree = buildTree(entries, { collapsedWorkspaceKeys: ["root"], activeKey: "k2a" });
    assert.deepEqual(outline(tree), ["#p1", "root"]);
    const root = workspaceRows(tree)[0];
    assert.equal(root.collapsed, true);
    assert.equal(root.descendantCount, 3);
    assert.equal(root.rollup.top, "failed");
    assert.equal(root.containsActive, true);
    const open = workspaceRows(buildTree(entries, { activeKey: "k2a" }))[0];
    assert.equal(open.containsActive, false);
  });

  it("ignores collapse keys for workspaces without children", () => {
    const tree = buildTree([e("leaf")], { collapsedWorkspaceKeys: ["leaf"] });
    assert.equal(workspaceRows(tree)[0].collapsed, false);
  });

  it("collapses projects and flags the active workspace inside", () => {
    const tree = buildTree([e("a"), e("b", null, "p2")], { collapsedProjectKeys: ["p1"], activeKey: "a" });
    assert.deepEqual(outline(tree), ["#p1", "#p2", "b"]);
    assert.equal(tree.rows[0].collapsed, true);
    assert.equal(tree.rows[0].containsActive, true);
  });

  it("lists pinned workspaces while keeping them in the tree", () => {
    const tree = buildTree([e("a"), e("a1", "a", "p1", { pinned: true })]);
    assert.deepEqual(tree.pinned, ["a1"]);
    assert.deepEqual(outline(tree), ["#p1", "a", "  a1"]);
  });

  it("orders projects by name only for the name sort", () => {
    const entries = [e("z", null, "pz"), e("a", null, "pa")];
    const titles = new Map([
      ["pz", "Zulu"],
      ["pa", "alpha"],
    ]);
    assert.deepEqual(buildTree(entries, { projectTitles: titles }).projectKeys, ["pz", "pa"]);
    assert.deepEqual(buildTree(entries, { projectTitles: titles, sortOrder: "name" }).projectKeys, ["pa", "pz"]);
    assert.equal(buildTree(entries, { projectTitles: titles }).rows[0].title, "Zulu");
  });

  it("appends empty projects after filled ones", () => {
    const tree = buildTree([e("a")], {
      extraProjects: [
        { key: "p1", title: "One" },
        { key: "empty-b", title: "Bravo" },
        { key: "empty-a", title: "Alpha" },
      ],
    });
    assert.deepEqual(tree.projectKeys, ["p1", "empty-a", "empty-b"]);
    const empty = tree.rows.find((row) => row.kind === "project" && row.projectKey === "empty-a");
    assert.equal(empty.title, "Alpha");
    assert.equal(empty.totalCount, 0);
  });

  it("returns no rows for no workspaces", () => {
    const tree = buildTree([]);
    assert.deepEqual(tree.rows, []);
    assert.deepEqual(tree.pinned, []);
  });
});

describe("cascading row actions", () => {
  const keys = (entries) => entries.map((entry) => entry.key);
  // root ─┬─ a ─┬─ a1 ─ a1x
  //       │     └─ a2
  //       └─ b
  const family = [
    e("root"),
    e("a", "root"),
    e("a1", "a"),
    e("a1x", "a1"),
    e("a2", "a"),
    e("b", "root"),
    e("other"),
  ];

  it("collects every descendant in post-order", () => {
    assert.deepEqual(keys(collectDescendants(family, "root")), ["a1x", "a1", "a2", "a", "b"]);
    assert.deepEqual(keys(collectDescendants(family, "a")), ["a1x", "a1", "a2"]);
    assert.deepEqual(collectDescendants(family, "b"), []);
    assert.deepEqual(collectDescendants(family, "missing"), []);
  });

  it("archives children before their parent and the target last", () => {
    const targets = archiveCascadeTargets("root", keys(collectDescendants(family, "root")));
    assert.deepEqual(targets, ["a1x", "a1", "a2", "a", "b", "root"]);
    const position = new Map(targets.map((key, index) => [key, index]));
    for (const entry of family) {
      if (entry.parentKey !== null && position.has(entry.key)) {
        assert.ok(position.get(entry.key) < position.get(entry.parentKey), `${entry.key} before ${entry.parentKey}`);
      }
    }
    assert.deepEqual(archiveCascadeTargets("leaf", []), ["leaf"]);
  });

  it("follows entry order regardless of quick filter or collapse state", () => {
    const entries = [e("p"), e("c2", "p", "p2"), e("c1", "p", "p1", { pinned: true, indicator: "running" })];
    assert.deepEqual(keys(collectDescendants(entries, "p")), ["c2", "c1"]);
  });

  it("is safe against parent cycles, self parents, and duplicates", () => {
    const cyclic = [e("x", "z"), e("y", "x"), e("z", "y"), e("self", "self"), e("w", "x"), e("w", "x")];
    assert.deepEqual(keys(collectDescendants(cyclic, "x")), ["z", "y", "w"]);
    assert.deepEqual(collectDescendants(cyclic, "self"), []);
    const index = buildDescendantIndex(cyclic);
    for (const [key, list] of index) {
      assert.ok(!list.some((entry) => entry.key === key), `${key} is not its own descendant`);
      assert.equal(new Set(keys(list)).size, list.length);
    }
  });

  it("skips hidden background descendants and their subtrees", () => {
    const entries = [e("root"), e("bg", "root", "p1", { background: true }), e("bgChild", "bg"), e("fg", "root")];
    assert.deepEqual(keys(collectDescendants(entries, "root")), ["fg"]);
    assert.deepEqual(keys(collectDescendants(entries, "root", true)), ["bgChild", "bg", "fg"]);
    // A background target itself still collects its own children.
    assert.deepEqual(keys(collectDescendants(entries, "bg")), ["bgChild"]);
  });

  it("indexes descendants for every parent only", () => {
    const index = buildDescendantIndex(family);
    assert.deepEqual([...index.keys()].sort(), ["a", "a1", "root"]);
    assert.deepEqual(keys(index.get("root")), ["a1x", "a1", "a2", "a", "b"]);
    assert.deepEqual(keys(index.get("a1")), ["a1x"]);
    assert.equal(index.get("b"), undefined);
  });

  it("pins only descendants that differ, and always the target", () => {
    const root = { key: "root", pinned: false };
    const descendants = [
      { key: "a", pinned: true },
      { key: "b", pinned: false },
      { key: "c", pinned: false },
    ];
    assert.deepEqual(keys(pinCascadeTargets(root, descendants, true)), ["root", "b", "c"]);
    assert.deepEqual(keys(pinCascadeTargets({ key: "root", pinned: true }, descendants, false)), ["root", "a"]);
    assert.deepEqual(keys(pinCascadeTargets(root, [], true)), ["root"]);
  });

  it("labels actions with the child count", () => {
    assert.equal(cascadeActionLabel("Archive", 0), "Archive workspace");
    assert.equal(cascadeActionLabel("Pin", 1), "Pin workspace and 1 child workspace");
    assert.equal(`Confirm ${cascadeActionLabel("archive", 2)}`, "Confirm archive workspace and 2 child workspaces");
  });

  it("formats batch errors", () => {
    assert.equal(formatBatchError("archive", 1, []), null);
    assert.equal(formatBatchError("archive", 3, []), null);
    assert.equal(formatBatchError("archive", 1, ["Dirty worktree"]), "Could not archive workspace: Dirty worktree");
    assert.equal(formatBatchError("pin", 1, [null]), "Could not pin workspace");
    assert.equal(formatBatchError("unpin", 1, [null]), "Could not unpin workspace");
    assert.equal(formatBatchError("archive", 3, [null, "Dirty worktree"]), "Could not archive 2 of 3 workspaces: Dirty worktree");
    assert.equal(formatBatchError("pin", 2, ["Offline", "Timeout"]), "Could not pin 2 of 2 workspaces: Offline");
    assert.equal(formatBatchError("unpin", 4, [null]), "Could not unpin 1 of 4 workspaces");
    assert.equal(errorDetail(new Error(" boom ")), "boom");
    assert.equal(errorDetail(new Error("")), null);
    assert.equal(errorDetail("nope"), null);
  });

  it("runs every target in order and collects rejections and result errors", async () => {
    const ran = [];
    const failures = await runBatch(["a", "b", "c", "d", "e"], async (key) => {
      ran.push(key);
      if (key === "a") throw new Error("rejected");
      if (key === "b") return "  result error ";
      if (key === "c") throw "not an error";
      if (key === "d") return "   ";
      return null;
    });
    assert.deepEqual(ran, ["a", "b", "c", "d", "e"]);
    assert.deepEqual(failures, ["rejected", "result error", null]);
    assert.equal(formatBatchError("archive", 5, failures), "Could not archive 3 of 5 workspaces: rejected");
  });

  it("catches synchronous throws and waits for each task before the next", async () => {
    const events = [];
    const failures = await runBatch(["slow", "sync", "fast"], (key) => {
      if (key === "sync") throw new Error("no host");
      events.push(`start ${key}`);
      return new Promise((resolve) =>
        setTimeout(() => {
          events.push(`end ${key}`);
          resolve(null);
        }, key === "slow" ? 10 : 0),
      );
    });
    assert.deepEqual(events, ["start slow", "end slow", "start fast", "end fast"]);
    assert.deepEqual(failures, ["no host"]);
  });

  it("runs concurrently on request and reports a full failure", async () => {
    let inFlight = 0;
    let peak = 0;
    const failures = await runBatch(
      ["a", "b", "c"],
      async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        throw new Error("offline");
      },
      { concurrent: true },
    );
    assert.equal(peak, 3);
    assert.deepEqual(failures, ["offline", "offline", "offline"]);
    assert.equal(formatBatchError("pin", 3, failures), "Could not pin 3 of 3 workspaces: offline");
    assert.deepEqual(await runBatch([], async () => "x"), []);
  });
});

describe("summarizeChildren", () => {
  const entries = [
    e("root"),
    e("k1", "root", "p1", { indicator: "running" }),
    e("k2", "root", "p1", { indicator: "running" }),
    e("k1a", "k1", "p1", { indicator: "needs_input" }),
    e("bg", "root", "p1", { background: true, indicator: "failed" }),
  ];

  it("counts direct children and rolls up all descendants", () => {
    const summary = summarizeChildren(entries, "root");
    assert.equal(summary.childCount, 2);
    assert.equal(summary.rollup.top, "needs_input");
    assert.equal(summary.rollup.counts.running, 2);
  });

  it("includes background children when asked", () => {
    const summary = summarizeChildren(entries, "root", true);
    assert.equal(summary.childCount, 3);
    assert.equal(summary.rollup.top, "failed");
  });

  it("terminates on cycles", () => {
    const summary = summarizeChildren([e("a", "b"), e("b", "a")], "a");
    assert.equal(summary.childCount, 1);
    assert.equal(summary.rollup.counts.done, 1);
  });

  it("is empty for leaves", () => {
    assert.equal(summarizeChildren(entries, "k2").childCount, 0);
  });
});

describe("formatHierarchyBadge", () => {
  const none = rollupIndicators([]);

  it("renders nothing for standalone workspaces", () => {
    assert.equal(formatHierarchyBadge({ childCount: 0 }), null);
  });

  it("names the parent of a child", () => {
    const badge = formatHierarchyBadge({ parentTitle: "Refactor the sidebar view code", childCount: 0 });
    assert.equal(badge.label, "↳ Refactor the side…");
    assert.equal(badge.icon, "CornerDownRight");
    assert.equal(badge.tone, "muted");
    assert.match(badge.accessibilityLabel, /Child of Refactor the sidebar view code/);
  });

  it("marks archived parents", () => {
    const badge = formatHierarchyBadge({ parentTitle: null, childCount: 0 });
    assert.equal(badge.label, "↳ Archived parent");
  });

  it("counts children with an attention rollup", () => {
    assert.equal(formatHierarchyBadge({ childCount: 7, rollup: none }).label, "7 sub");
    assert.equal(formatHierarchyBadge({ childCount: 7, rollup: none }).icon, "GitFork");
    const input = formatHierarchyBadge({ childCount: 7, rollup: rollupIndicators(["needs_input", "running"]) });
    assert.equal(input.label, "7 sub · 1 input");
    assert.equal(input.tone, "warning");
    const running = formatHierarchyBadge({ childCount: 7, rollup: rollupIndicators(["running", "running"]) });
    assert.equal(running.label, "7 sub · 2 running");
    assert.equal(running.tone, "info");
    const failed = formatHierarchyBadge({ childCount: 2, rollup: rollupIndicators(["failed", "needs_input"]) });
    assert.equal(failed.tone, "danger");
    assert.equal(formatHierarchyBadge({ childCount: 1, rollup: none }).accessibilityLabel, "1 child workspace");
  });

  it("combines child and parent roles", () => {
    const badge = formatHierarchyBadge({ parentTitle: "Parent", childCount: 3, rollup: none });
    assert.equal(badge.label, "↳ Parent · 3 sub");
    assert.equal(badge.icon, "CornerDownRight");
  });
});

// ---------------------------------------------------------------------------
// Quick filters and older folding

const NOW = Date.parse("2026-12-07T12:00:00Z");
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const ago = (ms) => new Date(NOW - ms).toISOString();
/** Entry with an activity time `ms` before NOW. */
const at = (key, ms, parentKey = null, projectKey = "p1", extra = {}) =>
  e(key, parentKey, projectKey, { activityAt: ago(ms), ...extra });

describe("quick filters", () => {
  const { countQuickFilters, matchesQuickFilter, QUICK_FILTERS, isOlderIdle, ACTIVE_WINDOW_MS } = model;
  const entries = [
    at("recent", 2 * HOUR_MS),
    at("stale", 5 * DAY_MS),
    at("running", 9 * DAY_MS, null, "p1", { indicator: "running" }),
    at("input", 9 * DAY_MS, null, "p1", { indicator: "needs_input" }),
    at("attn", 9 * DAY_MS, null, "p1", { indicator: "attention" }),
    at("failed", 9 * DAY_MS, null, "p1", { indicator: "failed" }),
    at("pinned", 9 * DAY_MS, null, "p1", { pinned: true }),
    at("open", 9 * DAY_MS),
    at("wt", 9 * DAY_MS, null, "p2", { kind: "worktree" }),
    at("wt-new", HOUR_MS, null, "p2", { kind: "worktree" }),
    at("helper", HOUR_MS, null, "p1", { background: true, kind: "worktree", indicator: "failed" }),
    e("unknown"),
  ];

  it("lists the four chips in order", () => {
    assert.deepEqual([...QUICK_FILTERS], ["all", "active", "attention", "worktrees"]);
    assert.equal(ACTIVE_WINDOW_MS, DAY_MS);
  });

  it("counts each chip over shown workspaces", () => {
    assert.deepEqual(countQuickFilters(entries, { activeKey: "open", now: NOW }), {
      all: 11,
      active: 8, // recent, running, input, attn, failed, pinned, open, wt-new
      attention: 3, // input, attn, failed
      worktrees: 2,
    });
    const withBackground = countQuickFilters(entries, { activeKey: "open", now: NOW, showBackground: true });
    assert.deepEqual(withBackground, { all: 12, active: 9, attention: 4, worktrees: 3 });
  });

  it("matches the Active window, the open workspace, and pins", () => {
    const ctx = { activeKey: "open", now: NOW };
    assert.equal(matchesQuickFilter(at("x", DAY_MS - 1), "active", ctx), true);
    assert.equal(matchesQuickFilter(at("x", DAY_MS + 1), "active", ctx), false);
    assert.equal(matchesQuickFilter(at("open", 30 * DAY_MS), "active", ctx), true);
    assert.equal(matchesQuickFilter(e("x"), "active", ctx), false, "unknown activity is not recent");
    assert.equal(matchesQuickFilter(at("x", -HOUR_MS), "active", ctx), true, "future times read as now");
    assert.equal(matchesQuickFilter(e("x", null, "p1", { indicator: "running" }), "attention", ctx), false);
    assert.equal(matchesQuickFilter(e("x", null, "p1", { kind: "local_checkout" }), "worktrees", ctx), false);
    assert.equal(matchesQuickFilter(e("x"), "all", ctx), true);
  });

  it("classifies older idle workspaces", () => {
    assert.equal(isOlderIdle(at("x", 4 * DAY_MS), 3, NOW), true);
    assert.equal(isOlderIdle(at("x", 2 * DAY_MS), 3, NOW), false);
    assert.equal(isOlderIdle(at("x", 4 * DAY_MS), 0, NOW), false, "0 disables");
    assert.equal(isOlderIdle(at("x", 4 * DAY_MS, null, "p1", { pinned: true }), 3, NOW), false);
    assert.equal(isOlderIdle(at("x", 4 * DAY_MS, null, "p1", { indicator: "running" }), 3, NOW), false);
    assert.equal(isOlderIdle(at("x", 4 * DAY_MS), 3, NOW, "x"), false, "open workspace");
    assert.equal(isOlderIdle(e("x"), 3, NOW), false, "unknown activity stays visible");
  });

  it("keeps matches with ancestor context and opens their parents", () => {
    const tree = buildTree(
      [
        at("root", 9 * DAY_MS),
        at("child", 9 * DAY_MS, "root"),
        at("grand", HOUR_MS, "child", "p1", { indicator: "needs_input" }),
        at("sibling", 9 * DAY_MS, "root"),
        at("other", 9 * DAY_MS),
        at("p2root", 9 * DAY_MS, null, "p2"),
      ],
      { quickFilter: "attention", now: NOW, collapsedWorkspaceKeys: ["root", "child"], collapseOlderAfterDays: 3 },
    );
    assert.deepEqual(outline(tree), ["#p1", "root", "  child", "    grand"]);
    const rows = workspaceRows(tree);
    assert.deepEqual(
      rows.map((row) => [row.workspaceKey, row.contextOnly, row.collapsed]),
      [
        ["root", true, false],
        ["child", true, false],
        ["grand", false, false],
      ],
    );
    assert.equal(tree.olderRoots.size, 0, "filters never fold");
  });

  it("keeps the open workspace as context under any filter", () => {
    const tree = buildTree([at("open", 9 * DAY_MS), at("wt", 9 * DAY_MS, null, "p1", { kind: "worktree" })], {
      quickFilter: "worktrees",
      activeKey: "open",
      now: NOW,
    });
    assert.deepEqual(
      workspaceRows(tree).map((row) => [row.workspaceKey, row.contextOnly]),
      [
        ["open", true],
        ["wt", false],
      ],
    );
  });

  it("filters the pinned section and drops empty projects", () => {
    const entries = [
      at("pin-wt", 9 * DAY_MS, null, "p1", { pinned: true, kind: "worktree" }),
      at("pin-dir", 9 * DAY_MS, null, "p1", { pinned: true, kind: "directory" }),
    ];
    const extraProjects = [{ key: "empty", title: "Empty" }];
    const filtered = buildTree(entries, { quickFilter: "worktrees", now: NOW, extraProjects });
    assert.deepEqual(filtered.pinned, ["pin-wt"]);
    assert.deepEqual(filtered.projectKeys, ["p1"]);
    const all = buildTree(entries, { now: NOW, extraProjects });
    assert.deepEqual(all.pinned, ["pin-wt", "pin-dir"]);
    assert.deepEqual(all.projectKeys, ["p1", "empty"]);
  });

  it("opens collapsed projects so matches are visible", () => {
    const entries = [
      at("calm", 9 * DAY_MS),
      at("waiting", HOUR_MS, null, "p1", { indicator: "needs_input" }),
      at("other", HOUR_MS, null, "p2", { indicator: "failed" }),
    ];
    const options = { now: NOW, collapsedProjectKeys: ["p1", "p2"] };
    const filtered = buildTree(entries, { ...options, quickFilter: "attention" });
    assert.deepEqual(outline(filtered), ["#p1", "waiting", "#p2", "other"]);
    assert.ok(filtered.rows.filter((row) => row.kind === "project").every((row) => !row.collapsed && !row.containsActive));
    const all = buildTree(entries, { ...options, quickFilter: "all" });
    assert.deepEqual(outline(all), ["#p1", "#p2"], "collapse state returns with All");
  });

  it("returns no rows when nothing matches", () => {
    const tree = buildTree([at("a", 9 * DAY_MS)], { quickFilter: "attention", now: NOW });
    assert.deepEqual(tree.rows, []);
  });

  it("matches the full tree for the all filter", () => {
    const entries = [at("a", 9 * DAY_MS), at("a1", HOUR_MS, "a"), at("b", HOUR_MS, null, "p2")];
    assert.deepEqual(outline(buildTree(entries, { quickFilter: "all", now: NOW })), outline(buildTree(entries)));
    assert.ok(workspaceRows(buildTree(entries)).every((row) => row.contextOnly === false));
  });
});

describe("older folding", () => {
  const older = (tree) => tree.rows.filter((row) => row.kind === "older");
  const base = { now: NOW, collapseOlderAfterDays: 3 };

  it("moves idle root trees under a closed Older row after the recent ones", () => {
    const tree = buildTree(
      [
        at("old-a", 5 * DAY_MS),
        at("recent", HOUR_MS),
        at("old-b", 10 * DAY_MS),
        at("old-b1", 4 * DAY_MS, "old-b"),
      ],
      base,
    );
    assert.deepEqual(
      tree.rows.map((row) => (row.kind === "older" ? `older:${row.count}/${row.workspaceCount}:${row.expanded}` : row.kind === "project" ? `#${row.projectKey}` : row.workspaceKey)),
      ["#p1", "recent", "older:2/3:false"],
    );
    assert.deepEqual(tree.roots.get("p1"), ["recent"]);
    assert.deepEqual(tree.olderRoots.get("p1"), ["old-a", "old-b"]);
    assert.equal(older(tree)[0].days, 3);
    const project = tree.rows[0];
    assert.equal(project.totalCount, 4, "the header still counts folded workspaces");
  });

  it("expands per project", () => {
    const entries = [at("old", 5 * DAY_MS), at("old1", 5 * DAY_MS, "old"), at("p2old", 5 * DAY_MS, null, "p2")];
    const tree = buildTree(entries, { ...base, expandedOlderProjectKeys: ["p1"] });
    assert.deepEqual(
      tree.rows.map((row) => (row.kind === "older" ? `older:${row.expanded}` : row.kind === "project" ? `#${row.projectKey}` : `${"  ".repeat(row.depth)}${row.workspaceKey}`)),
      ["#p1", "older:true", "old", "  old1", "#p2", "older:false"],
    );
  });

  it("keeps a project header when every root tree is older", () => {
    const tree = buildTree([at("old", 5 * DAY_MS, null, "solo")], base);
    assert.deepEqual(tree.projectKeys, ["solo"]);
    assert.deepEqual(
      tree.rows.map((row) => row.kind),
      ["project", "older"],
    );
    assert.deepEqual(tree.roots.get("solo"), []);
  });

  it("keeps pinned, open, urgent, and recent-child trees visible", () => {
    const tree = buildTree(
      [
        at("pinned", 9 * DAY_MS, null, "p1", { pinned: true }),
        at("open", 9 * DAY_MS),
        at("busy", 9 * DAY_MS, null, "p1", { indicator: "running" }),
        at("parent", 9 * DAY_MS),
        at("active-child", HOUR_MS, "parent"),
        at("failing", 9 * DAY_MS),
        at("failing-child", 9 * DAY_MS, "failing", "p1", { indicator: "failed" }),
        at("idle", 9 * DAY_MS),
        at("idle-child", 9 * DAY_MS, "idle"),
      ],
      { ...base, activeKey: "open" },
    );
    assert.deepEqual(tree.roots.get("p1"), ["pinned", "open", "busy", "parent", "failing"]);
    assert.deepEqual(tree.olderRoots.get("p1"), ["idle"]);
  });

  it("treats unknown activity as recent", () => {
    const tree = buildTree([e("mystery"), at("old", 9 * DAY_MS)], base);
    assert.deepEqual(tree.roots.get("p1"), ["mystery"]);
    assert.deepEqual(tree.olderRoots.get("p1"), ["old"]);
  });

  it("is disabled by 0, by default, by a search, and by quick filters", () => {
    const entries = [at("old", 9 * DAY_MS), at("recent", HOUR_MS)];
    for (const options of [
      { ...base, collapseOlderAfterDays: 0 },
      { now: NOW },
      { ...base, searching: true },
      { ...base, quickFilter: "active" },
    ]) {
      const tree = buildTree(entries, options);
      assert.equal(older(tree).length, 0, JSON.stringify(options));
      assert.equal(tree.olderRoots.size, 0);
    }
    const searched = buildTree(entries, { ...base, searching: true });
    assert.deepEqual(outline(searched), ["#p1", "old", "recent"], "older workspaces stay searchable");
  });

  it("respects the threshold", () => {
    const entries = [at("two-days", 2 * DAY_MS), at("five-days", 5 * DAY_MS)];
    assert.deepEqual(buildTree(entries, { ...base, collapseOlderAfterDays: 1 }).olderRoots.get("p1"), ["two-days", "five-days"]);
    assert.deepEqual(buildTree(entries, { ...base, collapseOlderAfterDays: 3 }).olderRoots.get("p1"), ["five-days"]);
    assert.equal(buildTree(entries, { ...base, collapseOlderAfterDays: 7 }).olderRoots.size, 0);
  });

  it("hides the Older row inside a collapsed project", () => {
    const tree = buildTree([at("old", 9 * DAY_MS)], { ...base, collapsedProjectKeys: ["p1"] });
    assert.deepEqual(tree.rows.map((row) => row.kind), ["project"]);
    assert.deepEqual(tree.olderRoots.get("p1"), ["old"], "Expand all can still open it");
  });
});

describe("client pressable structure", async () => {
  const { readdir, readFile } = await import("node:fs/promises");
  const clientDir = new URL("../client/", import.meta.url);
  // Components that render a Pressable; none may sit inside another Pressable.
  const PRESSABLES = ["Pressable", "IconButton", "AgentRolePill", "WorkspaceRoleStrip"];
  const tagPattern = new RegExp(`<(/?)(${PRESSABLES.join("|")})\\b`, "g");

  /** End index of the JSX tag opened at `from`, skipping `{...}` attribute expressions. */
  function tagEnd(source, from) {
    let braces = 0;
    for (let i = from; i < source.length; i += 1) {
      const char = source[i];
      if (char === "{") braces += 1;
      else if (char === "}") braces -= 1;
      else if (char === ">" && braces === 0) return i;
    }
    throw new Error("unterminated tag");
  }

  /** Lines where a pressable component opens inside an open <Pressable>. */
  function nestedPressables(source) {
    const found = [];
    let depth = 0;
    for (const match of source.matchAll(tagPattern)) {
      const [, closing, name] = match;
      if (closing) {
        if (name === "Pressable") depth -= 1;
        continue;
      }
      if (depth > 0) found.push(`${name} at line ${source.slice(0, match.index).split("\n").length}`);
      const end = tagEnd(source, match.index + match[0].length);
      if (name === "Pressable" && source[end - 1] !== "/") depth += 1;
    }
    return found;
  }

  it("detects a nested pressable", () => {
    const source = `<Pressable onPress={() => open()}>\n<Text />\n<IconButton onPress={() => pin()} />\n</Pressable>`;
    assert.deepEqual(nestedPressables(source), ["IconButton at line 3"]);
    assert.deepEqual(nestedPressables(`<Pressable onPress={() => a()} />\n<Pressable>\n</Pressable>\n<IconButton />`), []);
  });

  const files = (await readdir(clientDir)).filter((file) => file.endsWith(".tsx"));
  for (const file of files) {
    it(`${file} never nests a pressable inside a Pressable`, async () => {
      const source = await readFile(new URL(file, clientDir), "utf8");
      assert.deepEqual(nestedPressables(source), []);
    });
  }
});

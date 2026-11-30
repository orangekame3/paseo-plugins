import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { buildPreview, classifyTurnMessage, extractFinalAssistantText, truncate } from "../shared/classifier.ts";
import { inboxItemSchema } from "../shared/contracts.ts";
import { describePermission, pruneInboxItems, sanitizePermission } from "../shared/inbox-model.ts";
import { createInboxStore, isSubagentAgent, PARENT_AGENT_ID_LABEL, permissionItemId, syncItemId } from "../server/store.ts";
import { visibleInboxItems } from "../shared/inbox-model.ts";
import { DEFAULT_AGENT_INBOX_SETTINGS } from "../shared/settings.ts";

const deps = {
  classifyTurnMessage,
  extractFinalAssistantText,
  buildPreview,
  truncate,
  sanitizePermission,
  describePermission,
  pruneInboxItems,
  parseItem(value) {
    const result = inboxItemSchema.safeParse(value);
    return result.success ? result.data : null;
  },
};

const tempDirs = [];
after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

function clock(start = Date.parse("2026-03-01T10:00:00Z")) {
  let current = start;
  return {
    now: () => new Date(current),
    advance(ms) {
      current += ms;
    },
  };
}

function hookAgent(overrides = {}) {
  return { id: "a1", workspaceId: "w1", provider: "provider-a", title: "Fix login", background: false, ...overrides };
}

/** A fake Paseo API. `timelines` maps agent id -> entries, `agents` is the live list. */
function fakePaseo({ timelines = {}, agents = [], placement = { projectName: "repo", workspaceName: "feature", checkout: { currentBranch: "main" } }, failTimeline = false, failList = false } = {}) {
  const calls = { refetch: 0, refresh: 0, list: 0 };
  return {
    calls,
    agents: {
      async list() {
        calls.list += 1;
        if (failList) throw new Error("offline");
        return { entries: agents, pageInfo: { nextCursor: null, prevCursor: null, hasMore: false } };
      },
      ref(agentId) {
        return {
          async refresh() {
            calls.refresh += 1;
            return { agent: { id: agentId, provider: "provider-a", status: "idle" }, project: placement };
          },
          timeline: {
            async refetch() {
              calls.refetch += 1;
              if (failTimeline) throw new Error("timeline unavailable");
              return { entries: timelines[agentId] ?? [] };
            },
          },
        };
      },
    },
  };
}

const assistant = (text, turnId = "t1") => ({ turnId, item: { type: "assistant_message", text } });

function memoryStore(extra = {}) {
  const time = clock();
  const store = createInboxStore({ deps, filePath: null, now: time.now, log: () => {}, ...extra });
  return { store, time };
}

describe("agent.turn.after", () => {
  it("records a completed turn with a preview and placement", async () => {
    const { store } = memoryStore();
    const paseo = fakePaseo({ timelines: { a1: [assistant("Implemented the fix. All tests pass.")] } });
    await store.onTurnAfter(paseo, { agent: hookAgent(), turnId: "t1", outcome: { kind: "completed" } });
    const [item] = store.getSnapshot().items;
    assert.equal(item.kind, "completed");
    assert.equal(item.id, "turn:a1:t1");
    assert.equal(item.preview, "Implemented the fix. All tests pass.");
    assert.equal(item.projectName, "repo");
    assert.equal(item.workspaceName, "feature");
    assert.equal(item.branch, "main");
    assert.equal(item.read, false);
  });

  it("classifies a trailing question", async () => {
    const { store } = memoryStore();
    const paseo = fakePaseo({ timelines: { a1: [assistant("変更しました。このままプッシュしてよろしいですか？")] } });
    await store.onTurnAfter(paseo, { agent: hookAgent(), turnId: "t1", outcome: { kind: "completed" } });
    const [item] = store.getSnapshot().items;
    assert.equal(item.kind, "question");
    assert.equal(item.preview, "変更しました。このままプッシュしてよろしいですか？");
  });

  it("records failures as errors without reading the timeline", async () => {
    const { store } = memoryStore();
    const paseo = fakePaseo();
    await store.onTurnAfter(paseo, {
      agent: hookAgent(),
      turnId: "t2",
      outcome: { kind: "failed", error: { message: "Rate limited", code: "429" } },
    });
    const [item] = store.getSnapshot().items;
    assert.equal(item.kind, "error");
    assert.equal(item.title, "Turn failed (429)");
    assert.equal(item.body, "Rate limited");
    assert.equal(paseo.calls.refetch, 0);
  });

  it("falls back to a generic completion when the timeline read fails or is empty", async () => {
    const { store } = memoryStore();
    await store.onTurnAfter(fakePaseo({ failTimeline: true }), { agent: hookAgent(), turnId: "t1", outcome: { kind: "completed" } });
    await store.onTurnAfter(fakePaseo(), { agent: hookAgent({ id: "a2" }), turnId: "t1", outcome: { kind: "completed" } });
    const items = store.getSnapshot().items;
    assert.equal(items.length, 2);
    for (const item of items) {
      assert.equal(item.kind, "completed");
      assert.equal(item.preview, "The agent finished its turn.");
    }
  });

  it("ignores canceled turns", async () => {
    const { store } = memoryStore();
    await store.onTurnAfter(fakePaseo(), { agent: hookAgent(), turnId: "t1", outcome: { kind: "canceled", reason: "user" } });
    assert.equal(store.getSnapshot().items.length, 0);
  });

  it("records a turn that ends after a newer turn started as read", async () => {
    const { store } = memoryStore();
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const paseo = fakePaseo({ timelines: { a1: [assistant("Done.")] } });
    const slowRef = paseo.agents.ref;
    paseo.agents.ref = (id) => {
      const handle = slowRef(id);
      return { ...handle, timeline: { refetch: async (o) => (await gate, handle.timeline.refetch(o)) } };
    };
    const pending = store.onTurnAfter(paseo, { agent: hookAgent(), turnId: "t1", outcome: { kind: "completed" } });
    await new Promise((resolve) => setImmediate(resolve));
    store.onTurnBefore(hookAgent());
    release();
    await pending;
    assert.equal(store.getSnapshot().items[0].read, true);
  });
});

describe("agent.turn.before", () => {
  it("marks earlier non-permission items of that agent read", async () => {
    const { store } = memoryStore();
    const paseo = fakePaseo({ timelines: { a1: [assistant("Done.")], a2: [assistant("Done.")] } });
    await store.onTurnAfter(paseo, { agent: hookAgent(), turnId: "t1", outcome: { kind: "completed" } });
    await store.onTurnAfter(paseo, { agent: hookAgent({ id: "a2" }), turnId: "t1", outcome: { kind: "completed" } });
    await store.onPermissionBefore(paseo, hookAgent(), { id: "p1", name: "Bash", kind: "tool" });

    store.onTurnBefore(hookAgent());
    const byId = new Map(store.getSnapshot().items.map((item) => [item.id, item]));
    assert.equal(byId.get("turn:a1:t1").read, true);
    assert.equal(byId.get("turn:a2:t1").read, false);
    assert.equal(byId.get(permissionItemId("a1", "p1")).read, false);
  });
});

describe("permissions", () => {
  it("adds approvals and structured questions, then removes them when resolved", async () => {
    const { store } = memoryStore();
    const paseo = fakePaseo();
    await store.onPermissionBefore(paseo, hookAgent(), { id: "p1", name: "Bash", kind: "tool", input: { command: "npm test" } });
    await store.onPermissionBefore(paseo, hookAgent(), { id: "p2", name: "AskUser", kind: "question", title: "Pick a database" });
    const items = store.getSnapshot().items;
    const approval = items.find((item) => item.requestId === "p1");
    const question = items.find((item) => item.requestId === "p2");
    assert.equal(approval.kind, "approval");
    assert.equal(approval.preview, "npm test");
    assert.deepEqual(approval.permission.input, { command: "npm test" });
    assert.equal(question.kind, "question");
    assert.equal(question.title, "Pick a database");

    store.onPermissionAfter(hookAgent(), "p1");
    assert.deepEqual(store.getSnapshot().items.map((item) => item.requestId), ["p2"]);
  });

  it("does not resurrect a request resolved before its add finished", async () => {
    const { store } = memoryStore();
    store.onPermissionAfter(hookAgent(), "p1");
    await store.onPermissionBefore(fakePaseo(), hookAgent(), { id: "p1", name: "Bash", kind: "tool" });
    assert.equal(store.getSnapshot().items.length, 0);
  });
});

describe("archive and close", () => {
  it("removes every item of the agent", async () => {
    const { store } = memoryStore();
    const paseo = fakePaseo({ timelines: { a1: [assistant("Done.")] } });
    await store.onTurnAfter(paseo, { agent: hookAgent(), turnId: "t1", outcome: { kind: "completed" } });
    await store.onPermissionBefore(paseo, hookAgent(), { id: "p1", name: "Bash", kind: "tool" });
    await store.onPermissionBefore(paseo, hookAgent({ id: "a2" }), { id: "p2", name: "Bash", kind: "tool" });
    store.removeAgent("a1");
    assert.deepEqual(store.getSnapshot().items.map((item) => item.agentId), ["a2"]);
  });
});

describe("user actions", () => {
  async function seeded() {
    const { store, time } = memoryStore();
    const paseo = fakePaseo({ timelines: { a1: [assistant("Done.")], a2: [assistant("Done.")] } });
    await store.onTurnAfter(paseo, { agent: hookAgent(), turnId: "t1", outcome: { kind: "completed" } });
    time.advance(1000);
    await store.onTurnAfter(paseo, { agent: hookAgent(), turnId: "t2", outcome: { kind: "completed" } });
    await store.onTurnAfter(paseo, { agent: hookAgent({ id: "a2" }), turnId: "t1", outcome: { kind: "completed" } });
    return store;
  }

  it("marks one item, one agent, or everything read", async () => {
    const store = await seeded();
    assert.equal(store.markRead({ itemId: "turn:a1:t1" }), 1);
    assert.equal(store.markRead({ itemId: "turn:a1:t1" }), 0);
    assert.equal(store.markRead({ agentId: "a1" }), 1);
    assert.equal(store.markRead({ all: true }), 1);
    assert.ok(store.getSnapshot().items.every((item) => item.read && item.readAt));
  });

  it("dismisses items and clears read ones", async () => {
    const store = await seeded();
    assert.equal(store.dismiss("turn:a2:t1"), true);
    assert.equal(store.dismiss("turn:a2:t1"), false);
    store.markRead({ itemId: "turn:a1:t1" });
    assert.equal(store.clearRead(), 1);
    assert.deepEqual(store.getSnapshot().items.map((item) => item.id), ["turn:a1:t2"]);
  });

  it("notifies subscribers on each change with a new revision", async () => {
    const { store } = memoryStore();
    const revisions = [];
    const unsubscribe = store.subscribe((snapshot) => revisions.push(snapshot.revision));
    await store.onPermissionBefore(fakePaseo(), hookAgent(), { id: "p1", name: "Bash", kind: "tool" });
    store.markRead({ all: true });
    unsubscribe();
    store.dismiss(permissionItemId("a1", "p1"));
    assert.equal(revisions.length, 2);
    assert.ok(revisions[1] > revisions[0]);
  });
});

describe("sync with the live agent list", () => {
  const liveAgent = (overrides = {}) => ({
    id: "a1",
    provider: "provider-a",
    status: "idle",
    title: "Fix login",
    workspaceId: "w1",
    updatedAt: "2026-03-01T09:00:00.000Z",
    lastUserMessageAt: "2026-03-01T08:59:00.000Z",
    pendingPermissions: [],
    ...overrides,
  });

  it("seeds pending permissions, errors, and attention without duplicating on resync", async () => {
    const { store } = memoryStore();
    const agents = [
      { agent: liveAgent({ pendingPermissions: [{ id: "p1", name: "Bash", kind: "tool" }] }), project: null },
      { agent: liveAgent({ id: "a2", status: "error", lastError: "Provider crashed" }), project: null },
      {
        agent: liveAgent({ id: "a3", requiresAttention: true, attentionReason: "finished", attentionTimestamp: "2026-03-01T09:01:00.000Z" }),
        project: { projectName: "repo" },
      },
    ];
    const paseo = fakePaseo({ agents, timelines: { a3: [assistant("Which option do you prefer, A or B?", undefined)] } });
    assert.deepEqual(await store.sync(paseo), { ok: true, error: null });
    const kinds = Object.fromEntries(store.getSnapshot().items.map((item) => [item.agentId, item.kind]));
    assert.deepEqual(kinds, { a1: "approval", a2: "error", a3: "question" });

    await store.sync(paseo);
    assert.equal(store.getSnapshot().items.length, 3);
  });

  it("does not resurrect dismissed or read items", async () => {
    const { store } = memoryStore();
    const agents = [
      { agent: liveAgent({ pendingPermissions: [{ id: "p1", name: "Bash", kind: "tool" }] }), project: null },
      { agent: liveAgent({ id: "a2", requiresAttention: true, attentionReason: "finished", attentionTimestamp: "2026-03-01T09:01:00.000Z" }), project: null },
    ];
    const paseo = fakePaseo({ agents });
    await store.sync(paseo);
    store.dismiss(permissionItemId("a1", "p1"));
    store.markRead({ itemId: syncItemId("a2", "2026-03-01T09:01:00.000Z") });
    await store.sync(paseo);
    const items = store.getSnapshot().items;
    assert.equal(items.length, 1);
    assert.equal(items[0].read, true);
  });

  it("does not seed attention already covered by a turn item, even after it was dismissed", async () => {
    const { store } = memoryStore();
    const paseo = fakePaseo({
      timelines: { a1: [assistant("Done.")] },
      agents: [{ agent: liveAgent({ requiresAttention: true, attentionReason: "finished" }), project: null }],
    });
    await store.onTurnAfter(paseo, { agent: hookAgent(), turnId: "t1", outcome: { kind: "completed" } });
    store.dismiss("turn:a1:t1");
    await store.sync(paseo);
    assert.equal(store.getSnapshot().items.length, 0);
  });

  it("drops permissions no longer pending and items of agents that left the list", async () => {
    const { store } = memoryStore();
    await store.onPermissionBefore(fakePaseo(), hookAgent(), { id: "stale", name: "Bash", kind: "tool" });
    await store.onPermissionBefore(fakePaseo(), hookAgent({ id: "gone" }), { id: "p9", name: "Bash", kind: "tool" });
    await store.sync(fakePaseo({ agents: [{ agent: liveAgent(), project: null }] }));
    assert.equal(store.getSnapshot().items.length, 0);
  });

  it("reports list failures without dropping items", async () => {
    const { store } = memoryStore();
    await store.onPermissionBefore(fakePaseo(), hookAgent(), { id: "p1", name: "Bash", kind: "tool" });
    const result = await store.sync(fakePaseo({ failList: true }));
    assert.deepEqual(result, { ok: false, error: "offline" });
    assert.equal(store.getSnapshot().syncError, "offline");
    assert.equal(store.getSnapshot().items.length, 1);
  });
});

describe("persistence", () => {
  it("round-trips items and dismissals through the state file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agent-inbox-"));
    tempDirs.push(dir);
    const filePath = join(dir, "nested", "state.json");
    const time = clock();

    const first = createInboxStore({ deps, filePath, now: time.now, log: () => {}, persistDebounceMs: 5 });
    await first.load();
    const paseo = fakePaseo({ timelines: { a1: [assistant("Should I deploy?")] } });
    await first.onTurnAfter(paseo, { agent: hookAgent(), turnId: "t1", outcome: { kind: "completed" } });
    await first.onPermissionBefore(paseo, hookAgent(), { id: "p1", name: "Bash", kind: "tool" });
    first.dismiss(permissionItemId("a1", "p1"));
    first.markRead({ itemId: "turn:a1:t1" });
    await first.dispose();

    const raw = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(raw.version, 1);
    assert.ok(raw.dismissed[permissionItemId("a1", "p1")]);

    const second = createInboxStore({ deps, filePath, now: time.now, log: () => {} });
    await second.load();
    const items = second.getSnapshot().items;
    assert.equal(items.length, 1);
    assert.equal(items[0].id, "turn:a1:t1");
    assert.equal(items[0].kind, "question");
    assert.equal(items[0].read, true);

    // The dismissed request stays dismissed when the agent list still reports it.
    await second.sync(
      fakePaseo({
        agents: [
          {
            agent: { id: "a1", provider: "provider-a", status: "idle", pendingPermissions: [{ id: "p1", name: "Bash", kind: "tool" }] },
            project: null,
          },
        ],
      }),
    );
    assert.equal(second.getSnapshot().items.some((item) => item.requestId === "p1"), false);
    await second.dispose();
  });

  it("starts empty from a missing or corrupt file and drops invalid items", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agent-inbox-"));
    tempDirs.push(dir);
    const missing = createInboxStore({ deps, filePath: join(dir, "missing.json"), log: () => {} });
    await missing.load();
    assert.equal(missing.getSnapshot().items.length, 0);

    const { writeFile } = await import("node:fs/promises");
    const corrupt = join(dir, "corrupt.json");
    await writeFile(corrupt, "{not json");
    const fromCorrupt = createInboxStore({ deps, filePath: corrupt, log: () => {} });
    await fromCorrupt.load();
    assert.equal(fromCorrupt.getSnapshot().items.length, 0);

    const partial = join(dir, "partial.json");
    await writeFile(partial, JSON.stringify({ version: 1, items: [{ id: "bad" }], dismissed: {}, lastTurnItemAt: {} }));
    const fromPartial = createInboxStore({ deps, filePath: partial, log: () => {} });
    await fromPartial.load();
    assert.equal(fromPartial.getSnapshot().items.length, 0);
  });
});

// ---------------------------------------------------------------------------
// Race regressions: work that awaits across a lifecycle change must not resurrect state.

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Wraps a fake so timeline reads (and optionally the agent list) wait for `gate`. */
function gated(paseo, { timeline = true, list = false } = {}) {
  const gate = deferred();
  const started = deferred();
  const { ref, list: rawList } = paseo.agents;
  if (timeline) {
    paseo.agents.ref = (id) => {
      const handle = ref(id);
      return {
        ...handle,
        timeline: {
          refetch: async (options) => {
            started.resolve();
            await gate.promise;
            return handle.timeline.refetch(options);
          },
        },
      };
    };
  }
  if (list) {
    paseo.agents.list = async (options) => {
      started.resolve();
      await gate.promise;
      return rawList(options);
    };
  }
  return { paseo, release: gate.resolve, started: started.promise };
}

describe("race: removed agents do not reappear", () => {
  it("drops a turn whose timeline read finishes after the agent was archived", async () => {
    const { store } = memoryStore();
    const { paseo, release, started } = gated(fakePaseo({ timelines: { a1: [assistant("Done.")] } }));
    const pending = store.onTurnAfter(paseo, { agent: hookAgent(), turnId: "t1", outcome: { kind: "completed" } });
    await started;
    store.removeAgent("a1");
    release();
    await pending;
    assert.equal(store.getSnapshot().items.length, 0);
  });

  it("drops a failed turn whose placement lookup finishes after the agent was closed", async () => {
    const { store } = memoryStore();
    const base = fakePaseo();
    const gate = deferred();
    const ref = base.agents.ref;
    base.agents.ref = (id) => ({ ...ref(id), refresh: async () => (await gate.promise, ref(id).refresh()) });
    const pending = store.onTurnAfter(base, {
      agent: hookAgent(),
      turnId: "t1",
      outcome: { kind: "failed", error: { message: "boom" } },
    });
    await tick();
    store.removeAgent("a1");
    gate.resolve();
    await pending;
    assert.equal(store.getSnapshot().items.length, 0);
  });

  it("drops a permission whose placement lookup finishes after the agent was archived", async () => {
    const { store } = memoryStore();
    const base = fakePaseo();
    const gate = deferred();
    const ref = base.agents.ref;
    base.agents.ref = (id) => ({ ...ref(id), refresh: async () => (await gate.promise, ref(id).refresh()) });
    const pending = store.onPermissionBefore(base, hookAgent(), { id: "p1", name: "Bash", kind: "tool" });
    await tick();
    store.removeAgent("a1");
    gate.resolve();
    await pending;
    assert.equal(store.getSnapshot().items.length, 0);
  });

  it("does not re-add a removed agent from a listing read before the removal", async () => {
    const { store } = memoryStore();
    const agents = [
      {
        agent: {
          id: "a1",
          provider: "provider-a",
          status: "error",
          lastError: "crashed",
          pendingPermissions: [{ id: "p1", name: "Bash", kind: "tool" }],
        },
        project: null,
      },
    ];
    const { paseo, release, started } = gated(fakePaseo({ agents }), { timeline: false, list: true });
    const pending = store.sync(paseo);
    await started;
    store.removeAgent("a1");
    release();
    await pending;
    assert.equal(store.getSnapshot().items.length, 0);
  });

  it("does not seed attention for an agent removed during the sync's timeline read", async () => {
    const { store } = memoryStore();
    const agents = [
      { agent: { id: "a1", provider: "provider-a", status: "idle", requiresAttention: true, attentionReason: "finished" }, project: null },
    ];
    const { paseo, release, started } = gated(fakePaseo({ agents, timelines: { a1: [assistant("Done.", undefined)] } }));
    const pending = store.sync(paseo);
    await started;
    store.removeAgent("a1");
    release();
    await pending;
    assert.equal(store.getSnapshot().items.length, 0);
  });
});

describe("race: refresh does not create stale unread items", () => {
  const attentionAgents = [
    {
      agent: {
        id: "a1",
        provider: "provider-a",
        status: "idle",
        requiresAttention: true,
        attentionReason: "finished",
        attentionTimestamp: "2026-03-01T09:00:00.000Z",
      },
      project: null,
    },
  ];

  it("skips the seed when a new turn starts during the timeline read", async () => {
    const { store } = memoryStore();
    const { paseo, release, started } = gated(fakePaseo({ agents: attentionAgents, timelines: { a1: [assistant("Done.", undefined)] } }));
    const pending = store.sync(paseo);
    await started;
    store.onTurnBefore(hookAgent());
    release();
    assert.deepEqual(await pending, { ok: true, error: null });
    assert.equal(store.getSnapshot().items.some((item) => !item.read), false);
    assert.equal(store.getSnapshot().items.length, 0);
  });

  it("skips the seed when a new turn starts while the agent list is read", async () => {
    const { store } = memoryStore();
    const { paseo, release, started } = gated(fakePaseo({ agents: attentionAgents }), { timeline: false, list: true });
    const pending = store.sync(paseo);
    await started;
    store.onTurnBefore(hookAgent());
    release();
    await pending;
    assert.equal(store.getSnapshot().items.length, 0);
  });

  it("still seeds when no turn started", async () => {
    const { store } = memoryStore();
    await store.sync(fakePaseo({ agents: attentionAgents, timelines: { a1: [assistant("Done.", undefined)] } }));
    assert.equal(store.getSnapshot().items.length, 1);
    assert.equal(store.getSnapshot().items[0].read, false);
  });
});

describe("race: changes made while loading survive the merge", () => {
  async function storedState() {
    const dir = await mkdtemp(join(tmpdir(), "agent-inbox-"));
    tempDirs.push(dir);
    const filePath = join(dir, "state.json");
    const seed = createInboxStore({ deps, filePath, now: clock().now, log: () => {}, persistDebounceMs: 1 });
    await seed.load();
    const paseo = fakePaseo({ timelines: { a1: [assistant("Done.")], a2: [assistant("Done.")], a3: [assistant("Done.")] } });
    await seed.onPermissionBefore(paseo, hookAgent(), { id: "p1", name: "Bash", kind: "tool" });
    await seed.onTurnAfter(paseo, { agent: hookAgent({ id: "a2" }), turnId: "t1", outcome: { kind: "completed" } });
    await seed.onTurnAfter(paseo, { agent: hookAgent({ id: "a3" }), turnId: "t1", outcome: { kind: "completed" } });
    await seed.onTurnAfter(paseo, { agent: hookAgent({ id: "a4" }), turnId: "t1", outcome: { kind: "completed" } });
    await seed.onTurnAfter(paseo, { agent: hookAgent({ id: "a5" }), turnId: "t1", outcome: { kind: "completed" } });
    await seed.dispose();
    return filePath;
  }

  it("applies resolutions, removals, dismissals, reads, and turn starts to stored items", async () => {
    const filePath = await storedState();
    const store = createInboxStore({ deps, filePath, now: clock().now, log: () => {} });
    const loading = store.load();
    // Every call below runs before the stored file has been read and merged.
    store.onPermissionAfter(hookAgent(), "p1");
    store.removeAgent("a2");
    assert.equal(store.dismiss("turn:a3:t1"), true);
    store.markRead({ itemId: "turn:a4:t1" });
    store.onTurnBefore(hookAgent({ id: "a5" }));
    await loading;

    const byId = new Map(store.getSnapshot().items.map((item) => [item.id, item]));
    assert.equal(byId.has(permissionItemId("a1", "p1")), false, "resolved permission restored");
    assert.equal(byId.has("turn:a2:t1"), false, "removed agent restored");
    assert.equal(byId.has("turn:a3:t1"), false, "dismissed item restored");
    assert.equal(byId.get("turn:a4:t1").read, true, "read mark lost");
    assert.equal(byId.get("turn:a5:t1").read, true, "turn start lost");
    await store.flush();

    // The merged result is what gets persisted.
    const reloaded = createInboxStore({ deps, filePath, now: clock().now, log: () => {} });
    await reloaded.load();
    assert.deepEqual(
      reloaded.getSnapshot().items.map((item) => item.id).sort(),
      ["turn:a4:t1", "turn:a5:t1"],
    );
  });

  it("applies clear read made while loading", async () => {
    const filePath = await storedState();
    const first = createInboxStore({ deps, filePath, now: clock().now, log: () => {} });
    await first.load();
    first.markRead({ itemId: "turn:a2:t1" });
    await first.dispose();

    const store = createInboxStore({ deps, filePath, now: clock().now, log: () => {} });
    const loading = store.load();
    store.clearRead();
    await loading;
    assert.equal(store.getSnapshot().items.some((item) => item.id === "turn:a2:t1"), false);
    assert.equal(store.getSnapshot().items.length, 4);
  });
});

describe("subagents", () => {
  const settingsWith = (includeSubagents) => ({ ...DEFAULT_AGENT_INBOX_SETTINGS, includeSubagents });

  it("flags items from hook agents with a parent and hides them by default", async () => {
    const { store } = memoryStore();
    const paseo = fakePaseo({ timelines: { a1: [assistant("Done.")], child: [assistant("Should I continue?")] } });
    await store.onTurnAfter(paseo, { agent: hookAgent({ parentAgentId: null }), turnId: "t1", outcome: { kind: "completed" } });
    await store.onTurnAfter(paseo, { agent: hookAgent({ id: "child", parentAgentId: "a1" }), turnId: "t1", outcome: { kind: "completed" } });
    await store.onPermissionBefore(paseo, hookAgent({ id: "child", parentAgentId: "a1" }), { id: "p1", name: "Bash", kind: "tool" });
    await store.onTurnAfter(paseo, {
      agent: hookAgent({ id: "child2", parentAgentId: "a1" }),
      turnId: "t1",
      outcome: { kind: "failed", error: { message: "boom" } },
    });

    const items = store.getSnapshot().items;
    const flags = Object.fromEntries(items.map((item) => [item.id, item.isSubagent]));
    assert.deepEqual(flags, {
      "turn:a1:t1": false,
      "turn:child:t1": true,
      [permissionItemId("child", "p1")]: true,
      "turn:child2:t1": true,
    });
    assert.deepEqual(visibleInboxItems(items, settingsWith(false)).map((item) => item.agentId), ["a1"]);
    assert.equal(visibleInboxItems(items, settingsWith(true)).length, 4);
  });

  it("flags agents from the live list through the parent agent label", async () => {
    const { store } = memoryStore();
    const agents = [
      {
        agent: {
          id: "child",
          provider: "provider-a",
          status: "error",
          lastError: "crashed",
          labels: { [PARENT_AGENT_ID_LABEL]: "a1" },
          pendingPermissions: [{ id: "p1", name: "Bash", kind: "tool" }],
        },
        project: null,
      },
      { agent: { id: "a1", provider: "provider-a", status: "error", lastError: "boom", labels: {} }, project: null },
    ];
    await store.sync(fakePaseo({ agents }));
    const items = store.getSnapshot().items;
    assert.equal(items.length, 3);
    assert.ok(items.filter((item) => item.agentId === "child").every((item) => item.isSubagent));
    assert.equal(items.find((item) => item.agentId === "a1").isSubagent, false);
    assert.deepEqual(visibleInboxItems(items, settingsWith(false)).map((item) => item.agentId), ["a1"]);
    assert.equal(visibleInboxItems(items, settingsWith(true)).length, 3);
  });

  it("detects subagents from either source", () => {
    assert.equal(isSubagentAgent({ parentAgentId: "p" }), true);
    assert.equal(isSubagentAgent({ parentAgentId: null }), false);
    assert.equal(isSubagentAgent({ parentAgentId: "  " }), false);
    assert.equal(isSubagentAgent({ labels: { [PARENT_AGENT_ID_LABEL]: "p" } }), true);
    assert.equal(isSubagentAgent({ labels: { other: "x" } }), false);
    assert.equal(isSubagentAgent({}), false);
  });

  it("reads items saved before the flag existed as top-level agents", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agent-inbox-"));
    tempDirs.push(dir);
    const filePath = join(dir, "state.json");
    const { writeFile } = await import("node:fs/promises");
    const legacy = {
      id: "turn:a1:t1", kind: "completed", source: "turn", agentId: "a1", agentTitle: "Agent", provider: null,
      workspaceId: null, workspaceName: null, projectName: null, branch: null, background: false, title: "Turn finished",
      preview: "", body: "", turnId: "t1", requestId: null, permission: null,
      createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", read: false, readAt: null,
    };
    await writeFile(filePath, JSON.stringify({ version: 1, items: [legacy], dismissed: {}, lastTurnItemAt: {} }));
    const store = createInboxStore({ deps, filePath, log: () => {} });
    await store.load();
    assert.equal(store.getSnapshot().items[0].isSubagent, false);
  });
});

describe("race: refresh keeps items that arrive while the agent list is pending", () => {
  it("keeps a permission requested while agents.list() is pending", async () => {
    const { store } = memoryStore();
    // The listing was taken before p-new existed: it reports the agent with no pending requests.
    const agents = [{ agent: { id: "a1", provider: "provider-a", status: "running", pendingPermissions: [] }, project: null }];
    const { paseo, release, started } = gated(fakePaseo({ agents }), { timeline: false, list: true });
    const pending = store.sync(paseo);
    await started;
    await store.onPermissionBefore(fakePaseo(), hookAgent(), { id: "p-new", name: "Bash", kind: "tool" });
    release();
    await pending;
    assert.deepEqual(store.getSnapshot().items.map((item) => item.id), [permissionItemId("a1", "p-new")]);

    // A later listing that still lacks the request is authoritative and prunes it.
    await store.sync(fakePaseo({ agents }));
    assert.equal(store.getSnapshot().items.length, 0);
  });

  it("keeps items of an agent created while agents.list() is pending", async () => {
    const { store } = memoryStore();
    const { paseo, release, started } = gated(fakePaseo({ agents: [] }), { timeline: false, list: true });
    const pending = store.sync(paseo);
    await started;
    await store.onPermissionBefore(fakePaseo(), hookAgent({ id: "fresh" }), { id: "p1", name: "Bash", kind: "tool" });
    release();
    await pending;
    assert.equal(store.getSnapshot().items.length, 1);
  });

  it("still prunes permissions that existed before the sync started", async () => {
    const { store } = memoryStore();
    await store.onPermissionBefore(fakePaseo(), hookAgent(), { id: "old", name: "Bash", kind: "tool" });
    const agents = [{ agent: { id: "a1", provider: "provider-a", status: "running", pendingPermissions: [] }, project: null }];
    const { paseo, release, started } = gated(fakePaseo({ agents }), { timeline: false, list: true });
    const pending = store.sync(paseo);
    await started;
    await store.onPermissionBefore(fakePaseo(), hookAgent(), { id: "new", name: "Bash", kind: "tool" });
    release();
    await pending;
    assert.deepEqual(store.getSnapshot().items.map((item) => item.requestId), ["new"]);
  });
});

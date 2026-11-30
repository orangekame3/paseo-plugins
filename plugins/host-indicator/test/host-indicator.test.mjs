import assert from "node:assert/strict";
import { register } from "node:module";
import { describe, it } from "node:test";

// Paseo's bundler resolves extensionless relative imports; Node does not. Map them to .ts for the
// server modules that import shared helpers.
register(
  "data:text/javascript," +
    encodeURIComponent(`
      export async function resolve(specifier, context, next) {
        if (/^\\.\\.?\\//.test(specifier) && !/\\.[cm]?[jt]sx?$/.test(specifier) && context.parentURL?.endsWith(".ts")) {
          return next(specifier + ".ts", context);
        }
        return next(specifier, context);
      }
    `),
);

const { FALLBACK_HOST_LABEL, HOST_ICONS, HOST_TONES, hostIndicatorSettings, resolveHostLabel } = await import(
  "../shared/settings.ts"
);
const { getHostIdentityRpc, hostIdentitySchema, hostIdentitySubscription } = await import("../shared/contracts.ts");
const { buildHostIdentity, collectHostInfo } = await import("../server/identity.ts");
const { streamHostIdentity } = await import("../server/identity-stream.ts");
const { createIdSync, toAgentPage, toWorkspacePage } = await import("../client/id-sync.ts");

const defaults = () => hostIndicatorSettings.schema.parse({});
const tick = () => new Promise((r) => setImmediate(r));

describe("resolveHostLabel", () => {
  it("prefers the trimmed configured label", () => {
    assert.equal(resolveHostLabel("  Build box  ", "mac.local"), "Build box");
  });

  it("falls back to the trimmed hostname", () => {
    assert.equal(resolveHostLabel("", " mac.local "), "mac.local");
    assert.equal(resolveHostLabel("   ", "mac.local"), "mac.local");
  });

  it("falls back to a generic name when both are blank", () => {
    assert.equal(resolveHostLabel(" ", "  "), FALLBACK_HOST_LABEL);
    assert.equal(FALLBACK_HOST_LABEL, "host");
  });
});

describe("settings schema", () => {
  it("has the documented defaults", () => {
    assert.deepEqual(defaults(), {
      label: "",
      icon: "Server",
      tone: "info",
      showHeaderButton: true,
      showSidebarBadge: true,
      showComposerPill: true,
    });
    assert.equal(hostIndicatorSettings.id, "config");
    assert.equal(hostIndicatorSettings.scope, "host");
  });

  it("keeps settings stored before showComposerPill existed valid", () => {
    const stored = { label: "Box", icon: "Cloud", tone: "warning", showHeaderButton: false, showSidebarBadge: true };
    const parsed = hostIndicatorSettings.schema.safeParse(stored);
    assert.equal(parsed.success, true);
    assert.deepEqual(parsed.data, { ...stored, showComposerPill: true });
    assert.equal(hostIndicatorSettings.schema.parse({ showComposerPill: false }).showComposerPill, false);
  });

  it("accepts every offered icon and tone", () => {
    assert.deepEqual([...HOST_ICONS], ["Server", "Laptop", "Monitor", "Cloud", "Cpu", "Terminal", "Container", "HardDrive"]);
    assert.deepEqual([...HOST_TONES], ["info", "success", "warning", "danger", "muted"]);
    for (const icon of HOST_ICONS) assert.equal(hostIndicatorSettings.schema.safeParse({ icon }).success, true, icon);
    for (const tone of HOST_TONES) assert.equal(hostIndicatorSettings.schema.safeParse({ tone }).success, true, tone);
  });

  it("rejects unknown icons, tones, long labels, and non-boolean switches", () => {
    const bad = [
      { icon: "Rocket" },
      { tone: "accent" },
      { label: "x".repeat(49) },
      { showHeaderButton: "yes" },
      { showSidebarBadge: 1 },
      { showComposerPill: "no" },
      { showComposerPill: null },
    ];
    for (const value of bad) assert.equal(hostIndicatorSettings.schema.safeParse(value).success, false, JSON.stringify(value));
    assert.equal(hostIndicatorSettings.schema.safeParse({ label: "x".repeat(48) }).success, true);
  });
});

describe("contracts", () => {
  it("names the RPC and subscription", () => {
    assert.equal(getHostIdentityRpc.name, "host.identity");
    assert.equal(hostIdentitySubscription.name, "host.identity.watch");
  });
});

describe("server identity", () => {
  const fakeOs = (overrides = {}) => ({
    hostname: () => "studio.local",
    platform: () => "darwin",
    arch: () => "arm64",
    userInfo: () => ({ username: "ada" }),
    ...overrides,
  });

  it("collects host facts", () => {
    assert.deepEqual(collectHostInfo(fakeOs()), {
      hostname: "studio.local",
      platform: "darwin",
      arch: "arm64",
      username: "ada",
    });
  });

  it("falls back to an empty username when userInfo throws", () => {
    const info = collectHostInfo(
      fakeOs({
        userInfo: () => {
          throw new Error("ENOENT: no passwd entry");
        },
      }),
    );
    assert.equal(info.username, "");
    assert.equal(info.hostname, "studio.local");
  });

  it("reads the real os module by default", () => {
    const info = collectHostInfo();
    assert.equal(typeof info.hostname, "string");
    assert.equal(info.platform, process.platform);
    assert.equal(info.arch, process.arch);
  });

  it("uses the hostname when no label is configured", () => {
    const identity = buildHostIdentity(collectHostInfo(fakeOs()), defaults());
    assert.deepEqual(identity, {
      hostname: "studio.local",
      platform: "darwin",
      arch: "arm64",
      username: "ada",
      label: "studio.local",
      icon: "Server",
      tone: "info",
      showHeaderButton: true,
      showSidebarBadge: true,
      showComposerPill: true,
    });
    assert.equal(hostIdentitySchema.safeParse(identity).success, true);
  });

  it("applies configured label and display settings", () => {
    const values = { ...defaults(), label: " GPU box ", icon: "Cloud", tone: "warning", showHeaderButton: false };
    const identity = buildHostIdentity(collectHostInfo(fakeOs()), values);
    assert.equal(identity.label, "GPU box");
    assert.equal(identity.icon, "Cloud");
    assert.equal(identity.tone, "warning");
    assert.equal(identity.showHeaderButton, false);
    assert.equal(identity.showSidebarBadge, true);
    assert.equal(identity.showComposerPill, true);
  });

  it("carries showComposerPill into the identity and its schema", () => {
    const identity = buildHostIdentity(collectHostInfo(fakeOs()), { ...defaults(), showComposerPill: false });
    assert.equal(identity.showComposerPill, false);
    assert.equal(hostIdentitySchema.safeParse(identity).success, true);
    const { showComposerPill: _omitted, ...withoutPill } = identity;
    assert.equal(hostIdentitySchema.safeParse(withoutPill).success, false);
  });

  it("labels an unnamed host generically", () => {
    const identity = buildHostIdentity(collectHostInfo(fakeOs({ hostname: () => "" })), defaults());
    assert.equal(identity.label, "host");
  });
});

describe("identity stream", () => {
  const info = { hostname: "studio.local", platform: "darwin", arch: "arm64", username: "ada" };
  const resolve = (values) => buildHostIdentity(info, values);
  const ready = (patch = {}) => ({ status: "ready", revision: "r", values: { ...defaults(), ...patch } });

  function fakeSource(initial) {
    const listeners = new Set();
    let released = 0;
    return {
      source: {
        read: async () => initial,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
            released += 1;
          };
        },
      },
      emit: (state) => listeners.forEach((listener) => listener(state)),
      get released() {
        return released;
      },
    };
  }

  it("pushes now, re-pushes on change, drops duplicates, and releases on abort", async () => {
    const fake = fakeSource(ready());
    const events = [];
    const controller = new AbortController();
    streamHostIdentity({
      source: fake.source,
      defaults: defaults(),
      resolve,
      push: async (event) => void events.push(event),
      signal: controller.signal,
      log: () => {},
    });
    await tick();
    assert.equal(events.length, 1);
    assert.equal(events[0].label, "studio.local");

    fake.emit(ready({ label: "Studio" }));
    fake.emit(ready({ label: "Studio" }));
    fake.emit(ready({ label: "Studio", showSidebarBadge: false }));
    assert.deepEqual(
      events.slice(1).map((e) => [e.label, e.showSidebarBadge]),
      [
        ["Studio", true],
        ["Studio", false],
      ],
    );

    controller.abort();
    await tick();
    assert.equal(fake.released, 1);
    fake.emit(ready({ label: "After" }));
    assert.equal(events.length, 3);
  });

  it("re-pushes when only showComposerPill changes", async () => {
    const fake = fakeSource(ready());
    const events = [];
    streamHostIdentity({
      source: fake.source,
      defaults: defaults(),
      resolve,
      push: async (event) => void events.push(event),
      signal: new AbortController().signal,
      log: () => {},
    });
    await tick();
    fake.emit(ready({ showComposerPill: false }));
    fake.emit(ready({ showComposerPill: false }));
    fake.emit(ready({ showComposerPill: true }));
    assert.deepEqual(
      events.map((e) => e.showComposerPill),
      [true, false, true],
    );
  });

  it("never attaches a settings listener when the signal is already aborted", async () => {
    let subscribed = 0;
    let reads = 0;
    const source = {
      read: async () => {
        reads += 1;
        return ready();
      },
      subscribe: () => {
        subscribed += 1;
        return () => {};
      },
    };
    const controller = new AbortController();
    controller.abort();
    const events = [];
    streamHostIdentity({
      source,
      defaults: defaults(),
      resolve,
      push: async (event) => void events.push(event),
      signal: controller.signal,
      log: () => {},
    });
    await tick();
    assert.equal(subscribed, 0);
    assert.equal(reads, 0);
    assert.deepEqual(events, []);
  });

  it("falls back to defaults when stored settings are invalid", async () => {
    const fake = fakeSource({ status: "invalid", revision: "r", error: "bad" });
    const events = [];
    streamHostIdentity({
      source: fake.source,
      defaults: defaults(),
      resolve,
      push: async (event) => void events.push(event),
      signal: new AbortController().signal,
      log: () => {},
    });
    await tick();
    assert.equal(events.length, 1);
    assert.equal(events[0].label, "studio.local");
    assert.equal(events[0].icon, "Server");
  });
});

describe("id sync (workspace and agent lists)", () => {
  // Workspace-style pages: the value carries nothing beyond the ID.
  const page = (ids, nextCursor = null) => ({
    entries: ids.map((id) => ({ id, value: true })),
    pageInfo: { hasMore: nextCursor !== null, nextCursor },
  });
  function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  function setup(pages = {}) {
    const added = [];
    const removed = [];
    const fetched = [];
    const controller = new AbortController();
    const sync = createIdSync({
      add: (id) => added.push(id),
      change: () => assert.fail("workspace values never change"),
      remove: (id) => removed.push(id),
      fetchPage: async (cursor) => {
        fetched.push(cursor);
        const next = pages[cursor];
        if (!next) throw new Error(`unexpected cursor ${cursor}`);
        return typeof next === "function" ? next() : next;
      },
      signal: controller.signal,
      log: () => {},
    });
    return { sync, added, removed, fetched, controller };
  }
  const active = (sync) => [...sync.active.keys()].sort();

  it("loads every page and adds a button per workspace", async () => {
    const t = setup({ c1: page(["b1", "b2"], "c2"), c2: page(["c1"]) });
    await t.sync.snapshot(page(["a1", "a2"], "c1"));
    assert.deepEqual(t.fetched, ["c1", "c2"]);
    assert.deepEqual(active(t.sync), ["a1", "a2", "b1", "b2", "c1"]);
    assert.deepEqual(t.removed, []);
  });

  it("removes only workspaces missing from all pages after a reconnect", async () => {
    const t = setup({ c1: page(["b1"]), r1: page(["b1", "new"]) });
    await t.sync.snapshot(page(["a1", "a2"], "c1"));
    // Reconnect: a2 is gone, the survivor b1 sits on the second page.
    await t.sync.snapshot(page(["a1"], "r1"));
    assert.deepEqual(active(t.sync), ["a1", "b1", "new"]);
    assert.deepEqual(t.removed, ["a2"]);
    // No button was removed and re-added.
    assert.equal(t.added.filter((id) => id === "b1").length, 1);
  });

  it("does not remove buttons before the last page arrives", async () => {
    const gate = deferred();
    const t = setup({ c1: page(["a1"]), r1: () => gate.promise });
    await t.sync.snapshot(page(["a0"], "c1"));
    const pending = t.sync.snapshot(page(["a0"], "r1"));
    await tick();
    assert.deepEqual(active(t.sync), ["a0", "a1"]);
    gate.resolve(page(["a1"]));
    await pending;
    assert.deepEqual(active(t.sync), ["a0", "a1"]);
    assert.deepEqual(t.removed, []);
  });

  it("lets a newer snapshot supersede an older one still paging", async () => {
    const slow = deferred();
    const t = setup({ old: () => slow.promise, fresh: page(["y"]) });
    await t.sync.snapshot(page(["keep", "gone"]));
    const older = t.sync.snapshot(page(["keep"], "old"));
    await t.sync.snapshot(page(["keep", "x"], "fresh"));
    assert.deepEqual(active(t.sync), ["keep", "x", "y"]);
    assert.deepEqual(t.removed, ["gone"]);
    // The stale epoch finishes later and must not add or remove anything.
    slow.resolve(page(["stale"]));
    await older;
    assert.deepEqual(active(t.sync), ["keep", "x", "y"]);
    assert.deepEqual(t.removed, ["gone"]);
  });

  it("keeps live updates that arrive while paging", async () => {
    const gate = deferred();
    const t = setup({ c1: () => gate.promise });
    await t.sync.snapshot(page(["a", "b"]));
    const pending = t.sync.snapshot(page(["a"], "c1"));
    t.sync.upsert("created", true); // not on any page yet
    t.sync.delete("a"); // deleted after the first page listed it
    gate.resolve(page(["a", "b"])); // stale page still lists a
    await pending;
    assert.deepEqual(active(t.sync), ["b", "created"]);
    assert.deepEqual(t.removed, ["a"]);
  });

  it("stops paging on abort and adds nothing afterwards", async () => {
    const gate = deferred();
    const t = setup({ c1: () => gate.promise, c2: page(["z"]) });
    const pending = t.sync.snapshot(page(["a"], "c1"));
    t.controller.abort();
    gate.resolve(page(["b"], "c2"));
    await pending;
    assert.deepEqual(t.fetched, ["c1"]);
    assert.deepEqual(active(t.sync), ["a"]);
    await t.sync.snapshot(page(["late"]));
    t.sync.upsert("late2", true);
    assert.deepEqual(active(t.sync), ["a"]);
  });

  it("keeps existing buttons when a page fails to load", async () => {
    const t = setup({ bad: () => Promise.reject(new Error("offline")) });
    await t.sync.snapshot(page(["a", "b"]));
    await t.sync.snapshot(page(["a"], "bad"));
    assert.deepEqual(active(t.sync), ["a", "b"]);
    assert.deepEqual(t.removed, []);
  });

  it("tracks live updates only while a reconciliation is in flight", async () => {
    const gate = deferred();
    const failing = deferred();
    const t = setup({ c1: () => gate.promise, bad: () => failing.promise });

    // Outside any reconciliation nothing is retained.
    t.sync.upsert("x", true);
    t.sync.delete("x");
    assert.equal(t.sync.trackedCount, 0);

    const pending = t.sync.snapshot(page(["a"], "c1"));
    t.sync.delete("gone");
    t.sync.upsert("new", true);
    assert.equal(t.sync.trackedCount, 2);
    gate.resolve(page(["b"]));
    await pending;
    assert.equal(t.sync.trackedCount, 0);
    assert.deepEqual(active(t.sync), ["a", "b", "new"]);

    // Deletes after completion are not retained.
    for (let i = 0; i < 50; i += 1) {
      t.sync.upsert(`w${i}`, true);
      t.sync.delete(`w${i}`);
    }
    assert.equal(t.sync.trackedCount, 0);

    // A failed reconciliation also clears its tracking.
    const failed = t.sync.snapshot(page(["a"], "bad"));
    t.sync.delete("b");
    assert.equal(t.sync.trackedCount, 1);
    failing.reject(new Error("offline"));
    await failed;
    assert.equal(t.sync.trackedCount, 0);
  });

  it("keeps tracking for the newer epoch when an older one finishes late", async () => {
    const slow = deferred();
    const fresh = deferred();
    const t = setup({ old: () => slow.promise, fresh: () => fresh.promise });
    const older = t.sync.snapshot(page(["a"], "old"));
    const newer = t.sync.snapshot(page(["a"], "fresh"));
    t.sync.delete("a");
    slow.resolve(page(["a"]));
    await older;
    assert.equal(t.sync.trackedCount, 1);
    fresh.resolve(page(["a"])); // stale listing of a deleted workspace
    await newer;
    assert.deepEqual(active(t.sync), []);
    assert.equal(t.sync.trackedCount, 0);
  });

  it("maps list pages without side effects", () => {
    const info = { hasMore: true, nextCursor: "c" };
    assert.deepEqual(toWorkspacePage({ entries: [{ id: "w1", name: "x" }], pageInfo: info }), {
      entries: [{ id: "w1", value: true }],
      pageInfo: info,
    });
    assert.deepEqual(
      toAgentPage({
        entries: [
          { agent: { id: "a1", workspaceId: "w1" } },
          { agent: { id: "a2", workspaceId: null } },
          { agent: { id: "a3" } },
        ],
        pageInfo: info,
      }),
      { entries: [{ id: "a1", value: "w1" }], pageInfo: info },
    );
  });

  it("applies upserts and deletes idempotently", async () => {
    const t = setup();
    t.sync.upsert("w", true);
    t.sync.upsert("w", true);
    t.sync.delete("w");
    t.sync.delete("w");
    assert.deepEqual(t.added, ["w"]);
    assert.deepEqual(t.removed, ["w"]);
  });
});

describe("composer pill agent sync", () => {
  const agentPage = (agents, nextCursor = null) =>
    toAgentPage({
      entries: agents.map(([id, workspaceId]) => ({ agent: { id, workspaceId } })),
      pageInfo: { hasMore: nextCursor !== null, nextCursor },
    });
  function deferred() {
    let resolve;
    const promise = new Promise((res) => (resolve = res));
    return { promise, resolve };
  }

  /** Mirrors index.client.tsx: one pill per agent, moved by removing and re-adding it. */
  function setup(pages = {}) {
    const pills = new Map();
    const log = [];
    const sync = createIdSync({
      add: (id, workspaceId) => {
        pills.set(id, workspaceId);
        log.push(["add", id, workspaceId]);
      },
      change: (id, workspaceId) => {
        pills.set(id, workspaceId);
        log.push(["move", id, workspaceId]);
      },
      remove: (id) => {
        pills.delete(id);
        log.push(["remove", id]);
      },
      fetchPage: (cursor) => pages[cursor](),
      signal: new AbortController().signal,
      log: () => {},
    });
    return { sync, pills, log };
  }

  it("regression: a stale page does not undo a live workspace move", async () => {
    const late = deferred();
    const t = setup({ c1: () => late.promise });
    await t.sync.snapshot(agentPage([["agent-1", "old-workspace"]]));
    assert.equal(t.pills.get("agent-1"), "old-workspace");

    // Reconnect: paging is in flight while the agent moves.
    const pending = t.sync.snapshot(agentPage([["other", "w"]], "c1"));
    t.sync.upsert("agent-1", "new-workspace");
    assert.equal(t.pills.get("agent-1"), "new-workspace");

    // The late page was read before the move and still lists the old workspace.
    late.resolve(agentPage([["agent-1", "old-workspace"]]));
    await pending;
    assert.equal(t.pills.get("agent-1"), "new-workspace");
    assert.deepEqual(t.log.filter(([, id]) => id === "agent-1"), [
      ["add", "agent-1", "old-workspace"],
      ["move", "agent-1", "new-workspace"],
    ]);
  });

  it("regression: a superseded epoch's page does not undo a move", async () => {
    const stale = deferred();
    const t = setup({ old: () => stale.promise, fresh: async () => agentPage([["agent-1", "new-workspace"]]) });
    await t.sync.snapshot(agentPage([["agent-1", "old-workspace"]]));
    const older = t.sync.snapshot(agentPage([], "old"));
    await t.sync.snapshot(agentPage([], "fresh"));
    assert.equal(t.pills.get("agent-1"), "new-workspace");
    stale.resolve(agentPage([["agent-1", "old-workspace"]]));
    await older;
    assert.equal(t.pills.get("agent-1"), "new-workspace");
  });

  it("applies a move seen only in a current page", async () => {
    const t = setup({ c1: async () => agentPage([["agent-1", "new-workspace"]]) });
    await t.sync.snapshot(agentPage([["agent-1", "old-workspace"]]));
    await t.sync.snapshot(agentPage([], "c1"));
    assert.equal(t.pills.get("agent-1"), "new-workspace");
    assert.deepEqual(t.log.at(-1), ["move", "agent-1", "new-workspace"]);
  });

  it("drops the pill when an agent leaves its workspace", async () => {
    const t = setup();
    await t.sync.snapshot(agentPage([["agent-1", "w1"]]));
    await t.sync.snapshot(agentPage([["agent-1", null]]));
    assert.equal(t.pills.has("agent-1"), false);
  });

  it("does not move a pill for an unchanged workspace", async () => {
    const t = setup();
    await t.sync.snapshot(agentPage([["agent-1", "w1"]]));
    t.sync.upsert("agent-1", "w1");
    await t.sync.snapshot(agentPage([["agent-1", "w1"]]));
    assert.deepEqual(t.log, [["add", "agent-1", "w1"]]);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPipelineStore, createPipelineStoreRegistry } from "../shared/pipeline-store.ts";

const tick = () => new Promise((resolve) => setImmediate(resolve));

function fakeFeeds({ readyError = null } = {}) {
  const feeds = [];
  const open = (onEvent) => {
    const feed = {
      onEvent,
      released: 0,
      ready: readyError ? Promise.reject(new Error(readyError)) : Promise.resolve(),
      release() {
        feed.released += 1;
      },
    };
    feeds.push(feed);
    return feed;
  };
  return { feeds, open };
}

const run = (runId, status = "running") => ({ runId, status });

describe("pipeline store", () => {
  it("shares one subscription across every holder and releases it with the last one", async () => {
    const { feeds, open } = fakeFeeds();
    const store = createPipelineStore({ open, log: () => {} });
    assert.equal(feeds.length, 0, "nothing opens until a surface needs it");

    const releases = Array.from({ length: 50 }, () => store.acquire());
    assert.equal(feeds.length, 1, "50 badges share one subscription");
    assert.equal(store.holders(), 50);
    assert.equal(store.getState().status, "connecting");
    await tick();
    assert.equal(store.getState().status, "live");

    for (const release of releases.slice(0, 49)) release();
    releases[0](); // releasing twice is a no-op
    assert.equal(store.holders(), 1);
    assert.equal(feeds[0].released, 0);
    releases[49]();
    await tick();
    assert.equal(feeds[0].released, 1);
    assert.equal(store.isOpen(), false);
    assert.equal(store.getState().status, "idle");

    store.acquire();
    assert.equal(feeds.length, 2, "a later holder reopens");
  });

  it("applies the snapshot, merges later changes, and notifies listeners", () => {
    const { feeds, open } = fakeFeeds();
    const store = createPipelineStore({ open, log: () => {} });
    let notified = 0;
    store.subscribe(() => (notified += 1));
    store.acquire();
    feeds[0].onEvent({ kind: "snapshot", workspaces: { a: [run("1")], b: [run("2")] } });
    const before = store.getState().workspaces.b;
    feeds[0].onEvent({ kind: "update", workspaceId: "a", runs: [run("3"), run("1", "approved")] });
    const state = store.getState();
    assert.deepEqual(state.workspaces.a.map((r) => r.runId), ["3", "1"]);
    assert.equal(state.workspaces.b, before, "unchanged workspaces keep their array identity");
    assert.equal(state.status, "live");
    assert.ok(notified >= 3);
  });

  it("clears stale runs when a reconnect snapshot is empty", () => {
    const { feeds, open } = fakeFeeds();
    const store = createPipelineStore({ open, log: () => {} });
    store.acquire();
    feeds[0].onEvent({ kind: "snapshot", workspaces: { a: [run("1", "approved")] } });
    feeds[0].onEvent({ kind: "update", workspaceId: "b", runs: [run("2", "running")] });
    assert.deepEqual(Object.keys(store.getState().workspaces).sort(), ["a", "b"]);
    // Paseo re-subscribes after a reconnect; the restarted daemon knows no runs.
    feeds[0].onEvent({ kind: "snapshot", workspaces: {} });
    assert.deepEqual(store.getState().workspaces, {});
  });

  it("drops workspaces missing from a partial reconnect snapshot", () => {
    const { feeds, open } = fakeFeeds();
    const store = createPipelineStore({ open, log: () => {} });
    store.acquire();
    feeds[0].onEvent({ kind: "snapshot", workspaces: { a: [run("1")], b: [run("2", "running")], c: [run("3")] } });
    feeds[0].onEvent({ kind: "snapshot", workspaces: { a: [run("4", "approved"), run("1")] } });
    const state = store.getState();
    assert.deepEqual(Object.keys(state.workspaces), ["a"]);
    assert.deepEqual(state.workspaces.a.map((r) => r.runId), ["4", "1"]);
  });

  it("ignores events from a released subscription", async () => {
    const { feeds, open } = fakeFeeds();
    const store = createPipelineStore({ open, log: () => {} });
    const release = store.acquire();
    release();
    await tick();
    feeds[0].onEvent({ kind: "snapshot", workspaces: { a: [run("old")] } });
    assert.deepEqual(store.getState().workspaces, {});
  });

  it("reports subscription failures", async () => {
    const { open } = fakeFeeds({ readyError: "refused" });
    const store = createPipelineStore({ open, log: () => {} });
    store.acquire();
    await tick();
    assert.equal(store.getState().status, "error");
    assert.equal(store.getState().error, "refused");
    const throwing = createPipelineStore({
      open: () => {
        throw new Error("no host");
      },
      log: () => {},
    });
    throwing.acquire();
    assert.equal(throwing.getState().status, "error");
  });

  it("keeps display settings without opening the pipeline feed", () => {
    const { feeds, open } = fakeFeeds();
    const store = createPipelineStore({ open, log: () => {} });
    assert.equal(store.getState().display, null);
    let notified = 0;
    store.subscribe(() => (notified += 1));
    store.setDisplay({ showComposerPill: true, showWorkspaceBadges: false, autoOpenPanel: true });
    store.setDisplay({ showComposerPill: true, showWorkspaceBadges: false, autoOpenPanel: true });
    assert.equal(notified, 1, "identical settings notify once");
    assert.equal(store.getState().display.showWorkspaceBadges, false);
    assert.equal(feeds.length, 0, "badges off and no panel means zero pipeline subscriptions");
  });

  it("closes the feed on dispose and ignores later holders", async () => {
    const { feeds, open } = fakeFeeds();
    const store = createPipelineStore({ open, log: () => {} });
    store.acquire();
    store.acquire();
    await store.dispose();
    assert.equal(feeds[0].released, 1);
    assert.equal(store.isOpen(), false);
    store.acquire()();
    assert.equal(feeds.length, 1);
  });
});

describe("pipeline store registry", () => {
  it("keys stores by host API and disposes one or all", async () => {
    const registry = createPipelineStoreRegistry();
    const hostA = {};
    const hostB = {};
    const a = fakeFeeds();
    const b = fakeFeeds();
    const storeA = createPipelineStore({ open: a.open, log: () => {} });
    const storeB = createPipelineStore({ open: b.open, log: () => {} });
    registry.register(hostA, storeA);
    assert.equal(registry.get({}), storeA, "a single store serves unknown keys");
    registry.register(hostB, storeB);
    assert.equal(registry.get(hostB), storeB);
    assert.equal(registry.get({}), null);
    storeA.acquire();
    storeB.acquire();

    await registry.dispose(hostA);
    assert.equal(a.feeds[0].released, 1);
    assert.equal(b.feeds[0].released, 0);
    assert.equal(registry.size(), 1);
    await registry.dispose();
    assert.equal(b.feeds[0].released, 1);
    assert.equal(registry.size(), 0);
  });

  it("replacing a host's store disposes the old one", async () => {
    const registry = createPipelineStoreRegistry();
    const host = {};
    const first = fakeFeeds();
    const old = createPipelineStore({ open: first.open, log: () => {} });
    registry.register(host, old);
    old.acquire();
    registry.register(host, createPipelineStore({ open: fakeFeeds().open, log: () => {} }));
    await tick();
    assert.equal(first.feeds[0].released, 1);
  });
});

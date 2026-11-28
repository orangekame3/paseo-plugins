import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createHostFleetRegistry, createHostFleetStore, INITIAL_FLEET_STATE, reduceFleet } from "../shared/fleet-store-core.ts";

const agent = (id, overrides = {}) => ({ id, provider: "p", status: "idle", ...overrides });
const ids = (state) => [...state.entries.keys()].sort();
const flush = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeSubscription() {
  const observers = new Set();
  const sub = {
    released: 0,
    detached: 0,
    subscribe(observer) {
      observers.add(observer);
      return () => {
        sub.detached += 1;
        observers.delete(observer);
      };
    },
    async release() {
      sub.released += 1;
    },
    push(message) {
      for (const observer of observers) observer.update(message);
    },
    snapshot(entries) {
      for (const observer of observers) observer.snapshot({ entries });
    },
    fail(error) {
      for (const observer of observers) observer.error?.(error);
    },
    get observers() {
      return observers.size;
    },
  };
  return sub;
}

describe("reduceFleet", () => {
  it("replaces entries on snapshot and skips archived agents", () => {
    const state = reduceFleet(INITIAL_FLEET_STATE, {
      type: "snapshot",
      entries: [{ agent: agent("a") }, { agent: agent("b", { archivedAt: "x" }) }],
    });
    assert.equal(state.status, "ready");
    assert.deepEqual(ids(state), ["a"]);
    const next = reduceFleet(state, { type: "snapshot", entries: [{ agent: agent("c") }] });
    assert.deepEqual(ids(next), ["c"]);
  });

  it("upserts, keeps known placement, and removes", () => {
    let state = reduceFleet(INITIAL_FLEET_STATE, {
      type: "snapshot",
      entries: [{ agent: agent("a"), project: { projectName: "Repo" } }],
    });
    state = reduceFleet(state, { type: "agent_update", payload: { kind: "upsert", agent: agent("a", { status: "running" }) } });
    assert.equal(state.entries.get("a").agent.status, "running");
    assert.equal(state.entries.get("a").project.projectName, "Repo");

    state = reduceFleet(state, { type: "agent_update", payload: { kind: "upsert", agent: agent("b"), project: null } });
    assert.deepEqual(ids(state), ["a", "b"]);
    assert.equal(state.entries.get("b").project, null);

    state = reduceFleet(state, { type: "agent_update", payload: { kind: "remove", agentId: "a" } });
    assert.deepEqual(ids(state), ["b"]);

    state = reduceFleet(state, { type: "agent_update", payload: { kind: "upsert", agent: agent("b", { archivedAt: "now" }) } });
    assert.deepEqual(ids(state), []);
  });

  it("returns the same state for no-op updates", () => {
    const state = reduceFleet(INITIAL_FLEET_STATE, { type: "snapshot", entries: [] });
    assert.equal(reduceFleet(state, { type: "agent_update", payload: { kind: "remove", agentId: "missing" } }), state);
    assert.equal(reduceFleet(state, { type: "agent_update", payload: { kind: "unknown" } }), state);
  });

  it("keeps entries while reloading and records errors", () => {
    let state = reduceFleet(INITIAL_FLEET_STATE, { type: "snapshot", entries: [{ agent: agent("a") }] });
    state = reduceFleet(state, { type: "loading" });
    assert.equal(state.status, "loading");
    assert.deepEqual(ids(state), ["a"]);
    state = reduceFleet(state, { type: "error", error: "boom" });
    assert.equal(state.status, "error");
    assert.equal(state.error, "boom");
    assert.deepEqual(ids(state), ["a"]);
  });
});

// ---------------------------------------------------------------------------
// Host store lifecycle

/**
 * A fake host API. Tracks live handles (opened and not yet fully released) and the peak, so tests
 * can prove a host never holds two observations at once.
 */
function fakeHost(label = "api") {
  const host = { label, opens: [], subs: [], live: 0, peakLive: 0, signals: [] };
  host.nextOpen = null; // optional override: (config, signal, sub) => Promise
  host.open = (config, signal) => {
    const sub = fakeSubscription();
    sub.releaseGate = null;
    sub.release = async () => {
      sub.released += 1;
      if (sub.releaseGate) await sub.releaseGate.promise;
      // The handle stops counting as live only once release has fully completed.
      if (sub.released === 1) host.live -= 1;
    };
    host.opens.push(config);
    host.signals.push(signal);
    host.subs.push(sub);
    const finish = () => {
      host.live += 1;
      host.peakLive = Math.max(host.peakLive, host.live);
      return { entries: [{ agent: agent("seed", { status: "idle" }) }], subscription: sub };
    };
    if (host.nextOpen) {
      const custom = host.nextOpen;
      host.nextOpen = null;
      return custom(config, signal, sub, finish);
    }
    return Promise.resolve().then(finish);
  };
  return host;
}

const storeFor = (host, extra = {}) =>
  createHostFleetStore({ releaseDelayMs: 0, open: (config, signal) => host.open(config, signal), ...extra });

const statusOf = (store, id) => store.getState().entries.get(id)?.agent.status;

describe("host store: basic lifecycle", () => {
  it("opens one observation for many subscribers and releases after the last leaves", async () => {
    const host = fakeHost();
    const store = storeFor(host);
    store.upsertSubscriber("a", { api: host, includeBackground: false });
    store.upsertSubscriber("b", { api: host, includeBackground: false });
    store.upsertSubscriber("c", { api: host, includeBackground: false });
    await store.settled();
    assert.equal(host.opens.length, 1);
    assert.equal(store.isOpen(), true);
    assert.equal(store.getState().status, "ready");

    host.subs[0].push({ type: "agent_update", payload: { kind: "upsert", agent: agent("b", { status: "running" }) } });
    assert.equal(statusOf(store, "b"), "running");
    host.subs[0].push({ type: "agent_update", payload: { kind: "remove", agentId: "seed" } });
    assert.deepEqual(ids(store.getState()), ["b"]);
    host.subs[0].push({ type: "workspace_update", payload: { kind: "remove", agentId: "b" } });
    assert.deepEqual(ids(store.getState()), ["b"], "ignores other message types");

    store.removeSubscriber("a");
    store.removeSubscriber("b");
    await store.settled();
    assert.equal(host.subs[0].released, 0);
    store.removeSubscriber("c");
    await store.settled();
    assert.equal(host.subs[0].released, 1);
    assert.equal(host.live, 0);
    assert.equal(store.isOpen(), false);
  });

  it("keeps the observation through the grace period when a surface remounts", async () => {
    const host = fakeHost();
    const timers = [];
    const store = storeFor(host, {
      releaseDelayMs: 1000,
      setTimer: (callback) => timers.push(callback),
      clearTimer: (handle) => (timers[handle - 1] = null),
    });
    store.upsertSubscriber("a", { api: host, includeBackground: false });
    await store.settled();
    store.removeSubscriber("a");
    store.upsertSubscriber("a2", { api: host, includeBackground: false });
    assert.equal(timers[0], null, "remount cancels the pending release");
    store.removeSubscriber("a2");
    await store.settled();
    assert.equal(host.subs[0].released, 0);
    timers.at(-1)();
    await store.settled();
    assert.equal(host.opens.length, 1);
    assert.equal(host.subs[0].released, 1);
  });

  it("waits until some subscriber has read its settings", async () => {
    const host = fakeHost();
    const store = storeFor(host);
    store.upsertSubscriber("loading", { api: host, includeBackground: undefined });
    await store.settled();
    assert.equal(host.opens.length, 0);
    store.upsertSubscriber("ready", { api: host, includeBackground: true });
    await store.settled();
    assert.deepEqual(host.opens.map((config) => config.includeBackground), [true]);
  });
});

describe("host store: replayed events during subscribe (re-review #1)", () => {
  it("keeps a synchronously replayed snapshot and buffered update instead of the older open entries", async () => {
    const host = fakeHost();
    host.nextOpen = (_config, _signal, sub, finish) =>
      Promise.resolve().then(() => {
        const result = finish();
        // The open's own entries are older than what the SDK replays on subscribe.
        result.entries.splice(0, result.entries.length, { agent: agent("x", { status: "idle" }) });
        const base = sub.subscribe.bind(sub);
        sub.subscribe = (observer) => {
          const detach = base(observer);
          observer.snapshot({ entries: [{ agent: agent("x", { status: "running" }) }] });
          observer.update({ type: "agent_update", payload: { kind: "upsert", agent: agent("x", { status: "error" }) } });
          return detach;
        };
        return result;
      });
    const store = storeFor(host);
    store.upsertSubscriber("a", { api: host, includeBackground: false });
    await store.settled();
    assert.equal(statusOf(store, "x"), "error", "not reverted to running or idle");
    assert.equal(store.getState().status, "ready");
  });

  it("applies replayed updates on top of the open entries when no snapshot is replayed", async () => {
    const host = fakeHost();
    host.nextOpen = (_config, _signal, sub, finish) =>
      Promise.resolve().then(() => {
        const result = finish();
        const base = sub.subscribe.bind(sub);
        sub.subscribe = (observer) => {
          const detach = base(observer);
          observer.update({ type: "agent_update", payload: { kind: "upsert", agent: agent("seed", { status: "error" }) } });
          return detach;
        };
        return result;
      });
    const store = storeFor(host);
    store.upsertSubscriber("a", { api: host, includeBackground: false });
    await store.settled();
    assert.equal(statusOf(store, "seed"), "error");
  });
});

describe("host store: attach failures", () => {
  it("turns a throwing subscribe into a retryable error, releases the handle, and leaves no unhandled rejection", async () => {
    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const host = fakeHost();
      host.nextOpen = (_config, _signal, sub, finish) =>
        Promise.resolve().then(() => {
          sub.subscribe = () => {
            throw new Error("Subscription released");
          };
          return finish();
        });
      const store = storeFor(host);
      store.upsertSubscriber("a", { api: host, includeBackground: false });
      await store.settled();
      await flush();
      assert.equal(store.getState().status, "error");
      assert.equal(store.getState().error, "Subscription released");
      assert.equal(store.isOpen(), false);
      assert.equal(host.subs[0].released, 1);
      assert.equal(host.live, 0);
      assert.deepEqual(unhandled, []);

      store.retry();
      await store.settled();
      assert.equal(store.getState().status, "ready");
      assert.equal(store.isOpen(), true);
      assert.equal(host.opens.length, 2);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("releases the handle when the observer errors while attaching", async () => {
    const host = fakeHost();
    host.nextOpen = (_config, _signal, sub, finish) =>
      Promise.resolve().then(() => {
        const base = sub.subscribe.bind(sub);
        sub.subscribe = (observer) => {
          const detach = base(observer);
          observer.error(new Error("lost"));
          return detach;
        };
        return finish();
      });
    const store = storeFor(host);
    store.upsertSubscriber("a", { api: host, includeBackground: false });
    await store.settled();
    assert.equal(store.getState().status, "error");
    assert.equal(host.subs[0].released, 1);
    assert.equal(host.subs[0].detached, 1);
  });

  it("tears down after a live observation error and reopens only on retry", async () => {
    const host = fakeHost();
    const store = storeFor(host);
    store.upsertSubscriber("a", { api: host, includeBackground: false });
    await store.settled();
    host.subs[0].fail(new Error("lost"));
    await store.settled();
    assert.equal(store.getState().status, "error");
    assert.equal(host.subs[0].released, 1);
    assert.equal(host.opens.length, 1, "no automatic reopen loop");
    store.retry();
    await store.settled();
    assert.equal(host.opens.length, 2);
    assert.equal(store.getState().status, "ready");
  });

  it("reports open failures", async () => {
    const host = fakeHost();
    host.nextOpen = () => Promise.reject(new Error("offline"));
    const store = storeFor(host);
    store.upsertSubscriber("a", { api: host, includeBackground: false });
    await store.settled();
    assert.equal(store.getState().status, "error");
    assert.equal(store.getState().error, "offline");
  });
});

describe("host store: render-safe reads and committed owners (re-review #2)", () => {
  it("registry lookups during render never notify or dispose", async () => {
    const host = fakeHost();
    const registry = createHostFleetRegistry(() => storeFor(host));
    const store = registry.get("h");
    let notified = 0;
    store.subscribe(() => (notified += 1));
    store.upsertSubscriber("a", { api: host, includeBackground: false });
    await store.settled();
    const before = notified;
    for (let i = 0; i < 10; i += 1) assert.equal(registry.get("h"), store);
    store.getState();
    store.subscribe(() => {})();
    assert.equal(notified, before, "reads cause no notifications");
    assert.equal(store.isOpen(), true);
    assert.equal(host.subs[0].released, 0, "reads never dispose the active source");
    assert.equal(registry.size(), 1);
  });

  it("alternating ready and loading subscribers create one source and one subscription", async () => {
    const host = fakeHost();
    const registry = createHostFleetRegistry(() => storeFor(host));
    for (let i = 0; i < 4; i += 1) {
      // Alternating renders: one surface has settings (true), the other is still loading.
      const store = registry.get("h");
      if (i % 2 === 0) store.upsertSubscriber("ready", { api: host, includeBackground: true });
      else store.upsertSubscriber("loading", { api: host, includeBackground: undefined });
      await store.settled();
    }
    assert.equal(registry.size(), 1);
    assert.equal(host.opens.length, 1);
    assert.equal(host.opens[0].includeBackground, true);
    assert.equal(host.peakLive, 1);
  });

  it("follows the latest committed Paseo API, releasing the old one first", async () => {
    const oldApi = fakeHost("old");
    const newApi = fakeHost("new");
    const store = createHostFleetStore({ releaseDelayMs: 0, open: (config, signal) => config.api.open(config, signal) });
    store.upsertSubscriber("a", { api: oldApi, includeBackground: false });
    await store.settled();
    store.upsertSubscriber("a", { api: newApi, includeBackground: false });
    await store.settled();
    assert.equal(oldApi.subs[0].released, 1);
    assert.equal(oldApi.live, 0);
    assert.equal(newApi.opens.length, 1);
    assert.equal(store.isOpen(), true);
    await store.dispose();
    assert.equal(newApi.live, 0);
  });
});

describe("host store: serialized replacement (re-review #3)", () => {
  it("does not open the new config until the previous release resolves", async () => {
    const host = fakeHost();
    const store = storeFor(host);
    store.upsertSubscriber("a", { api: host, includeBackground: false });
    await store.settled();
    const gate = deferred();
    host.subs[0].releaseGate = gate;

    store.upsertSubscriber("a", { api: host, includeBackground: true });
    for (let i = 0; i < 5; i += 1) await flush();
    assert.equal(host.subs[0].released, 1, "release started");
    assert.equal(host.opens.length, 1, "new open waits for release");
    assert.equal(host.peakLive, 1);

    // Config flips again while releasing; the loop must re-check after the await.
    store.upsertSubscriber("a", { api: host, includeBackground: false });
    store.upsertSubscriber("a", { api: host, includeBackground: true });
    gate.resolve();
    await store.settled();
    assert.deepEqual(host.opens.map((config) => config.includeBackground), [false, true]);
    assert.equal(host.peakLive, 1);
    assert.equal(host.live, 1);
  });

  it("aborts a pending open that is no longer wanted and releases what it returns", async () => {
    const host = fakeHost();
    const gate = deferred();
    host.nextOpen = (_config, _signal, _sub, finish) => gate.promise.then(finish);
    const store = storeFor(host);
    store.upsertSubscriber("a", { api: host, includeBackground: false });
    await flush();
    store.upsertSubscriber("a", { api: host, includeBackground: true });
    assert.equal(host.signals[0].aborted, true);
    assert.equal(host.opens.length, 1);
    gate.resolve();
    await store.settled();
    assert.equal(host.subs[0].released, 1);
    assert.deepEqual(host.opens.map((config) => config.includeBackground), [false, true]);
    assert.equal(host.peakLive, 1);
  });
});

describe("host store: disposal", () => {
  it("await dispose() waits for a deferred release", async () => {
    const host = fakeHost();
    const store = storeFor(host);
    store.upsertSubscriber("a", { api: host, includeBackground: false });
    await store.settled();
    const gate = deferred();
    host.subs[0].releaseGate = gate;
    let done = false;
    const disposing = store.dispose().then(() => (done = true));
    for (let i = 0; i < 5; i += 1) await flush();
    assert.equal(host.subs[0].released, 1);
    assert.equal(done, false);
    gate.resolve();
    await disposing;
    assert.equal(done, true);
    assert.equal(host.live, 0);
    assert.equal(store.getState(), INITIAL_FLEET_STATE);
  });

  it("ignores subscribers after dispose", async () => {
    const host = fakeHost();
    const store = storeFor(host);
    await store.dispose();
    store.upsertSubscriber("a", { api: host, includeBackground: false });
    await store.settled();
    assert.equal(host.opens.length, 0);
  });

  it("registry disposeAll waits for every host", async () => {
    const host = fakeHost();
    const registry = createHostFleetRegistry(() => storeFor(host));
    registry.get("h1").upsertSubscriber("a", { api: host, includeBackground: false });
    registry.get("h2").upsertSubscriber("a", { api: host, includeBackground: false });
    await registry.get("h1").settled();
    await registry.get("h2").settled();
    assert.equal(host.live, 2);
    const gate = deferred();
    host.subs[1].releaseGate = gate;
    let done = false;
    const disposing = registry.disposeAll().then(() => (done = true));
    for (let i = 0; i < 5; i += 1) await flush();
    assert.equal(done, false);
    gate.resolve();
    await disposing;
    assert.equal(host.live, 0);
    assert.equal(registry.size(), 0);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createContextController } from "../client/context-controller.ts";
import { createIdSync } from "../client/id-sync.ts";
import { streamContextSettings } from "../server/settings-stream.ts";
import {
  formatContextLabel,
  formatContextTitle,
  sameAgentContext,
  sameContext,
  toAgentContextPage,
  toWorkspaceContextPage,
} from "../shared/context-format.ts";

const settings = (patch = {}) => ({
  showHeaderButton: true,
  showComposerPill: true,
  showWorkspaceName: true,
  showBranch: true,
  maxLabelLength: 48,
  ...patch,
});
const info = (projectName, workspaceName = "", branch = "", directory = "") => ({
  projectName,
  workspaceName,
  branch,
  directory,
});
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Fake Paseo button registry that records every call. */
function fakeButtons() {
  const live = new Map();
  const log = [];
  let next = 0;
  const create = (kind, key, workspaceId, presentation) => {
    const id = `${kind}#${++next}`;
    const entry = { id, kind, key, workspaceId, state: { ...presentation }, removed: false, updates: 0 };
    live.set(id, entry);
    log.push(["add", kind, key]);
    return {
      update(patch) {
        if (entry.removed) return;
        entry.updates += 1;
        Object.assign(entry.state, patch);
      },
      remove() {
        if (entry.removed) return;
        entry.removed = true;
        live.delete(id);
        log.push(["remove", kind, key]);
      },
    };
  };
  const find = (kind, key) => [...live.values()].find((entry) => entry.kind === kind && entry.key === key);
  return {
    live,
    log,
    header: (key) => find("header", key),
    pill: (key) => find("pill", key),
    count: (kind) => [...live.values()].filter((entry) => entry.kind === kind).length,
    createHeader: (workspaceId, presentation) => create("header", workspaceId, workspaceId, presentation),
    createPill: (agentId, workspaceId, presentation) => create("pill", agentId, workspaceId, presentation),
  };
}

function controllerWith(buttons, overrides = {}) {
  const icons = new Map();
  return createContextController({
    createHeader: buttons.createHeader,
    createPill: buttons.createPill,
    describe: (value, current) => ({ label: formatContextLabel(value, current), title: formatContextTitle(value) }),
    // Stable icon per project, like the real cache.
    iconFor: (value) => {
      const key = value.projectName || "?";
      if (!icons.has(key)) icons.set(key, { icon: key });
      return icons.get(key);
    },
    ...overrides,
  });
}

describe("context controller", () => {
  it("adds hidden buttons until settings arrive, then labels and shows them", () => {
    const buttons = fakeButtons();
    const controller = controllerWith(buttons);
    controller.setWorkspace("w1", info("paseo-plugins", "feat-inbox", "feat/inbox", "/wt/feat-inbox"));
    controller.setAgent("a1", { workspaceId: "w1", fallback: info("", "", "", "/wt/feat-inbox") });
    assert.equal(buttons.header("w1").state.visible, false);
    assert.equal(buttons.pill("a1").state.visible, false);

    controller.setSettings(settings());
    assert.deepEqual(
      { label: buttons.header("w1").state.label, visible: buttons.header("w1").state.visible },
      { label: "paseo-plugins / feat-inbox @ feat/inbox", visible: true },
    );
    assert.equal(buttons.pill("a1").state.label, "paseo-plugins / feat-inbox @ feat/inbox");
    assert.equal(buttons.pill("a1").state.title, "paseo-plugins / feat-inbox @ feat/inbox (/wt/feat-inbox)");
    assert.deepEqual(buttons.pill("a1").state.icon, { icon: "paseo-plugins" });
  });

  it("updates header and pills when the workspace branch or name changes", () => {
    const buttons = fakeButtons();
    const controller = controllerWith(buttons);
    controller.setSettings(settings());
    controller.setWorkspace("w1", info("app", "", "main"));
    controller.setAgent("a1", { workspaceId: "w1", fallback: info("") });
    controller.setAgent("a2", { workspaceId: "w2", fallback: info("other", "", "dev") });

    controller.setWorkspace("w1", info("app", "", "feat/x"));
    assert.equal(buttons.header("w1").state.label, "app @ feat/x");
    assert.equal(buttons.pill("a1").state.label, "app @ feat/x");
    assert.equal(buttons.pill("a2").state.label, "other @ dev");
    assert.equal(buttons.pill("a2").updates, 0, "pills of other workspaces are untouched");
    assert.equal(buttons.count("header"), 1);
  });

  it("skips redundant updates", () => {
    const buttons = fakeButtons();
    const controller = controllerWith(buttons);
    controller.setSettings(settings());
    controller.setWorkspace("w1", info("app", "", "main"));
    controller.setWorkspace("w1", info("app", "", "main"));
    controller.setSettings(settings());
    assert.equal(buttons.header("w1").updates, 0);
  });

  it("uses the agent's own placement until its workspace is known, and after it is removed", () => {
    const buttons = fakeButtons();
    const controller = controllerWith(buttons);
    controller.setSettings(settings());
    controller.setAgent("a1", { workspaceId: "w1", fallback: info("placed", "", "dev") });
    assert.equal(buttons.pill("a1").state.label, "placed @ dev");
    controller.setWorkspace("w1", info("real", "", "main"));
    assert.equal(buttons.pill("a1").state.label, "real @ main");
    controller.removeWorkspace("w1");
    assert.equal(buttons.header("w1"), undefined);
    assert.equal(buttons.pill("a1").state.label, "placed @ dev");
  });

  it("moves a pill when its agent changes workspace and removes it on archive", () => {
    const buttons = fakeButtons();
    const controller = controllerWith(buttons);
    controller.setSettings(settings());
    controller.setWorkspace("w1", info("one"));
    controller.setWorkspace("w2", info("two"));
    controller.setAgent("a1", { workspaceId: "w1", fallback: info("") });
    const first = buttons.pill("a1");
    controller.setAgent("a1", { workspaceId: "w2", fallback: info("") });
    assert.equal(first.removed, true);
    assert.equal(buttons.pill("a1").workspaceId, "w2");
    assert.equal(buttons.pill("a1").state.label, "two");
    controller.removeAgent("a1");
    assert.equal(buttons.count("pill"), 0);
    controller.removeAgent("a1");
    assert.equal(controller.pillCount, 0);
  });

  it("toggles visibility per surface and relabels on format settings", () => {
    const buttons = fakeButtons();
    const controller = controllerWith(buttons);
    controller.setSettings(settings());
    controller.setWorkspace("w1", info("paseo-plugins", "feat-inbox", "feat/inbox"));
    controller.setAgent("a1", { workspaceId: "w1", fallback: info("") });

    controller.setSettings(settings({ showHeaderButton: false }));
    assert.equal(buttons.header("w1").state.visible, false);
    assert.equal(buttons.pill("a1").state.visible, true);

    controller.setSettings(settings({ showHeaderButton: false, showComposerPill: false }));
    assert.equal(buttons.pill("a1").state.visible, false);

    controller.setSettings(settings({ showBranch: false, showWorkspaceName: false }));
    assert.equal(buttons.header("w1").state.visible, true);
    assert.equal(buttons.header("w1").state.label, "paseo-plugins");
    assert.equal(buttons.pill("a1").state.label, "paseo-plugins");
    // Toggling never leaks or re-creates registrations.
    assert.equal(buttons.count("header"), 1);
    assert.equal(buttons.count("pill"), 1);
    assert.equal(buttons.log.filter(([op]) => op === "add").length, 2);
  });

  it("works without header button support and removes everything on dispose", () => {
    const buttons = fakeButtons();
    const controller = controllerWith(buttons, { createHeader: undefined });
    controller.setSettings(settings());
    controller.setWorkspace("w1", info("one"));
    controller.setAgent("a1", { workspaceId: "w1", fallback: info("") });
    controller.setAgent("a2", { workspaceId: "w1", fallback: info("") });
    assert.equal(controller.headerCount, 0);
    assert.equal(buttons.pill("a1").state.label, "one");
    controller.dispose();
    assert.equal(buttons.live.size, 0);
    controller.setAgent("a3", { workspaceId: "w1", fallback: info("") });
    assert.equal(buttons.live.size, 0, "no registrations after dispose");
  });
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

const workspacePage = (entries, nextCursor = null) =>
  toWorkspaceContextPage({
    entries: entries.map(([id, projectDisplayName, branch = null]) => ({
      id,
      name: id,
      projectDisplayName,
      gitRuntime: { currentBranch: branch },
    })),
    pageInfo: { hasMore: nextCursor !== null, nextCursor },
  });

describe("paged reconciliation into the controller", () => {
  function wire({ pages = {} } = {}) {
    const buttons = fakeButtons();
    const controller = controllerWith(buttons);
    controller.setSettings(settings());
    const controllerAbort = new AbortController();
    const fetches = [];
    const workspaces = createIdSync({
      add: (id, value) => controller.setWorkspace(id, value),
      change: (id, value) => controller.setWorkspace(id, value),
      remove: (id) => controller.removeWorkspace(id),
      equals: sameContext,
      fetchPage: (cursor) => {
        fetches.push(cursor);
        return pages[cursor] ?? Promise.reject(new Error(`no page ${cursor}`));
      },
      signal: controllerAbort.signal,
      log: () => {},
    });
    const agents = createIdSync({
      add: (id, value) => controller.setAgent(id, value),
      change: (id, value) => controller.setAgent(id, value),
      remove: (id) => controller.removeAgent(id),
      equals: sameAgentContext,
      fetchPage: () => Promise.reject(new Error("single page")),
      signal: controllerAbort.signal,
      log: () => {},
    });
    return { buttons, controller, workspaces, agents, fetches, abort: () => controllerAbort.abort() };
  }

  it("loads every page and adds a header button per workspace", async () => {
    const second = deferred();
    const { buttons, workspaces, fetches } = wire({ pages: { c1: second.promise } });
    const done = workspaces.snapshot(workspacePage([["w1", "one", "main"]], "c1"));
    second.resolve(workspacePage([["w2", "two", "dev"]]));
    await done;
    assert.deepEqual(fetches, ["c1"]);
    assert.equal(buttons.header("w1").state.label, "one / w1 @ main");
    assert.equal(buttons.header("w2").state.label, "two / w2 @ dev");
  });

  it("removes workspaces missing from a reconnect snapshot and keeps live-updated ones", async () => {
    const gate = deferred();
    const { buttons, workspaces } = wire({ pages: { c1: gate.promise } });
    await workspaces.snapshot(workspacePage([["w1", "one"], ["w2", "two"], ["w3", "three"]]));
    assert.equal(buttons.count("header"), 3);

    // Reconnect: first page lists w1 only; while page 2 loads, w4 is created and w1's branch changes.
    const done = workspaces.snapshot(workspacePage([["w1", "one"]], "c1"));
    workspaces.upsert("w4", info("four"));
    workspaces.upsert("w1", info("one", "w1", "feat/live"));
    gate.resolve(workspacePage([["w2", "two"], ["w1", "one"]]));
    await done;

    assert.ok(buttons.header("w2"));
    assert.equal(buttons.header("w3"), undefined, "w3 vanished while offline");
    assert.ok(buttons.header("w4"), "created during paging");
    assert.equal(buttons.header("w1").state.label, "one / w1 @ feat/live", "late page does not revert a live update");
  });

  it("keeps buttons when a page fails to load", async () => {
    const { buttons, workspaces } = wire();
    await workspaces.snapshot(workspacePage([["w1", "one"], ["w2", "two"]]));
    await workspaces.snapshot(workspacePage([["w1", "one"]], "missing"));
    assert.equal(buttons.count("header"), 2);
  });

  it("reconciles agent pills from snapshots and live updates", async () => {
    const { buttons, workspaces, agents } = wire();
    await workspaces.snapshot(workspacePage([["w1", "one", "main"]]));
    await agents.snapshot(
      toAgentContextPage({
        entries: [
          { agent: { id: "a1", workspaceId: "w1", status: "idle" } },
          { agent: { id: "a2", workspaceId: "w1", status: "running" } },
          { agent: { id: "gone", workspaceId: "w1", archivedAt: "2026-11-01" } },
        ],
        pageInfo: { hasMore: false, nextCursor: null },
      }),
    );
    assert.equal(buttons.count("pill"), 2);
    assert.equal(buttons.pill("a1").state.label, "one / w1 @ main");

    // Agent a2 is archived, a1 is unchanged, a3 appears: the next snapshot reflects all of it.
    await agents.snapshot(
      toAgentContextPage({
        entries: [
          { agent: { id: "a1", workspaceId: "w1", status: "idle" } },
          { agent: { id: "a3", workspaceId: "w1", status: "idle" } },
        ],
        pageInfo: { hasMore: false, nextCursor: null },
      }),
    );
    assert.equal(buttons.pill("a2"), undefined);
    assert.ok(buttons.pill("a3"));
    assert.equal(buttons.log.filter(([op, kind, key]) => op === "add" && kind === "pill" && key === "a1").length, 1);

    agents.delete("a1");
    assert.equal(buttons.pill("a1"), undefined);
  });

  it("stops applying pages after abort", async () => {
    const gate = deferred();
    const { buttons, workspaces, abort } = wire({ pages: { c1: gate.promise } });
    const done = workspaces.snapshot(workspacePage([["w1", "one"]], "c1"));
    abort();
    gate.resolve(workspacePage([["w2", "two"]]));
    await done;
    assert.equal(buttons.header("w2"), undefined);
  });
});

describe("settings stream", () => {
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
  const ready = (patch) => ({ status: "ready", revision: "r", values: settings(patch) });

  it("pushes current settings, then distinct changes, and releases on abort", async () => {
    const fake = fakeSource(ready());
    const events = [];
    const controller = new AbortController();
    streamContextSettings(fake.source, settings(), async (event) => void events.push(event), controller.signal, () => {});
    await tick();
    assert.deepEqual(events, [settings()]);
    fake.emit(ready({ showBranch: false }));
    fake.emit(ready({ showBranch: false }));
    fake.emit(ready({ maxLabelLength: 24 }));
    assert.deepEqual(events.slice(1), [settings({ showBranch: false }), settings({ maxLabelLength: 24 })]);
    controller.abort();
    await tick();
    assert.equal(fake.released, 1);
    fake.emit(ready({ showHeaderButton: false }));
    assert.equal(events.length, 3);
  });

  it("registers no listener and pushes nothing when the signal is already aborted", async () => {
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
    streamContextSettings(source, settings(), async (event) => void events.push(event), controller.signal, () => {});
    await tick();
    assert.equal(subscribed, 0);
    assert.equal(reads, 0);
    assert.deepEqual(events, []);
  });

  it("falls back to defaults for invalid or unreadable settings", async () => {
    const events = [];
    const fallback = settings();
    streamContextSettings(
      fakeSource({ status: "invalid", revision: "r", error: "bad" }).source,
      fallback,
      async (event) => void events.push(event),
      new AbortController().signal,
      () => {},
    );
    const failing = {
      read: async () => {
        throw new Error("boom");
      },
      subscribe: () => () => {},
    };
    streamContextSettings(failing, fallback, async (event) => void events.push(event), new AbortController().signal, () => {});
    await tick();
    assert.deepEqual(events, [fallback, fallback]);
  });

  it("lets a change that beats the initial read win", async () => {
    const read = deferred();
    const listeners = new Set();
    const source = { read: () => read.promise, subscribe: (l) => (listeners.add(l), () => listeners.delete(l)) };
    const events = [];
    streamContextSettings(source, settings(), async (event) => void events.push(event), new AbortController().signal, () => {});
    listeners.forEach((l) => l(ready({ showComposerPill: false })));
    read.resolve(ready());
    await tick();
    assert.deepEqual(events, [settings({ showComposerPill: false })]);
  });
});

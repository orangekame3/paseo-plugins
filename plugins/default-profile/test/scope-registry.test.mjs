import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createScopeRegistry, runAutoApply } from "../shared/scope-registry.ts";
import {
  createAutoApplyDriver,
  isHydrated,
  profileMatchesComposer,
  providerDefaultsForApply,
  snapshotAgent,
} from "../shared/profile-helpers.ts";
import { agent, deferred, fakeComposer, userEdit } from "./fake-composer.mjs";

const GRACE = 2000;
const SESSION = 60_000;

const profile = {
  id: "p",
  name: "P",
  provider: "provider-b",
  model: "model-x",
  modeId: "plan",
  thinkingOptionId: "high",
};

function setup() {
  let now = 0;
  const registry = createScopeRegistry({ now: () => now, graceMs: GRACE, sessionMs: SESSION });
  return { registry, advance: (ms) => (now += ms) };
}

/** Plain state for registry-only tests. */
const st = (snapshot, hydrated = true) => ({ snapshot, hydrated });

const read = (composer) => ({ snapshot: snapshotAgent(composer.agent), hydrated: isHydrated(composer.agent) });

/**
 * One mounted copy of the composer item, wired the way `client/composer-default.tsx` wires it:
 * attach, subscribe for takeover, observe on every change, try to apply, detach on unmount.
 */
function mountCopy(registry, key, composer, profileToApply = profile, extra = {}) {
  const handle = registry.attach(key, read(composer));
  const runs = [];
  const tryApply = () => {
    const run = runAutoApply(handle, createAutoApplyDriver(() => composer, profileToApply, extra));
    if (run) runs.push(run);
    return run;
  };
  const unsubscribe = registry.subscribe(key, tryApply);
  return {
    handle,
    runs,
    tryApply,
    observe: () => handle.observe(read(composer)),
    unmount() {
      unsubscribe();
      handle.detach(read(composer));
    },
  };
}

describe("hydration and manual edits (finding #1)", () => {
  it("applies immediately when the composer is already hydrated", async () => {
    const { registry } = setup();
    const { composer } = fakeComposer(agent());
    const copy = mountCopy(registry, "k", composer);
    assert.equal(await copy.tryApply(), "completed");
    assert.equal(copy.handle.status(), "applied");
    assert.equal(profileMatchesComposer(profile, composer.agent), true);
  });

  it("waits while unhydrated and treats hydration as host initialization, not a user edit", async () => {
    const { registry } = setup();
    const { composer } = fakeComposer(agent({ provider: null, model: null, mode: null, thinking: null }));
    const copy = mountCopy(registry, "k", composer);
    assert.equal(copy.tryApply(), null);
    assert.equal(copy.handle.status(), "pending");
    // Paseo loads the project's last selection.
    userEdit(composer, agent());
    copy.observe();
    assert.equal(copy.handle.status(), "pending");
    assert.equal(await copy.tryApply(), "completed");
  });

  it("a built-in edit right after hydration (before settings load) cancels the auto-apply", () => {
    const { registry, advance } = setup();
    const { composer, calls } = fakeComposer(agent());
    const copy = mountCopy(registry, "k", composer);
    advance(50);
    userEdit(composer, { model: "user-model" });
    copy.observe();
    assert.equal(copy.handle.status(), "user-touched");
    advance(50);
    assert.equal(copy.tryApply(), null);
    assert.deepEqual(calls, []);
    assert.equal(composer.agent.model, "user-model");
  });

  it("an options-only built-in edit cancels the auto-apply even if it was not observed", () => {
    const { registry } = setup();
    const { composer, calls } = fakeComposer(agent());
    const copy = mountCopy(registry, "k", composer);
    userEdit(composer, { options: { fast: true } });
    assert.equal(copy.tryApply(), null);
    assert.equal(copy.handle.status(), "user-touched");
    assert.deepEqual(calls, []);
  });

  it("a built-in edit seen by another copy cancels this copy's pending apply", () => {
    const { registry } = setup();
    const { composer } = fakeComposer(agent());
    const inline = mountCopy(registry, "k", composer);
    const sheet = mountCopy(registry, "k", composer);
    userEdit(composer, { mode: "user-mode" });
    sheet.observe();
    assert.equal(inline.tryApply(), null);
    assert.equal(inline.handle.status(), "user-touched");
  });

  it("a built-in edit while setProvider is awaiting aborts later setters and marks the scope", async () => {
    const { registry } = setup();
    const { composer, calls } = fakeComposer(agent(), {
      setProvider: async (_p, c) => userEdit(c, { provider: "provider-c" }),
    });
    const copy = mountCopy(registry, "k", composer);
    assert.equal(await copy.tryApply(), "user-touched");
    assert.deepEqual(calls.map(([name]) => name), ["setProvider"]);
    assert.equal(copy.handle.status(), "user-touched");
    assert.equal(copy.tryApply(), null);
  });

  it("a built-in edit while setModel is awaiting aborts later setters and marks the scope", async () => {
    const { registry } = setup();
    const entered = deferred();
    const gate = deferred();
    const { composer, calls } = fakeComposer(agent(), {
      setModel: async () => {
        entered.resolve();
        await gate.promise;
      },
    });
    const copy = mountCopy(registry, "k", composer);
    const run = copy.tryApply();
    await entered.promise;
    userEdit(composer, { model: "user-model" });
    copy.observe();
    gate.resolve();
    assert.equal(await run, "user-touched");
    assert.deepEqual(calls.map(([name]) => name), ["setProvider", "setModel"]);
    assert.equal(composer.agent.model, "user-model");
  });

  it("our own setter changes are not mistaken for user edits", async () => {
    const { registry } = setup();
    const { composer } = fakeComposer(agent(), {
      setProvider: async () => {
        copy.observe();
      },
      setModel: async () => {
        copy.observe();
      },
    });
    const copy = mountCopy(registry, "k", composer);
    assert.equal(await copy.tryApply(), "completed");
    assert.equal(copy.handle.status(), "applied");
  });

  it("an explicit choice in one copy cancels a running apply in another copy", async () => {
    const { registry } = setup();
    const gate = deferred();
    const { composer, calls } = fakeComposer(agent(), { setProvider: () => gate.promise });
    const inline = mountCopy(registry, "k", composer);
    const sheet = mountCopy(registry, "k", composer);
    const run = inline.tryApply();
    sheet.handle.beginExplicit();
    gate.resolve();
    assert.equal(await run, "interrupted");
    assert.deepEqual(calls.map(([name]) => name), ["setProvider"]);
    assert.equal(inline.handle.status(), "user-touched");
  });
});

describe("mid-apply manual edit probes (finding #1)", () => {
  const withOptions = { ...profile, options: { fast: true } };
  const names = (calls) => calls.map(([name]) => name);

  it("probe 1: choosing a model while setProvider awaits is kept and setModel is not called", async () => {
    const { registry } = setup();
    const { composer, calls } = fakeComposer(agent(), {
      setProvider: async (_p, c) => userEdit(c, { model: "user-model" }),
    });
    const copy = mountCopy(registry, "k", composer);
    assert.equal(await copy.tryApply(), "user-touched");
    assert.deepEqual(names(calls), ["setProvider"]);
    assert.equal(composer.agent.model, "user-model");
    assert.equal(copy.handle.status(), "user-touched");
  });

  it("probe 2: changing options while setModel awaits is kept and setOptions is not called", async () => {
    const { registry } = setup();
    const entered = deferred();
    const gate = deferred();
    const { composer, calls } = fakeComposer(agent(), {
      setModel: async () => {
        entered.resolve();
        await gate.promise;
      },
    });
    const copy = mountCopy(registry, "k", composer, withOptions);
    const run = copy.tryApply();
    await entered.promise;
    userEdit(composer, { options: { fast: false } });
    gate.resolve();
    assert.equal(await run, "user-touched");
    assert.equal(names(calls).includes("setOptions"), false);
    assert.deepEqual(composer.agent.options, { fast: false });
    assert.equal(copy.handle.status(), "user-touched");
  });

  it("probe 3: switching back to the original provider while setProvider awaits stops all later setters", async () => {
    const { registry } = setup();
    const { composer, calls } = fakeComposer(agent(), {
      setProvider: async (_p, c) => userEdit(c, { provider: "provider-a" }),
    });
    const copy = mountCopy(registry, "k", composer, withOptions);
    assert.equal(await copy.tryApply(), "user-touched");
    assert.deepEqual(names(calls), ["setProvider"]);
    assert.equal(composer.agent.provider, "provider-a");
    assert.equal(copy.handle.status(), "user-touched");
  });

  it("a provider reset matching providerDefaults.model still proceeds to apply profile.model", async () => {
    const { registry } = setup();
    const reset = { model: "provider-default-model" };
    const { composer, calls } = fakeComposer(agent(), {}, {}, reset);
    const copy = mountCopy(registry, "k", composer, withOptions, {
      providerDefaults: { model: "provider-default-model" },
    });
    assert.equal(await copy.tryApply(), "completed");
    assert.deepEqual(names(calls), ["setProvider", "setModel", "setMode", "setThinking", "setOptions"]);
    assert.equal(composer.agent.model, "model-x");
    assert.equal(copy.handle.status(), "applied");
  });
});

describe("provider defaults loading (orchestrator finding #2)", () => {
  const reset = { model: "default-model" };
  const names = (calls) => calls.map(([name]) => name);
  /** Runs one copy with what `providerDefaultsForApply` resolves for `state`, like the component. */
  const applyWith = (state, composer) => {
    const { registry } = setup();
    const resolved = providerDefaultsForApply(state, profile.provider);
    if (!resolved.ready) return { resolved, run: null };
    const copy = mountCopy(registry, "k", composer, profile, {
      providerDefaults: resolved.providerDefaults,
      providerDefaultsUnavailable: resolved.providerDefaultsUnavailable,
    });
    return { resolved, copy, run: copy.tryApply() };
  };

  it("waits while the snapshot is pending, then applies through a reset to the provider default", async () => {
    const { composer, calls } = fakeComposer(agent(), {}, {}, reset);
    const pending = applyWith({ defaultsByProvider: {}, isReady: false, isError: false }, composer);
    assert.equal(pending.resolved.ready, false);
    assert.equal(pending.run, null);
    assert.deepEqual(calls, []);

    const loaded = applyWith(
      { defaultsByProvider: { "provider-b": { model: "default-model" } }, isReady: true, isError: false },
      composer,
    );
    assert.equal(await loaded.run, "completed");
    assert.deepEqual(names(calls), ["setProvider", "setModel", "setMode", "setThinking"]);
    assert.equal(composer.agent.model, "model-x");
    assert.equal(loaded.copy.handle.status(), "applied");
  });

  it("without waiting, the same reset would be judged a user edit", async () => {
    const { composer, calls } = fakeComposer(agent(), {}, {}, reset);
    const { registry } = setup();
    const copy = mountCopy(registry, "k", composer);
    assert.equal(await copy.tryApply(), "user-touched");
    assert.deepEqual(names(calls), ["setProvider"]);
  });

  it("falls back to unavailable defaults when the snapshot fails, accepting provider resets", async () => {
    const failed = { defaultsByProvider: {}, isReady: true, isError: true };
    assert.deepEqual(providerDefaultsForApply(failed, "provider-b"), { ready: true, providerDefaultsUnavailable: true });
    const { composer, calls } = fakeComposer(agent(), {}, {}, { model: "default-model", mode: "x", thinking: "y" });
    const { run, copy } = applyWith(failed, composer);
    assert.equal(await run, "completed");
    assert.deepEqual(names(calls), ["setProvider", "setModel", "setMode", "setThinking"]);
    assert.equal(profileMatchesComposer(profile, composer.agent), true);
    assert.equal(copy.handle.status(), "applied");
  });

  it("still requires the provider to match when defaults are unavailable", async () => {
    const failed = { defaultsByProvider: {}, isReady: true, isError: true };
    const { composer, calls } = fakeComposer(agent(), {
      setProvider: async (_p, c) => userEdit(c, { provider: "provider-a" }),
    });
    const { run, copy } = applyWith(failed, composer);
    assert.equal(await run, "user-touched");
    assert.deepEqual(names(calls), ["setProvider"]);
    assert.equal(copy.handle.status(), "user-touched");
  });

  it("still detects edits in later steps when defaults are unavailable", async () => {
    const failed = { defaultsByProvider: {}, isReady: true, isError: true };
    const { composer, calls } = fakeComposer(agent(), {
      setModel: async (_m, c) => userEdit(c, { mode: "user-mode" }),
    });
    const { run } = applyWith(failed, composer);
    assert.equal(await run, "user-touched");
    assert.deepEqual(names(calls), ["setProvider", "setModel"]);
  });

  it("uses no defaults for a provider missing from a successful snapshot", () => {
    const loaded = { defaultsByProvider: { other: { model: "m" } }, isReady: true, isError: false };
    assert.deepEqual(providerDefaultsForApply(loaded, "provider-b"), {
      ready: true,
      providerDefaults: undefined,
      providerDefaultsUnavailable: false,
    });
  });
});

describe("takeover after an interrupted apply (finding #2)", () => {
  it("copy B is notified and completes when copy A unmounts mid-apply", async () => {
    const { registry } = setup();
    const gate = deferred();
    let first = true;
    const { composer, calls } = fakeComposer(agent(), {
      setProvider: () => {
        if (!first) return undefined;
        first = false;
        return gate.promise;
      },
    });
    const a = mountCopy(registry, "k", composer);
    const b = mountCopy(registry, "k", composer);
    const runA = a.tryApply();
    assert.notEqual(runA, null);
    // B tries while A owns the apply and backs off.
    assert.equal(b.tryApply(), null);
    assert.equal(b.runs.length, 0);

    a.unmount();
    // The subscription fired: B started its own run without anyone calling it.
    assert.equal(b.runs.length, 1);
    assert.equal(await b.runs[0], "completed");
    assert.equal(b.handle.status(), "applied");
    assert.equal(profileMatchesComposer(profile, composer.agent), true);

    // A's stale run resumes and must not call further setters or change the scope.
    gate.resolve();
    assert.equal(await runA, "interrupted");
    assert.equal(b.handle.status(), "applied");
    const setModels = calls.filter(([name]) => name === "setModel").length;
    assert.equal(setModels, 1);
  });

  it("does not notify when the last copy unmounts", () => {
    const { registry } = setup();
    const gate = deferred();
    const { composer } = fakeComposer(agent(), { setProvider: () => gate.promise });
    let notified = 0;
    const a = mountCopy(registry, "k", composer);
    registry.subscribe("k", () => (notified += 1));
    a.tryApply();
    a.unmount();
    assert.equal(notified, 0);
  });

  it("does not notify when the unmounting copy was not applying", () => {
    const { registry } = setup();
    const { composer } = fakeComposer(agent());
    let notified = 0;
    const a = mountCopy(registry, "k", composer);
    mountCopy(registry, "k", composer);
    registry.subscribe("k", () => (notified += 1));
    a.unmount();
    assert.equal(notified, 0);
  });

  it("a remount within the grace window can still apply after an unmount before applying", async () => {
    const { registry, advance } = setup();
    const { composer } = fakeComposer(agent());
    mountCopy(registry, "k", composer).unmount();
    advance(500);
    const again = mountCopy(registry, "k", composer);
    assert.equal(again.handle.status(), "pending");
    assert.equal(await again.tryApply(), "completed");
  });

  it("a remount after the grace window starts a fresh pending scope", () => {
    const { registry, advance } = setup();
    registry.attach("k", st("initial")).detach(st("initial"));
    advance(10_000);
    const again = registry.attach("k", st("initial"));
    assert.equal(again.status(), "pending");
    assert.notEqual(again.beginAutoApply(st("initial")), null);
  });

  it("only records applied after completion", () => {
    const { registry } = setup();
    const scope = registry.attach("k", st("initial"));
    scope.beginAutoApply(st("initial"));
    assert.equal(scope.status(), "pending");
  });

  it("only one copy applies at a time", () => {
    const { registry } = setup();
    const a = registry.attach("k", st("initial"));
    const b = registry.attach("k", st("initial"));
    assert.notEqual(a.beginAutoApply(st("initial")), null);
    assert.equal(b.beginAutoApply(st("initial")), null);
  });
});

describe("session continuity", () => {
  it("does not re-apply after applied on a quick remount", () => {
    const { registry, advance } = setup();
    const first = registry.attach("k", st("initial"));
    first.finishAutoApply(first.beginAutoApply(st("initial")), "completed", st("profile"));
    first.detach(st("profile"));
    advance(500);
    assert.equal(registry.attach("k", st("profile")).status(), "applied");
  });

  it("keeps a user-touched scope when a sheet is reopened with the same state", () => {
    const { registry, advance } = setup();
    const first = registry.attach("k", st("initial"));
    first.beginExplicit();
    first.detach(st("manual"));
    advance(10_000);
    assert.equal(registry.attach("k", st("manual")).status(), "user-touched");
  });

  it("starts fresh for a different composer state after the grace window", () => {
    const { registry, advance } = setup();
    const first = registry.attach("k", st("initial"));
    first.finishAutoApply(first.beginAutoApply(st("initial")), "completed", st("profile"));
    first.detach(st("profile"));
    advance(10_000);
    assert.equal(registry.attach("k", st("another-draft")).status(), "pending");
  });
});

describe("operation generations (finding #3)", () => {
  it("detaching invalidates this copy's explicit operation", () => {
    const { registry } = setup();
    const scope = registry.attach("project-a", st("initial"));
    const op = scope.beginExplicit();
    assert.equal(scope.isCurrent(op), true);
    scope.detach(st("initial"));
    assert.equal(scope.isCurrent(op), false);
  });

  it("a newer explicit choice supersedes an earlier one in any copy", () => {
    const { registry } = setup();
    const a = registry.attach("k", st("initial"));
    const b = registry.attach("k", st("initial"));
    const first = a.beginExplicit();
    const second = b.beginExplicit();
    assert.equal(a.isCurrent(first), false);
    assert.equal(b.isCurrent(second), true);
  });

  it("scopes for different projects are independent", () => {
    const { registry } = setup();
    const a = registry.attach("host|new-workspace|project-a", st("initial"));
    const b = registry.attach("host|new-workspace|project-b", st("initial"));
    a.beginExplicit();
    assert.equal(b.status(), "pending");
    assert.notEqual(b.beginAutoApply(st("initial")), null);
  });

  it("ignores a double detach", () => {
    const { registry, advance } = setup();
    const a = registry.attach("k", st("initial"));
    const b = registry.attach("k", st("initial"));
    a.detach(st("initial"));
    a.detach(st("initial"));
    advance(SESSION + 1);
    assert.equal(b.status(), "pending");
    assert.notEqual(b.beginAutoApply(st("initial")), null);
  });
});

describe("null removal during auto-apply (finding #5)", () => {
  it("sends { effort: null } once even though display matching already matches", async () => {
    const { registry } = setup();
    const removal = { id: "r", name: "R", provider: "provider-a", options: { effort: null } };
    const { composer, calls } = fakeComposer(agent({ options: { effort: "custom" } }), {}, { effort: "default" });
    assert.equal(profileMatchesComposer(removal, composer.agent), true);
    const copy = mountCopy(registry, "k", composer, removal);
    assert.equal(await copy.tryApply(), "completed");
    assert.deepEqual(calls, [["setOptions", { effort: null }]]);
    assert.equal(profileMatchesComposer(removal, composer.agent), true);
    // Applied once: a later attempt does nothing even though the provider default refilled the key.
    assert.equal(copy.tryApply(), null);
    assert.equal(calls.length, 1);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyProfileToComposer,
  decodeProfileChoice,
  describeProfile,
  encodeProfileChoice,
  extractProfileOptions,
  findMatchingProfileId,
  findProfile,
  jsonEquals,
  NO_PROFILE_CHOICE,
  optionsPatchNeeded,
  optionsSatisfied,
  profileMatchesComposer,
  profileNeedsApply,
  providerDefaultsFromSnapshot,
  snapshotAgent,
  stableStringify,
} from "../shared/profile-helpers.ts";

import { agent, deferred, fakeComposer, quiet, userEdit } from "./fake-composer.mjs";

describe("extractProfileOptions", () => {
  it("returns an empty object when the profile has no options", () => {
    assert.deepEqual(extractProfileOptions({ id: "p", name: "P", provider: "x" }), {});
  });

  it("merges options and featureValues with featureValues winning", () => {
    const merged = extractProfileOptions({
      id: "p",
      name: "P",
      provider: "x",
      options: { a: 1, shared: "from-options" },
      featureValues: { b: true, shared: "from-features" },
    });
    assert.deepEqual(merged, { a: 1, b: true, shared: "from-features" });
  });

  it("drops values that are not JSON compatible and keeps null", () => {
    const merged = extractProfileOptions({
      id: "p",
      name: "P",
      provider: "x",
      options: {
        keep: { nested: [1, "two", null] },
        remove: null,
        fn: () => 1,
        undef: undefined,
        nan: Number.NaN,
        date: new Date(0),
        arr: [1, () => 2],
      },
    });
    assert.deepEqual(merged, { keep: { nested: [1, "two", null] }, remove: null });
  });
});

describe("jsonEquals", () => {
  it("ignores object key order", () => {
    assert.equal(jsonEquals({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 }), true);
  });
  it("detects differences", () => {
    assert.equal(jsonEquals({ a: 1 }, { a: 2 }), false);
    assert.equal(jsonEquals([1, 2], [2, 1]), false);
    assert.equal(jsonEquals(null, {}), false);
    assert.equal(jsonEquals(undefined, null), false);
  });
});

describe("null option semantics (finding #5)", () => {
  it("treats a null profile option as satisfied whether the key is absent, null, or a provider default", () => {
    assert.equal(optionsSatisfied({ effort: null }, {}), true);
    assert.equal(optionsSatisfied({ effort: null }, { effort: null }), true);
    assert.equal(optionsSatisfied({ effort: null }, { effort: "provider-default" }), true);
  });

  it("still requires non-null options to match", () => {
    assert.equal(optionsSatisfied({ effort: null, fast: true }, { fast: false }), false);
    assert.equal(optionsSatisfied({ effort: null, fast: true }, { fast: true }), true);
  });

  it("matches a profile whose only option is a removal", () => {
    const profile = { id: "p", name: "P", provider: "provider-a", options: { effort: null } };
    assert.equal(profileMatchesComposer(profile, agent()), true);
    assert.equal(profileMatchesComposer(profile, agent({ options: { effort: "high" } })), true);
  });
});

describe("profileMatchesComposer", () => {
  const profile = {
    id: "p1",
    name: "Profile one",
    provider: "provider-a",
    model: "model-1",
    modeId: "default",
    thinkingOptionId: "medium",
    featureValues: { fast: true },
  };

  it("matches when every configured field matches", () => {
    assert.equal(profileMatchesComposer(profile, agent({ options: { fast: true, extra: 1 } })), true);
  });

  it("ignores fields the profile does not set", () => {
    const minimal = { id: "p", name: "P", provider: "provider-a" };
    assert.equal(profileMatchesComposer(minimal, agent({ model: "anything", mode: null })), true);
  });

  it("rejects provider, model, mode, thinking or option mismatches", () => {
    const withOptions = { options: { fast: true } };
    assert.equal(profileMatchesComposer(profile, agent({ ...withOptions, provider: "provider-b" })), false);
    assert.equal(profileMatchesComposer(profile, agent({ ...withOptions, model: "model-2" })), false);
    assert.equal(profileMatchesComposer(profile, agent({ ...withOptions, mode: "plan" })), false);
    assert.equal(profileMatchesComposer(profile, agent({ ...withOptions, thinking: "high" })), false);
    assert.equal(profileMatchesComposer(profile, agent({ options: { fast: false } })), false);
    assert.equal(profileMatchesComposer(profile, agent()), false);
  });
});

describe("findMatchingProfileId and findProfile", () => {
  const profiles = [
    { id: "a", name: "A", provider: "provider-a", model: "model-1" },
    { id: "b", name: "B", provider: "provider-b" },
  ];

  it("returns the first matching profile id", () => {
    assert.equal(findMatchingProfileId(profiles, agent()), "a");
    assert.equal(findMatchingProfileId(profiles, agent({ provider: "provider-b" })), "b");
  });

  it("returns an empty string when nothing matches", () => {
    assert.equal(findMatchingProfileId(profiles, agent({ provider: "other" })), "");
    assert.equal(findMatchingProfileId([], agent()), "");
  });

  it("finds profiles by id and handles missing ids", () => {
    assert.equal(findProfile(profiles, "b")?.name, "B");
    assert.equal(findProfile(profiles, "missing"), null);
    assert.equal(findProfile(profiles, null), null);
  });

  it("describes profiles", () => {
    assert.equal(describeProfile(profiles[0]), "provider-a/model-1");
    assert.equal(describeProfile(profiles[1]), "provider-b");
  });
});

describe("snapshots include options (finding #4)", () => {
  it("stableStringify sorts keys at every level", () => {
    assert.equal(stableStringify({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } }), stableStringify({ a: { c: null, d: [1, { y: 2, z: 1 }] }, b: 1 }));
    assert.equal(stableStringify({ b: 1, a: 2 }), '{"a":2,"b":1}');
  });

  it("changes when only an option changes", () => {
    assert.notEqual(snapshotAgent(agent({ options: { fast: true } })), snapshotAgent(agent({ options: { fast: false } })));
    assert.notEqual(snapshotAgent(agent()), snapshotAgent(agent({ options: { extra: 1 } })));
  });

  it("does not depend on option key order", () => {
    assert.equal(snapshotAgent(agent({ options: { a: 1, b: 2 } })), snapshotAgent(agent({ options: { b: 2, a: 1 } })));
  });

  it("changes when any top-level field changes", () => {
    const base = snapshotAgent(agent());
    for (const field of ["provider", "model", "mode", "thinking"]) {
      assert.notEqual(snapshotAgent(agent({ [field]: "other" })), base, field);
    }
  });
});

describe("settings select encoding (finding #6)", () => {
  it("never collides with the disabled sentinel", () => {
    for (const id of ["none", "__none__", "profile:", ""]) {
      const encoded = encodeProfileChoice(id);
      assert.notEqual(encoded, NO_PROFILE_CHOICE, id);
      assert.equal(decodeProfileChoice(encoded), id, id);
    }
  });

  it("round-trips none", () => {
    assert.equal(encodeProfileChoice(null), NO_PROFILE_CHOICE);
    assert.equal(decodeProfileChoice(NO_PROFILE_CHOICE), null);
    assert.equal(decodeProfileChoice("garbage"), null);
  });
});

describe("applyProfileToComposer", () => {
  const profile = {
    id: "p",
    name: "P",
    provider: "provider-b",
    model: "model-x",
    modeId: "plan",
    thinkingOptionId: "high",
    options: { fast: true },
  };

  it("switches provider and then sets every field", async () => {
    const { composer, calls } = fakeComposer();
    const result = await applyProfileToComposer(composer, profile, { getComposer: () => composer });
    assert.equal(result.applied, true);
    assert.deepEqual(calls.map(([name]) => name), ["setProvider", "setModel", "setMode", "setThinking", "setOptions"]);
    assert.equal(profileMatchesComposer(profile, composer.agent), true);
  });

  it("skips fields that already match on the same provider", async () => {
    const { composer, calls } = fakeComposer(agent({ provider: "provider-b", model: "model-x", mode: "plan", thinking: "low", options: { fast: true } }));
    await applyProfileToComposer(composer, profile, { getComposer: () => composer });
    assert.deepEqual(calls, [["setThinking", "high"]]);
  });

  it("continues past a refused optional field", async () => {
    const { composer, calls } = fakeComposer(agent(), {
      setMode: async () => {
        throw new Error("mode refused");
      },
    });
    const result = await quiet(() => applyProfileToComposer(composer, profile, { getComposer: () => composer }));
    assert.equal(result.applied, true);
    assert.equal(result.warnings.length, 1);
    assert.deepEqual(calls.map(([name]) => name), ["setProvider", "setModel", "setMode", "setThinking", "setOptions"]);
  });

  it("rethrows a failed provider switch only for explicit applies", async () => {
    const failing = { setProvider: async () => { throw new Error("no provider"); } };
    const auto = fakeComposer(agent(), failing);
    const result = await quiet(() => applyProfileToComposer(auto.composer, profile));
    assert.equal(result.applied, false);
    assert.deepEqual(auto.calls.map(([name]) => name), ["setProvider"]);

    const manual = fakeComposer(agent(), failing);
    await assert.rejects(applyProfileToComposer(manual.composer, profile, { explicit: true }), /no provider/);
  });

  it("stops before further setters once cancelled mid-apply (finding #3)", async () => {
    let cancelled = false;
    const { composer, calls } = fakeComposer(agent(), {
      // The project changes while the provider switch is still pending.
      setProvider: async () => {
        cancelled = true;
      },
    });
    const result = await applyProfileToComposer(composer, profile, {
      explicit: true,
      getComposer: () => composer,
      isCancelled: () => cancelled,
    });
    assert.equal(result.applied, false);
    assert.deepEqual(calls.map(([name]) => name), ["setProvider"]);
  });

  it("does nothing when already cancelled", async () => {
    const { composer, calls } = fakeComposer();
    const result = await applyProfileToComposer(composer, profile, { isCancelled: () => true });
    assert.equal(result.applied, false);
    assert.deepEqual(calls, []);
  });

  it("does not rethrow a provider failure after cancellation", async () => {
    let cancelled = false;
    const { composer } = fakeComposer(agent(), {
      setProvider: async () => {
        cancelled = true;
        throw new Error("superseded");
      },
    });
    const result = await quiet(() =>
      applyProfileToComposer(composer, profile, { explicit: true, isCancelled: () => cancelled }),
    );
    assert.equal(result.applied, false);
  });

  it("auto-apply sends a needed null removal once and the profile still matches afterwards (finding #5 probe)", async () => {
    const removal = { id: "r", name: "R", provider: "provider-a", options: { effort: null } };
    // The provider fills `effort` with its default after the removal.
    const { composer, calls } = fakeComposer(agent({ options: { effort: "custom" } }), {}, { effort: "default" });
    assert.equal(profileNeedsApply(removal, composer.agent), true);
    const result = await applyProfileToComposer(composer, removal, { getComposer: () => composer });
    assert.equal(result.outcome, "completed");
    assert.deepEqual(calls, [["setOptions", { effort: null }]]);
    assert.equal(composer.agent.options.effort, "default");
    assert.equal(profileMatchesComposer(removal, composer.agent), true);
  });

  it("explicit applies always send null removals", async () => {
    const removal = { id: "r", name: "R", provider: "provider-a", options: { effort: null } };
    const { composer, calls } = fakeComposer(agent());
    await applyProfileToComposer(composer, removal, { explicit: true, getComposer: () => composer });
    assert.deepEqual(calls, [["setOptions", { effort: null }]]);
  });

  it("aborts when the user switches provider while setProvider is awaiting (finding #1)", async () => {
    const { composer, calls } = fakeComposer(agent(), {
      setProvider: async (_provider, c) => userEdit(c, { provider: "provider-c" }),
    });
    const result = await applyProfileToComposer(composer, profile, { getComposer: () => composer });
    assert.equal(result.outcome, "user-edited");
    assert.deepEqual(calls.map(([name]) => name), ["setProvider"]);
    assert.equal(composer.agent.provider, "provider-c");
  });

  it("aborts when the user changes the model while setModel is awaiting (finding #1)", async () => {
    const { composer, calls } = fakeComposer(agent(), {
      setModel: async (_model, c) => userEdit(c, { model: "user-model" }),
    });
    const result = await applyProfileToComposer(composer, profile, { getComposer: () => composer });
    assert.equal(result.outcome, "user-edited");
    assert.deepEqual(calls.map(([name]) => name), ["setProvider", "setModel"]);
    assert.equal(composer.agent.model, "user-model");
  });

  it("aborts when the user switches provider while setModel is awaiting (finding #1)", async () => {
    const entered = deferred();
    const gate = deferred();
    const { composer, calls } = fakeComposer(agent(), {
      setModel: async () => {
        entered.resolve();
        await gate.promise;
      },
    });
    const running = applyProfileToComposer(composer, profile, { getComposer: () => composer });
    await entered.promise;
    userEdit(composer, { provider: "provider-c" });
    gate.resolve();
    const result = await running;
    assert.equal(result.outcome, "user-edited");
    assert.deepEqual(calls.map(([name]) => name), ["setProvider", "setModel"]);
  });

  it("waits in afterStep for a lagging render instead of treating stale state as an edit", async () => {
    const real = fakeComposer(agent());
    let stale = null;
    // After each setter the view lags behind until afterStep lets the host "commit".
    const view = () => stale ?? real.composer;
    const lagging = {
      get agent() {
        return view().agent;
      },
      setProvider: async (p) => {
        const before = real.composer.agent;
        await real.composer.setProvider(p);
        stale = { agent: before };
      },
      setModel: async (m) => {
        const before = real.composer.agent;
        await real.composer.setModel(m);
        stale = { agent: before };
      },
      setMode: (m) => real.composer.setMode(m),
      setThinking: (t) => real.composer.setThinking(t),
      setOptions: (o) => real.composer.setOptions(o),
    };
    let waits = 0;
    const result = await applyProfileToComposer(lagging, profile, {
      getComposer: () => lagging,
      afterStep: async (settled) => {
        waits += 1;
        stale = null;
        assert.equal(settled(), true);
      },
    });
    assert.equal(result.outcome, "completed");
    assert.equal(waits, 5);
    assert.equal(profileMatchesComposer(profile, real.composer.agent), true);
  });

  it("aborts when the user changes the provider back while setProvider is awaiting", async () => {
    const { composer, calls } = fakeComposer(agent(), {
      setProvider: async (_p, c) => userEdit(c, { provider: "provider-a" }),
    });
    const result = await applyProfileToComposer(composer, profile, { getComposer: () => composer });
    assert.equal(result.outcome, "user-edited");
    assert.deepEqual(calls.map(([name]) => name), ["setProvider"]);
  });

  it("accepts known provider resets and rejects unknown values after a provider switch", async () => {
    const reset = { model: "provider-default-model", mode: "provider-default-mode", thinking: "provider-default-thinking" };
    const known = fakeComposer(agent(), {}, {}, reset);
    const ok = await applyProfileToComposer(known.composer, profile, {
      getComposer: () => known.composer,
      providerDefaults: { model: reset.model, mode: reset.mode, thinking: reset.thinking },
    });
    assert.equal(ok.outcome, "completed");

    const unknown = fakeComposer(agent(), {}, {}, reset);
    const refused = await applyProfileToComposer(unknown.composer, profile, { getComposer: () => unknown.composer });
    assert.equal(refused.outcome, "user-edited");
    assert.deepEqual(unknown.calls.map(([name]) => name), ["setProvider"]);
  });

  it("checks options across a provider switch only when provider default options are known", async () => {
    const edited = (c) => userEdit(c, { options: { fast: false } });
    const unchecked = fakeComposer(agent(), { setProvider: async (_p, c) => edited(c) });
    const a = await applyProfileToComposer(unchecked.composer, profile, { getComposer: () => unchecked.composer });
    assert.equal(a.outcome, "completed");

    const checked = fakeComposer(agent(), { setProvider: async (_p, c) => edited(c) });
    const b = await applyProfileToComposer(checked.composer, profile, {
      getComposer: () => checked.composer,
      providerDefaults: { options: {} },
    });
    assert.equal(b.outcome, "user-edited");
  });

  it("allows a model change to select that model's default thinking option", async () => {
    const minimal = { id: "m", name: "M", provider: "provider-a", model: "model-x", modeId: "plan" };
    const { composer, calls } = fakeComposer(agent(), {
      setModel: async (_m, c) => {
        c.agent = { ...c.agent, thinking: "model-x-default" };
      },
    });
    const ok = await applyProfileToComposer(composer, minimal, {
      getComposer: () => composer,
      providerDefaults: { thinkingByModel: { "model-x": "model-x-default" } },
    });
    assert.equal(ok.outcome, "completed");
    assert.deepEqual(calls.map(([name]) => name), ["setModel", "setMode"]);
  });
});

describe("providerDefaultsFromSnapshot", () => {
  it("reads default model, mode and thinking per provider", () => {
    const defaults = providerDefaultsFromSnapshot([
      {
        provider: "provider-a",
        defaultModeId: "default",
        models: [
          { id: "m1", thinkingOptions: [{ id: "low" }, { id: "medium", isDefault: true }] },
          { id: "m2", isDefault: true, defaultThinkingOptionId: "high" },
        ],
      },
      { provider: "provider-b" },
    ]);
    assert.deepEqual(defaults["provider-a"], {
      model: "m2",
      mode: "default",
      thinking: "high",
      thinkingByModel: { m1: "medium", m2: "high" },
    });
    assert.deepEqual(defaults["provider-b"], { model: null, mode: null, thinking: null, thinkingByModel: {} });
  });
});

describe("profileNeedsApply and optionsPatchNeeded (finding #5)", () => {
  it("needs a null removal only while the key holds a non-null value", () => {
    assert.equal(optionsPatchNeeded({ effort: null }, { effort: "custom" }), true);
    assert.equal(optionsPatchNeeded({ effort: null }, { effort: null }), false);
    assert.equal(optionsPatchNeeded({ effort: null }, {}), false);
    assert.equal(optionsPatchNeeded({ fast: true }, { fast: true }), false);
    assert.equal(optionsPatchNeeded({ fast: true }, {}), true);
  });

  it("keeps display matching lenient while apply-needed is strict", () => {
    const removal = { id: "r", name: "R", provider: "provider-a", options: { effort: null } };
    const composerAgent = agent({ options: { effort: "custom" } });
    assert.equal(profileMatchesComposer(removal, composerAgent), true);
    assert.equal(profileNeedsApply(removal, composerAgent), true);
    assert.equal(profileNeedsApply(removal, agent()), false);
  });
});

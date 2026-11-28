import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  autoMatchProfile,
  autoMatchRole,
  primaryIdentityRole,
  describeProfile,
  normalizeForMatch,
  profileToAgentConfig,
  resolveAllRoles,
  resolveRoleProfile,
} from "../shared/profiles.ts";

const AUTO = { implementerProfileId: null, reviewerProfileId: null, gitOpsProfileId: null };

const profiles = [
  { id: "orchestrator", name: "Orchestrator (Default)", provider: "acme", model: "big", notes: "Plans and delegates to the implementer and reviewer." },
  { id: "impl", name: "Implementer (Fast)", provider: "acme", model: "coder-1", modeId: "auto", notes: "UI and code. No git commit or push, leave that to Git Ops." },
  { id: "qa", name: "Reviewer & QA", provider: "other", thinkingOptionId: "high", options: { service_tier: "fast" } },
  { id: "git", name: "Git Ops (Sol)", provider: "third", model: "m" },
];

describe("normalizeForMatch", () => {
  it("lowercases and collapses separators", () => {
    assert.equal(normalizeForMatch("Git-Ops_(Sol)"), "git ops sol");
    assert.equal(normalizeForMatch(null), "");
  });
});

describe("autoMatchProfile", () => {
  it("matches each role by id and name keywords", () => {
    assert.equal(autoMatchProfile("implementer", profiles).id, "impl");
    assert.equal(autoMatchProfile("reviewer", profiles).id, "qa");
    assert.equal(autoMatchProfile("gitOps", profiles).id, "git");
  });

  it("does not pick a profile whose notes mention a role it does not hold", () => {
    // Without a Git Ops profile, the Implementer's notes ("leave that to Git Ops") must not win.
    const withoutGitOps = profiles.filter((profile) => profile.id !== "git");
    assert.equal(autoMatchProfile("gitOps", withoutGitOps), null);
  });

  it("uses notes when no id or name matches", () => {
    const list = [
      { id: "alpha", name: "Alpha", provider: "p", notes: "General assistant" },
      { id: "beta", name: "Beta", provider: "p", notes: "Release manager for tags and commits" },
    ];
    assert.equal(autoMatchProfile("gitOps", list).id, "beta");
  });

  it("prefers stronger keywords, then host order", () => {
    const list = [
      { id: "a", name: "Dev box", provider: "p" },
      { id: "b", name: "Builder", provider: "p" },
      { id: "c", name: "Implementer", provider: "p" },
      { id: "d", name: "Implementer two", provider: "p" },
    ];
    assert.equal(autoMatchProfile("implementer", list).id, "c");
    assert.equal(autoMatchProfile("implementer", list.slice(0, 2)).id, "b");
  });

  it("matches whole words only", () => {
    const list = [
      { id: "device", name: "Device helper", provider: "p" },
      { id: "previewer", name: "Previewer", provider: "p" },
      { id: "gitopsy", name: "Gitopsy", provider: "p" },
    ];
    assert.equal(autoMatchProfile("implementer", list), null);
    assert.equal(autoMatchProfile("reviewer", list), null);
    assert.equal(autoMatchProfile("gitOps", list), null);
  });

  it("matches the spelled variants of git ops", () => {
    for (const name of ["GitOps", "git-ops", "Git Ops", "git_ops"]) {
      assert.equal(autoMatchProfile("gitOps", [{ id: "x", name, provider: "p" }])?.id, "x", name);
    }
  });
});

describe("competing role keywords", () => {
  const devReviewer = { id: "dev-reviewer", name: "Dev reviewer", provider: "p" };

  it("never gives a Dev reviewer profile the Implementer role", () => {
    assert.equal(primaryIdentityRole(devReviewer), "reviewer");
    assert.equal(autoMatchProfile("implementer", [devReviewer]), null);
    assert.equal(autoMatchRole("implementer", [devReviewer]).kind, "ambiguous");
    assert.equal(autoMatchProfile("reviewer", [devReviewer]).id, "dev-reviewer");
    for (const variant of [{ id: "dev-reviewer", name: "x", provider: "p" }, { id: "x", name: "Dev reviewer", provider: "p" }]) {
      assert.equal(autoMatchProfile("implementer", [variant]), null, JSON.stringify(variant));
    }
  });

  it("reports ambiguity with a clear error instead of reusing the profile", () => {
    const result = resolveRoleProfile("implementer", [devReviewer], AUTO);
    assert.equal(result.ok, false);
    assert.match(result.error, /"Dev reviewer" also matches another role/);
    assert.match(result.error, /Choose the Implementer profile in Role Pipeline settings/);
    const reviewer = resolveRoleProfile("reviewer", [devReviewer], AUTO);
    assert.equal(reviewer.ok, true);
  });

  it("prefers unambiguous profiles over contested ones", () => {
    const list = [devReviewer, { id: "builder", name: "Builder", provider: "p" }, { id: "rev", name: "Reviewer", provider: "p" }];
    assert.equal(autoMatchProfile("implementer", list).id, "builder");
    assert.equal(autoMatchProfile("reviewer", list).id, "rev", "an exclusive reviewer wins over a mixed one");
  });

  it("treats equal-strength identity matches as ambiguous for every role", () => {
    const both = { id: "implementer-reviewer", name: "Implementer reviewer", provider: "p" };
    assert.equal(primaryIdentityRole(both), null);
    assert.equal(autoMatchRole("implementer", [both]).kind, "ambiguous");
    assert.equal(autoMatchRole("reviewer", [both]).kind, "ambiguous");
  });

  it("resolves the same profile to at most one role in a mixed host", () => {
    const list = [devReviewer, { id: "git", name: "Release bot", provider: "p" }];
    const all = resolveAllRoles(list, AUTO);
    assert.equal(all.implementer.ok, false);
    assert.equal(all.reviewer.profile.id, "dev-reviewer");
    assert.equal(all.gitOps.profile.id, "git");
  });

  it("skips notes of profiles whose identity claims a role", () => {
    const list = [{ id: "dev-reviewer", name: "Dev reviewer", provider: "p", notes: "release manager" }];
    assert.equal(autoMatchRole("gitOps", list).kind, "none");
  });
});

describe("profileToAgentConfig", () => {
  it("copies provider/model and only the fields the profile holds", () => {
    assert.deepEqual(profileToAgentConfig(profiles[1]), { provider: "acme/coder-1", modeId: "auto" });
    assert.deepEqual(profileToAgentConfig(profiles[2]), {
      provider: "other",
      thinkingOptionId: "high",
      options: { service_tier: "fast" },
    });
    const config = profileToAgentConfig({ id: "n", name: "n", provider: "p", model: null, modeId: null, thinkingOptionId: null, options: null });
    assert.deepEqual(config, { provider: "p" });
  });
});

describe("resolveRoleProfile", () => {
  it("resolves configured ids exactly", () => {
    const result = resolveRoleProfile("reviewer", profiles, { ...AUTO, reviewerProfileId: "orchestrator" });
    assert.equal(result.ok, true);
    assert.equal(result.profile.id, "orchestrator");
    assert.equal(result.source, "configured");
    assert.deepEqual(result.config, { provider: "acme/big" });
  });

  it("returns an error for a missing configured id instead of falling back", () => {
    const result = resolveRoleProfile("implementer", profiles, { ...AUTO, implementerProfileId: "deleted" });
    assert.equal(result.ok, false);
    assert.match(result.error, /"deleted" is not in this host's Agent Profiles/);
  });

  it("auto-matches when no id is configured", () => {
    const result = resolveRoleProfile("gitOps", profiles, AUTO);
    assert.equal(result.ok, true);
    assert.equal(result.source, "auto");
    assert.equal(result.config.provider, "third/m");
  });

  it("explains when nothing matches or no profiles exist", () => {
    const none = resolveRoleProfile("reviewer", [], AUTO);
    assert.equal(none.ok, false);
    assert.match(none.error, /No Agent Profiles are configured/);
    const unmatched = resolveRoleProfile("reviewer", [{ id: "x", name: "General", provider: "p" }], AUTO);
    assert.equal(unmatched.ok, false);
    assert.match(unmatched.error, /No Agent Profile matches the Reviewer & QA role/);
    assert.equal(resolveRoleProfile("reviewer", undefined, AUTO).ok, false);
  });

  it("treats blank configured ids as auto", () => {
    const result = resolveRoleProfile("reviewer", profiles, { ...AUTO, reviewerProfileId: "  " });
    assert.equal(result.ok, true);
    assert.equal(result.profile.id, "qa");
  });

  it("never invents a provider or model", () => {
    const all = resolveAllRoles(profiles, AUTO);
    const known = new Set(profiles.flatMap((profile) => [profile.provider, `${profile.provider}/${profile.model}`]));
    for (const role of ["implementer", "reviewer", "gitOps"]) {
      assert.equal(all[role].ok, true);
      assert.ok(known.has(all[role].config.provider), all[role].config.provider);
    }
  });
});

describe("describeProfile", () => {
  it("shows name and provider", () => {
    assert.equal(describeProfile(profiles[3]), "Git Ops (Sol) · third/m");
  });
});

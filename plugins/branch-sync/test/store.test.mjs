// Pending worktree correlation with a controllable clock, and the withBudget race helper.
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import "./ts-resolve.mjs";

const { createSyncStore, isCollisionSuffix, PENDING_TTL_MS } = await import("../server/store.ts");
const { makeOutcome, withBudget } = await import("../server/git-sync.ts");

// Resolved up front: tmpdir() is itself a symlink on macOS, and the store canonicalizes paths.
const base = realpathSync(mkdtempSync(join(tmpdir(), "branch-sync-store-")));
after(() => rmSync(base, { recursive: true, force: true }));
const source = join(base, "repo");
const at = (name) => join(base, name);

function setup() {
  let clock = 1_000_000;
  const store = createSyncStore(() => {}, { now: () => clock });
  const pend = (name, branch, from = source) =>
    store.recordPending({
      trigger: "branch-off",
      path: at(name),
      outcome: makeOutcome("synced", { branch: "develop" }),
      startedAt: Date.now(),
      worktree: { sourceCheckout: from, branch },
    });
  const created = (name, branch, from = source) => store.relocateWorktree({ path: at(name), branch, sourceCheckout: from });
  const recordAt = (name) => store.find(null, at(name));
  return { store, pend, created, recordAt, advance: (ms) => (clock += ms) };
}

describe("isCollisionSuffix", () => {
  it("accepts only a dash and digits after the requested name", () => {
    assert.equal(isCollisionSuffix("feat", "feat-2"), true);
    assert.equal(isCollisionSuffix("feat", "feat-10"), true);
    assert.equal(isCollisionSuffix("feat", "feat"), false);
    assert.equal(isCollisionSuffix("feat", "feature-unrelated"), false);
    assert.equal(isCollisionSuffix("feat", "feat2"), false);
    assert.equal(isCollisionSuffix("feat", "feat-2x"), false);
    assert.equal(isCollisionSuffix("feat", "feat-2-3"), false);
    assert.equal(isCollisionSuffix("feat", "feat-"), false);
  });
});

describe("relocateWorktree", () => {
  it("moves a record to a numerically suffixed branch's path", async () => {
    const t = setup();
    await t.pend("wt", "feat");
    const moved = await t.created("wt-2", "feat-2");
    assert.equal(moved.path, at("wt-2"));
    assert.equal(await t.recordAt("wt"), null);
  });

  it("does not match an overlapping but unrelated branch name", async () => {
    const t = setup();
    await t.pend("wt", "feat");
    assert.equal(await t.created("feature-unrelated", "feature-unrelated"), null);
    assert.equal((await t.recordAt("wt")).path, at("wt"));
    // The pending entry is still there for the real creation.
    assert.equal((await t.created("wt-2", "feat-2")).path, at("wt-2"));
  });

  it("prefers an exact branch match over a suffix match", async () => {
    const t = setup();
    await t.pend("a", "feat");
    await t.pend("b", "feat-2");
    const moved = await t.created("final", "feat-2");
    assert.equal(moved.path, at("final"));
    assert.equal(await t.recordAt("b"), null);
    assert.ok(await t.recordAt("a"), "the feat record is untouched");
  });

  it("declines ambiguous exact matches", async () => {
    const t = setup();
    await t.pend("a", "feat");
    await t.pend("b", "feat");
    assert.equal(await t.created("final", "feat"), null);
    assert.ok(await t.recordAt("a"));
    assert.ok(await t.recordAt("b"));
  });

  it("declines ambiguous suffix matches", async () => {
    const t = setup();
    await t.pend("a", "feat");
    await t.pend("b", "feat", join(base, "repo"));
    assert.equal(await t.created("final", "feat-3"), null);
  });

  it("ignores pending entries from another source checkout", async () => {
    const t = setup();
    await t.pend("a", "feat", join(base, "other-repo"));
    assert.equal(await t.created("final", "feat"), null);
  });

  it("expires stale pending entries so an earlier failed creation cannot match", async () => {
    const t = setup();
    await t.pend("old", "feat");
    t.advance(PENDING_TTL_MS + 1);
    await t.pend("new", "feat");
    // Only the fresh entry is a candidate, so this is not ambiguous.
    const moved = await t.created("final", "feat");
    assert.equal(moved.path, at("final"));
    assert.ok(await t.recordAt("old"), "the stale record was not moved");
  });

  it("declines a match that is only stale", async () => {
    const t = setup();
    await t.pend("old", "feat");
    t.advance(PENDING_TTL_MS + 1);
    assert.equal(await t.created("final", "feat-2"), null);
    assert.equal(await t.created("old", "feat"), null, "even the exact path is no longer pending");
  });
});

describe("withBudget", () => {
  const never = () => new Promise(() => {});

  it("resolves with the value when the work finishes in time", async () => {
    assert.deepEqual(await withBudget(Promise.resolve(7), { deadline: Date.now() + 1000 }), { ok: true, value: 7 });
  });

  it("stops at the step limit while budget remains", async () => {
    const started = Date.now();
    const result = await withBudget(never(), { deadline: Date.now() + 5000 }, 50);
    assert.deepEqual(result, { ok: false, reason: "step-timeout" });
    assert.ok(Date.now() - started < 1000);
  });

  it("stops at the deadline", async () => {
    const started = Date.now();
    assert.deepEqual(await withBudget(never(), { deadline: Date.now() + 80 }, 5000), { ok: false, reason: "out-of-time" });
    assert.ok(Date.now() - started < 1000);
    assert.deepEqual(await withBudget(never(), { deadline: Date.now() - 1 }), { ok: false, reason: "out-of-time" });
  });

  it("stops when the signal aborts", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);
    const result = await withBudget(never(), { deadline: Date.now() + 5000, signal: controller.signal });
    assert.deepEqual(result, { ok: false, reason: "aborted" });
  });

  it("rethrows a rejection that arrives in time", async () => {
    await assert.rejects(withBudget(Promise.reject(new Error("boom")), { deadline: Date.now() + 1000 }), /boom/);
  });
});

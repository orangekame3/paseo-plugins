import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import "./ts-resolve.mjs";

const { badgeFor, describeRecord, parseIntegerInput, statusLabel } = await import("../shared/presentation.ts");
const { defaultSettings } = await import("../shared/settings.ts");
const { parseWorktreeList, isBlockingStatus } = await import("../server/git-sync.ts");
const { canonicalPath, createCoalescingWriter } = await import("../server/store.ts");

const summary = (status, extra = {}) => ({ status, branch: "develop", aheadCount: 0, behindCount: 0, at: "", ...extra });

describe("badgeFor", () => {
  it("maps statuses to badges", () => {
    assert.deepEqual(badgeFor(summary("synced")), { icon: "RefreshCw", label: "Synced", tone: "success" });
    assert.equal(badgeFor(summary("behind-dirty", { behindCount: 3 })).label, "3 behind");
    assert.equal(badgeFor(summary("local-ahead", { aheadCount: 2 })).label, "2 ahead");
    assert.equal(badgeFor(summary("diverged", { aheadCount: 1, behindCount: 4 })).tone, "danger");
    assert.equal(badgeFor(summary("fetch-failed")).label, "Fetch failed");
  });
  it("hides skipped and no-remote", () => {
    assert.equal(badgeFor(summary("skipped")), null);
    assert.equal(badgeFor(summary("no-remote")), null);
  });
});

describe("describeRecord", () => {
  const record = (patch) => ({
    id: "1",
    trigger: "branch-off",
    status: "synced",
    reason: null,
    path: "/x",
    workspaceId: null,
    branch: "develop",
    remote: "origin",
    remoteBranch: "develop",
    aheadCount: 0,
    behindCount: 2,
    localBaseUpdated: false,
    localBaseDirty: true,
    usedRemoteRef: true,
    message: null,
    at: "",
    durationMs: 0,
    ...patch,
  });
  it("explains a branch-off from the remote ref", () => {
    assert.match(describeRecord(record({})), /Branched off origin\/develop, 2 commits newer.*uncommitted changes/);
  });
  it("includes the fetch error", () => {
    assert.equal(describeRecord(record({ status: "fetch-failed", message: "timed out after 15s" })), "Could not fetch origin/develop: timed out after 15s");
  });
  it("explains a branch-off after fast-forwarding the local base", () => {
    assert.match(
      describeRecord(record({ localBaseUpdated: true, localBaseDirty: false, usedRemoteRef: false })),
      /^Fast-forwarded local develop by 2 commits from origin\/develop and branched off it\.$/,
    );
  });
  it("explains why a branch stayed behind", () => {
    const behind = (reason, message = null) => describeRecord(record({ trigger: "directory", status: "behind", reason, message }));
    assert.match(behind("pull-disabled"), /Fast-forwarding local checkouts is turned off/);
    assert.match(behind("checked-out-elsewhere", "/wt/other"), /checked out in another worktree \(\/wt\/other\)/);
    assert.match(behind("fast-forward-failed", "not possible to fast-forward"), /fast-forward failed: not possible/);
    assert.match(behind("out-of-time"), /not enough time left/);
    assert.doesNotMatch(behind("checked-out-elsewhere"), /turned off/);
  });
  it("explains why there is no remote", () => {
    const none = (reason, remote = null) => describeRecord(record({ status: "no-remote", reason, remote, remoteBranch: null }));
    assert.match(none("no-remote-configured"), /no origin remote/);
    assert.match(none("not-on-remote", "origin"), /origin has no branch named develop, so it only exists locally/);
    assert.match(none("unknown-remote", "fork"), /No remote named fork/);
    assert.doesNotMatch(none("not-on-remote", "origin"), /no origin remote/);
  });
  it("labels missing status", () => {
    assert.equal(statusLabel(null), "Not synced yet");
  });
});

describe("settings", () => {
  it("has the documented defaults", () => {
    assert.deepEqual(defaultSettings(), {
      enabled: true,
      branchPatterns: "",
      updateLocalBaseBranch: true,
      syncLocalWorkspace: true,
      pullLocalWorkspace: true,
      strictMode: false,
      fetchTimeoutSeconds: 15,
      showBadges: true,
    });
  });
  it("parses integer input within bounds", () => {
    assert.deepEqual(parseIntegerInput(" 20 ", 3, 25), { ok: true, value: 20 });
    assert.equal(parseIntegerInput("26", 3, 25).ok, false);
    assert.equal(parseIntegerInput("1.5", 3, 25).ok, false);
  });
});

describe("server helpers", () => {
  it("parses git worktree list --porcelain", () => {
    const output = "worktree /repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /wt\nHEAD def\ndetached\n\n";
    assert.deepEqual(parseWorktreeList(output), [
      { path: "/repo", branch: "refs/heads/main" },
      { path: "/wt", branch: null },
    ]);
  });
  it("blocks only on fetch failures and divergence", () => {
    assert.equal(isBlockingStatus("fetch-failed"), true);
    assert.equal(isBlockingStatus("diverged"), true);
    assert.equal(isBlockingStatus("behind-dirty"), false);
    assert.equal(isBlockingStatus("error"), false);
  });

  const base = mkdtempSync(join(tmpdir(), "branch-sync-canon-"));
  after(() => rmSync(base, { recursive: true, force: true }));
  it("canonicalizes paths that do not exist yet through their nearest existing ancestor", async () => {
    assert.equal(await canonicalPath(join(base, "missing", "child")), join(realpathSync(base), "missing", "child"));
    assert.equal(await canonicalPath(`${base}/`), realpathSync(base));
  });

  it("coalesces queued metadata writes per key", async () => {
    const writes = [];
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    const writer = createCoalescingWriter(async (key, value) => {
      writes.push([key, value]);
      if (value === 1) await gate;
    });
    writer.enqueue("a", 1);
    await new Promise((resolve) => setImmediate(resolve));
    writer.enqueue("a", 2);
    writer.enqueue("a", 3);
    release();
    await writer.flush();
    assert.deepEqual(writes, [["a", 1], ["a", 3]]);
  });
});

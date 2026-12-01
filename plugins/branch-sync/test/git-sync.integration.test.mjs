// Drives index.server.ts contribute() against real git repositories with a local bare remote.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import "./ts-resolve.mjs";

const base = mkdtempSync(join(tmpdir(), "branch-sync-git-"));
after(() => rmSync(base, { recursive: true, force: true }));

// Isolate from the developer's git config (hooks, signing, default branch) before anything runs git.
writeFileSync(join(base, "gitconfig"), "");
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: join(base, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
});

const { default: contribute, createBranchSyncServer } = await import("../index.server.ts");
const { defaultSettings } = await import("../shared/settings.ts");
const { getStatusRpc, syncNowRpc, WORKSPACE_METADATA_KEY } = await import("../shared/contracts.ts");
const { syncDirectory, syncBranchOff, HOOK_BUDGET_MS, LOCAL_GIT_TIMEOUT_MS } = await import("../server/git-sync.ts");
const { MAX_FETCH_TIMEOUT_SECONDS } = await import("../shared/settings.ts");

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const sha = (cwd, ref) => git(cwd, "rev-parse", ref);

let counter = 0;
let commitCounter = 0;

function commit(cwd, message = `c${++commitCounter}`) {
  writeFileSync(join(cwd, "log.txt"), `${message}\n`, { flag: "a" });
  git(cwd, "add", "log.txt");
  git(cwd, "commit", "-q", "-m", message);
}

/** A bare remote, a writer clone that pushes, and the user's checkout with `main` checked out and `develop` tracking. */
function fixture() {
  const root = join(base, `case-${++counter}`);
  mkdirSync(root);
  const remote = join(root, "remote.git");
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  const writer = join(root, "writer");
  git(root, "clone", "-q", remote, writer);
  git(writer, "checkout", "-q", "-b", "main");
  commit(writer);
  git(writer, "push", "-q", "-u", "origin", "main");
  git(writer, "checkout", "-q", "-b", "develop");
  commit(writer);
  git(writer, "push", "-q", "-u", "origin", "develop");
  git(writer, "checkout", "-q", "main");

  const repo = join(root, "repo");
  git(root, "clone", "-q", remote, repo);
  git(repo, "branch", "-q", "--track", "develop", "origin/develop");

  const push = (branch, count = 1) => {
    git(writer, "checkout", "-q", branch);
    for (let i = 0; i < count; i += 1) commit(writer);
    git(writer, "push", "-q", "origin", branch);
    git(writer, "checkout", "-q", "main");
    return sha(writer, branch);
  };
  const localCommitOn = (branch) => {
    const current = git(repo, "symbolic-ref", "--short", "HEAD");
    git(repo, "checkout", "-q", branch);
    commit(repo, "local work");
    git(repo, "checkout", "-q", current);
  };
  return { root, remote, writer, repo, push, localCommitOn, worktreePath: join(root, "wt") };
}

/** `extra.read` replaces the settings read; `extra.options` goes to createBranchSyncServer. */
function boot(settingsPatch = {}, signal = new AbortController().signal, extra = {}) {
  const hooks = new Map();
  const handlers = new Map();
  const writes = [];
  const read = extra.read ?? (async () => ({ status: "ready", revision: "r", values: { ...defaultSettings(), ...settingsPatch } }));
  const serverContext = {
    registerSettings: () => ({
      read,
      subscribe: () => () => {},
    }),
    handle: (contract, handler) => handlers.set(contract, handler),
    addHook: (name, handler) => {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
  };
  const stop = extra.options ? createBranchSyncServer(serverContext, extra.options) : contribute(serverContext);
  const context = {
    paseo: {
      workspaces: {
        ref: (id) => ({
          setMetadata: async (value) => void writes.push({ id, value }),
          refresh: async () => {},
          directory: null,
        }),
      },
    },
    signal,
  };
  const call = (name, payload) => hooks.get(name)(payload, context);
  return {
    writes,
    stop,
    branchOff: (fx, baseRef = "develop") =>
      call("worktree.create.before", {
        request: { kind: "branch-off", repoRoot: fx.repo, sourceCheckout: fx.repo, branch: "feat", slug: "feat", path: fx.worktreePath, baseRef },
      }),
    worktreeCreated: (fx, path, branch = "feat", sourceCheckout = fx.repo) =>
      call("worktree.create.after", { worktree: { path, branch, sourceCheckout } }),
    checkoutBranch: (fx, branch) =>
      call("worktree.create.before", {
        request: { kind: "checkout-branch", repoRoot: fx.repo, sourceCheckout: fx.repo, branch, slug: branch, path: fx.worktreePath },
      }),
    openDirectory: (path) => call("workspace.create.before", { request: { source: { kind: "directory", path } } }),
    created: (id, cwd) => call("workspace.create.after", { workspace: { id, cwd, projectId: "p", name: null, archivedAt: null, metadata: {} } }),
    rpc: (contract, input) => handlers.get(contract)(input, context),
    detail: async (cwd) => (await handlers.get(getStatusRpc)({ cwd }, context)).detail,
  };
}

describe("worktree.create.before branch-off", () => {
  it("fast-forwards an unchecked-out local base and keeps the local base ref", async () => {
    const fx = fixture();
    const server = boot();
    const remoteSha = fx.push("develop", 2);
    // The local base now matches the remote, so the request is left alone and no remote upstream is set.
    assert.equal(await server.branchOff(fx), undefined);
    assert.equal(sha(fx.repo, "refs/heads/develop"), remoteSha);
    const record = await server.detail(fx.worktreePath);
    assert.equal(record.status, "synced");
    assert.equal(record.behindCount, 2);
    assert.equal(record.localBaseUpdated, true);
    assert.equal(record.usedRemoteRef, false);
    await server.stop();
  });

  it("merges into a clean checked-out base branch", async () => {
    const fx = fixture();
    git(fx.repo, "checkout", "-q", "develop");
    const server = boot();
    const remoteSha = fx.push("develop");
    assert.equal(await server.branchOff(fx, "refs/heads/develop"), undefined);
    assert.equal(sha(fx.repo, "HEAD"), remoteSha);
    const record = await server.detail(fx.worktreePath);
    assert.equal(record.localBaseUpdated, true);
    assert.equal(record.usedRemoteRef, false);
    await server.stop();
  });

  it("leaves a dirty checked-out base branch alone but still branches off the remote", async () => {
    const fx = fixture();
    git(fx.repo, "checkout", "-q", "develop");
    writeFileSync(join(fx.repo, "log.txt"), "uncommitted\n", { flag: "a" });
    const before = sha(fx.repo, "HEAD");
    const server = boot();
    fx.push("develop");
    const result = await server.branchOff(fx);
    assert.equal(result.baseRef, "origin/develop");
    assert.equal(sha(fx.repo, "HEAD"), before);
    assert.match(readFileSync(join(fx.repo, "log.txt"), "utf8"), /uncommitted/);
    const record = await server.detail(fx.worktreePath);
    assert.equal(record.status, "synced");
    assert.equal(record.localBaseDirty, true);
    assert.equal(record.localBaseUpdated, false);
    assert.equal(record.usedRemoteRef, true);
    await server.stop();
  });

  it("does not move the local base when updateLocalBaseBranch is off", async () => {
    const fx = fixture();
    const before = sha(fx.repo, "refs/heads/develop");
    const server = boot({ updateLocalBaseBranch: false });
    fx.push("develop");
    const result = await server.branchOff(fx);
    assert.equal(result.baseRef, "origin/develop");
    assert.equal(result.kind, "branch-off");
    assert.equal(result.path, fx.worktreePath);
    assert.equal(sha(fx.repo, "refs/heads/develop"), before);
    assert.equal((await server.detail(fx.worktreePath)).usedRemoteRef, true);
    await server.stop();
  });

  it("reports up to date without changing the request", async () => {
    const fx = fixture();
    const server = boot();
    assert.equal(await server.branchOff(fx), undefined);
    assert.equal((await server.detail(fx.worktreePath)).status, "up-to-date");
    await server.stop();
  });

  it("keeps local commits when the base is ahead", async () => {
    const fx = fixture();
    fx.localCommitOn("develop");
    const server = boot();
    assert.equal(await server.branchOff(fx), undefined);
    const record = await server.detail(fx.worktreePath);
    assert.equal(record.status, "local-ahead");
    assert.equal(record.aheadCount, 1);
    await server.stop();
  });

  it("records divergence and continues outside strict mode", async () => {
    const fx = fixture();
    fx.localCommitOn("develop");
    fx.push("develop", 2);
    const server = boot();
    assert.equal(await server.branchOff(fx), undefined);
    const record = await server.detail(fx.worktreePath);
    assert.equal(record.status, "diverged");
    assert.equal(record.aheadCount, 1);
    assert.equal(record.behindCount, 2);
    await server.stop();
  });

  it("blocks divergence in strict mode", async () => {
    const fx = fixture();
    fx.localCommitOn("develop");
    fx.push("develop");
    const server = boot({ strictMode: true });
    await assert.rejects(server.branchOff(fx), /Branch Sync stopped workspace creation: .*diverged/);
    assert.equal((await server.detail(fx.worktreePath)).status, "diverged");
    await server.stop();
  });

  it("records a failed fetch and continues outside strict mode", async () => {
    const fx = fixture();
    git(fx.repo, "remote", "set-url", "origin", join(fx.root, "missing.git"));
    const server = boot();
    assert.equal(await server.branchOff(fx), undefined);
    const record = await server.detail(fx.worktreePath);
    assert.equal(record.status, "fetch-failed");
    assert.ok(record.message, "has an error message");
    await server.stop();
  });

  it("blocks a failed fetch in strict mode", async () => {
    const fx = fixture();
    git(fx.repo, "remote", "set-url", "origin", join(fx.root, "missing.git"));
    const server = boot({ strictMode: true });
    await assert.rejects(server.branchOff(fx), /Could not fetch origin\/develop/);
    await server.stop();
  });

  it("skips branches outside the patterns without fetching", async () => {
    const fx = fixture();
    const trackingBefore = sha(fx.repo, "refs/remotes/origin/develop");
    fx.push("develop");
    const server = boot({ branchPatterns: "main, release/*" });
    assert.equal(await server.branchOff(fx), undefined);
    assert.equal(sha(fx.repo, "refs/remotes/origin/develop"), trackingBefore);
    const record = await server.detail(fx.worktreePath);
    assert.equal(record.status, "skipped");
    assert.match(record.message, /does not match/);
    await server.stop();
  });

  it("syncs a matching pattern", async () => {
    const fx = fixture();
    fx.push("develop");
    const server = boot({ branchPatterns: "main\ndevel*", updateLocalBaseBranch: false });
    assert.equal((await server.branchOff(fx)).baseRef, "origin/develop");
    await server.stop();
  });

  it("fetches a remote-tracking base ref without changing the request", async () => {
    const fx = fixture();
    const remoteSha = fx.push("develop");
    const server = boot();
    assert.equal(await server.branchOff(fx, "origin/develop"), undefined);
    assert.equal(sha(fx.repo, "refs/remotes/origin/develop"), remoteSha);
    assert.equal((await server.detail(fx.worktreePath)).status, "synced");
    assert.equal(await server.branchOff(fx, "origin/develop"), undefined);
    assert.equal((await server.detail(fx.worktreePath)).status, "up-to-date");
    await server.stop();
  });

  it("reports no remote for a repository without remotes", async () => {
    const fx = fixture();
    git(fx.repo, "branch", "-q", "--unset-upstream", "develop");
    git(fx.repo, "remote", "remove", "origin");
    const server = boot();
    assert.equal(await server.branchOff(fx), undefined);
    const record = await server.detail(fx.worktreePath);
    assert.equal(record.status, "no-remote");
    assert.equal(record.reason, "no-remote-configured");
    await server.stop();
  });

  it("stops git when Paseo cancels the hook", async () => {
    const fx = fixture();
    // An ext:: remote that never answers stands in for a hung network fetch.
    git(fx.repo, "config", "protocol.ext.allow", "always");
    git(fx.repo, "remote", "set-url", "origin", "ext::sleep 5");
    const controller = new AbortController();
    const server = boot({}, controller.signal);
    const started = Date.now();
    setTimeout(() => controller.abort(), 300);
    assert.equal(await server.branchOff(fx), undefined);
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started}ms`);
    // The hook stops waiting on the store once cancelled; the record lands right after.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const record = await server.detail(fx.worktreePath);
    assert.equal(record.status, "fetch-failed");
    assert.equal(record.reason, "out-of-time");
    assert.equal(record.message, "cancelled by Paseo");
    await server.stop();
  });

  it("does nothing when disabled", async () => {
    const fx = fixture();
    fx.push("develop");
    const server = boot({ enabled: false });
    assert.equal(await server.branchOff(fx), undefined);
    assert.equal(await server.detail(fx.worktreePath), null);
    await server.stop();
  });
});

describe("worktree.create.before checkout-branch", () => {
  it("fast-forwards the local branch before Paseo checks it out", async () => {
    const fx = fixture();
    const remoteSha = fx.push("develop", 3);
    const server = boot();
    assert.equal(await server.checkoutBranch(fx, "develop"), undefined);
    assert.equal(sha(fx.repo, "refs/heads/develop"), remoteSha);
    const record = await server.detail(fx.worktreePath);
    assert.equal(record.status, "synced");
    assert.equal(record.behindCount, 3);
    await server.stop();
  });

  it("reports behind without updating when pulling is off", async () => {
    const fx = fixture();
    const before = sha(fx.repo, "refs/heads/develop");
    fx.push("develop");
    const server = boot({ pullLocalWorkspace: false });
    await server.checkoutBranch(fx, "develop");
    assert.equal(sha(fx.repo, "refs/heads/develop"), before);
    const record = await server.detail(fx.worktreePath);
    assert.equal(record.status, "behind");
    assert.equal(record.reason, "pull-disabled");
    await server.stop();
  });

  it("treats a local-only branch with no origin counterpart as no remote", async () => {
    const fx = fixture();
    git(fx.repo, "branch", "-q", "local-only");
    const server = boot({ strictMode: true });
    assert.equal(await server.checkoutBranch(fx, "local-only"), undefined);
    const record = await server.detail(fx.worktreePath);
    assert.equal(record.status, "no-remote");
    assert.equal(record.reason, "not-on-remote");
    await server.stop();
  });

  it("reports a branch checked out in another worktree", async () => {
    const fx = fixture();
    const other = join(fx.root, "other");
    git(fx.repo, "worktree", "add", "-q", other, "develop");
    const before = sha(fx.repo, "refs/heads/develop");
    fx.push("develop");
    const server = boot();
    await server.checkoutBranch(fx, "develop");
    assert.equal(sha(fx.repo, "refs/heads/develop"), before);
    const record = await server.detail(fx.worktreePath);
    assert.equal(record.status, "behind");
    assert.equal(record.reason, "checked-out-elsewhere");
    await server.stop();
  });

  it("is skipped when syncLocalWorkspace is off", async () => {
    const fx = fixture();
    fx.push("develop");
    const server = boot({ syncLocalWorkspace: false });
    await server.checkoutBranch(fx, "develop");
    assert.equal(await server.detail(fx.worktreePath), null);
    await server.stop();
  });
});

describe("workspace.create.before directory", () => {
  it("pulls a clean checkout that is behind, then links the record to the workspace", async () => {
    const fx = fixture();
    const remoteSha = fx.push("main", 2);
    const server = boot();
    assert.equal(await server.openDirectory(fx.repo), undefined);
    assert.equal(sha(fx.repo, "HEAD"), remoteSha);
    await server.created("ws-1", `${fx.repo}/`);
    const { statuses, detail } = await server.rpc(getStatusRpc, { workspaceId: "ws-1" });
    assert.equal(statuses["ws-1"].status, "synced");
    assert.equal(statuses["ws-1"].behindCount, 2);
    assert.equal(detail.workspaceId, "ws-1");
    await server.stop();
    const last = server.writes.at(-1);
    assert.equal(last.id, "ws-1");
    assert.equal(last.value[WORKSPACE_METADATA_KEY].status, "synced");
  });

  it("leaves a dirty checkout untouched", async () => {
    const fx = fixture();
    writeFileSync(join(fx.repo, "log.txt"), "uncommitted\n", { flag: "a" });
    const before = sha(fx.repo, "HEAD");
    fx.push("main");
    const server = boot();
    await server.openDirectory(fx.repo);
    assert.equal(sha(fx.repo, "HEAD"), before);
    const record = await server.detail(fx.repo);
    assert.equal(record.status, "behind-dirty");
    assert.equal(record.behindCount, 1);
    await server.stop();
  });

  it("only fetches when pulling is off", async () => {
    const fx = fixture();
    const before = sha(fx.repo, "HEAD");
    const remoteSha = fx.push("main");
    const server = boot({ pullLocalWorkspace: false });
    await server.openDirectory(fx.repo);
    assert.equal(sha(fx.repo, "HEAD"), before);
    assert.equal(sha(fx.repo, "refs/remotes/origin/main"), remoteSha);
    const record = await server.detail(fx.repo);
    assert.equal(record.status, "behind");
    assert.equal(record.reason, "pull-disabled");
    await server.stop();
  });

  it("skips folders that are not git repositories", async () => {
    const dir = join(base, `plain-${++counter}`);
    mkdirSync(dir);
    const server = boot({ strictMode: true });
    assert.equal(await server.openDirectory(dir), undefined);
    assert.equal((await server.detail(dir)).status, "skipped");
    await server.stop();
  });

  it("blocks a failed fetch in strict mode", async () => {
    const fx = fixture();
    git(fx.repo, "remote", "set-url", "origin", join(fx.root, "missing.git"));
    const server = boot({ strictMode: true });
    await assert.rejects(server.openDirectory(fx.repo), /Could not fetch origin\/main/);
    await server.stop();
  });
});

describe("branch-sync.syncNow", () => {
  it("fetches and fast-forwards the workspace, ignoring branch patterns", async () => {
    const fx = fixture();
    const remoteSha = fx.push("main");
    const server = boot({ branchPatterns: "develop" });
    const result = await server.rpc(syncNowRpc, { workspaceId: "ws-manual", cwd: fx.repo });
    assert.equal(result.ok, true);
    assert.equal(result.record.status, "synced");
    assert.equal(result.record.trigger, "manual");
    assert.equal(sha(fx.repo, "HEAD"), remoteSha);
    const { statuses } = await server.rpc(getStatusRpc, {});
    assert.equal(statuses["ws-manual"].status, "synced");
    await server.stop();
    assert.equal(server.writes.at(-1).id, "ws-manual");
  });

  it("returns the reason when the fetch fails", async () => {
    const fx = fixture();
    git(fx.repo, "remote", "set-url", "origin", join(fx.root, "missing.git"));
    const server = boot();
    const result = await server.rpc(syncNowRpc, { workspaceId: "ws-x", cwd: fx.repo });
    assert.equal(result.ok, false);
    assert.match(result.reason, /Could not fetch origin\/main/);
    await server.stop();
  });
});

describe("linking a worktree whose final path differs from the request", () => {
  it("re-keys the record from worktree.create.after so workspace.create.after links it", async () => {
    const fx = fixture();
    fx.push("develop");
    const server = boot({ updateLocalBaseBranch: false });
    await server.branchOff(fx);
    // Paseo picked a unique slug and branch name after the before hook ran.
    const finalPath = join(fx.root, "wt-2");
    mkdirSync(finalPath);
    await server.worktreeCreated(fx, `${finalPath}/`, "feat-2", `${fx.repo}/`);
    assert.equal(await server.detail(fx.worktreePath), null);
    await server.created("ws-moved", finalPath);
    const { statuses, detail } = await server.rpc(getStatusRpc, { workspaceId: "ws-moved" });
    assert.equal(statuses["ws-moved"].status, "synced");
    assert.equal(detail.path, realpathSync(finalPath));
    assert.equal(detail.usedRemoteRef, true);
    await server.stop();
    const last = server.writes.at(-1);
    assert.equal(last.id, "ws-moved");
    assert.equal(last.value[WORKSPACE_METADATA_KEY].status, "synced");
  });

  it("links when the workspace is created before the worktree hook reports the final path", async () => {
    const fx = fixture();
    const server = boot();
    await server.branchOff(fx);
    const finalPath = join(fx.root, "wt-3");
    await server.created("ws-early", finalPath);
    await server.worktreeCreated(fx, finalPath, "feat-3");
    const { statuses } = await server.rpc(getStatusRpc, {});
    assert.equal(statuses["ws-early"].status, "up-to-date");
    await server.stop();
  });

  it("keeps the record in place when the path did not change", async () => {
    const fx = fixture();
    const server = boot();
    await server.branchOff(fx);
    await server.worktreeCreated(fx, fx.worktreePath);
    await server.created("ws-same", fx.worktreePath);
    const { statuses } = await server.rpc(getStatusRpc, {});
    assert.equal(statuses["ws-same"].status, "up-to-date");
    await server.stop();
  });

  it("does not claim a record from another checkout or an unrelated branch", async () => {
    const fx = fixture();
    const server = boot();
    await server.branchOff(fx);
    await server.worktreeCreated(fx, join(fx.root, "elsewhere"), "feat-2", fx.writer);
    await server.worktreeCreated(fx, join(fx.root, "other-branch"), "bugfix");
    assert.equal((await server.detail(fx.worktreePath)).status, "up-to-date");
    await server.stop();
  });
});

describe("shared deadline", () => {
  const options = (budget, patch = {}) => ({
    patterns: [],
    fetchTimeoutMs: 20_000,
    updateLocalBaseBranch: true,
    pullLocalWorkspace: true,
    budget,
    ...patch,
  });
  const hangingRemote = (fx) => {
    git(fx.repo, "config", "protocol.ext.allow", "always");
    git(fx.repo, "remote", "set-url", "origin", "ext::sleep 5");
  };

  it("leaves room under Paseo's 30 second limit even with the longest fetch timeout", () => {
    assert.ok(HOOK_BUDGET_MS <= 26_000);
    assert.ok(MAX_FETCH_TIMEOUT_SECONDS * 1000 + LOCAL_GIT_TIMEOUT_MS <= HOOK_BUDGET_MS);
  });

  it("cuts a hung fetch off at the deadline rather than the fetch timeout", async () => {
    const fx = fixture();
    hangingRemote(fx);
    const started = Date.now();
    const outcome = await syncDirectory(fx.repo, options({ deadline: Date.now() + 1200 }));
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 3000, `took ${elapsed}ms`);
    assert.equal(outcome.status, "fetch-failed");
    assert.equal(outcome.reason, "out-of-time");
    assert.match(outcome.message, /ran out of time/);
  });

  it("caps a hung fetch at its own timeout when the budget is larger", async () => {
    const fx = fixture();
    hangingRemote(fx);
    const outcome = await syncBranchOff(fx.repo, "develop", options({ deadline: Date.now() + 20_000 }, { fetchTimeoutMs: 800 }));
    assert.equal(outcome.status, "fetch-failed");
    assert.equal(outcome.reason, null);
    assert.equal(outcome.message, "timed out after 1s");
  });

  it("runs no git at all once the budget is spent", async () => {
    const fx = fixture();
    const before = sha(fx.repo, "HEAD");
    fx.push("main");
    const outcome = await syncDirectory(fx.repo, options({ deadline: Date.now() - 1 }));
    assert.equal(outcome.status, "error");
    assert.equal(outcome.reason, "out-of-time");
    assert.equal(sha(fx.repo, "HEAD"), before);
  });
});

describe("waiting hooks bound their non-git waits", () => {
  const never = () => new Promise(() => {});
  const late = (ms) => () =>
    new Promise((resolve) => setTimeout(() => resolve({ status: "ready", revision: "r", values: defaultSettings() }), ms));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  it("returns at the hook deadline when settings never load, without running git", async () => {
    const fx = fixture();
    const localBefore = sha(fx.repo, "refs/heads/develop");
    const trackingBefore = sha(fx.repo, "refs/remotes/origin/develop");
    fx.push("develop");
    const server = boot({}, undefined, { read: never, options: { hookBudgetMs: 400 } });
    const started = Date.now();
    assert.equal(await server.branchOff(fx), undefined);
    assert.ok(Date.now() - started < 1500, `took ${Date.now() - started}ms`);
    assert.equal(sha(fx.repo, "refs/heads/develop"), localBefore);
    assert.equal(sha(fx.repo, "refs/remotes/origin/develop"), trackingBefore);
    assert.equal(await server.detail(fx.worktreePath), null);
    await server.stop();
  });

  it("runs no git after the deadline when settings arrive late", async () => {
    const fx = fixture();
    git(fx.repo, "checkout", "-q", "develop");
    const headBefore = sha(fx.repo, "HEAD");
    const trackingBefore = sha(fx.repo, "refs/remotes/origin/develop");
    fx.push("develop");
    const server = boot({}, undefined, { read: late(700), options: { hookBudgetMs: 300 } });
    assert.equal(await server.openDirectory(fx.repo), undefined);
    // Let the late settings read resolve, then give anything wrongly chained onto it time to run.
    await sleep(1200);
    assert.equal(sha(fx.repo, "HEAD"), headBefore);
    assert.equal(sha(fx.repo, "refs/remotes/origin/develop"), trackingBefore);
    assert.equal(await server.detail(fx.repo), null);
    await server.stop();
  });

  it("skips syncing after the settings read timeout even when budget remains", async () => {
    const fx = fixture();
    const localBefore = sha(fx.repo, "refs/heads/develop");
    const trackingBefore = sha(fx.repo, "refs/remotes/origin/develop");
    fx.push("develop");
    // The saved settings say off; they arrive after the read timeout but well inside the budget.
    const read = () =>
      new Promise((resolve) =>
        setTimeout(() => resolve({ status: "ready", revision: "r", values: { ...defaultSettings(), enabled: false } }), 400),
      );
    const server = boot({}, undefined, { read, options: { hookBudgetMs: 20_000, settingsReadTimeoutMs: 100 } });
    const started = Date.now();
    assert.equal(await server.branchOff(fx), undefined);
    assert.ok(Date.now() - started < 1500, `took ${Date.now() - started}ms`);
    await sleep(700);
    assert.equal(sha(fx.repo, "refs/heads/develop"), localBefore);
    assert.equal(sha(fx.repo, "refs/remotes/origin/develop"), trackingBefore);
    assert.equal(await server.detail(fx.worktreePath), null);
    await server.stop();
  });

  for (const [name, read] of [
    ["invalid", async () => ({ status: "invalid", revision: "r", error: "bad document" })],
    ["unreadable", async () => {
      throw new Error("settings store offline");
    }],
  ]) {
    it(`skips syncing when stored settings are ${name}`, async () => {
      const fx = fixture();
      git(fx.repo, "checkout", "-q", "develop");
      const headBefore = sha(fx.repo, "HEAD");
      const trackingBefore = sha(fx.repo, "refs/remotes/origin/develop");
      fx.push("develop");
      const server = boot({}, undefined, { read });
      assert.equal(await server.branchOff(fx), undefined);
      assert.equal(await server.openDirectory(fx.repo), undefined);
      assert.equal(sha(fx.repo, "HEAD"), headBefore);
      assert.equal(sha(fx.repo, "refs/remotes/origin/develop"), trackingBefore);
      assert.equal(await server.detail(fx.worktreePath), null);
      assert.equal(await server.detail(fx.repo), null);
      await server.stop();
    });
  }

  it("stops waiting when Paseo cancels the hook during the settings read", async () => {
    const fx = fixture();
    const controller = new AbortController();
    const server = boot({}, controller.signal, { read: never, options: { hookBudgetMs: 20_000 } });
    setTimeout(() => controller.abort(), 100);
    const started = Date.now();
    assert.equal(await server.branchOff(fx), undefined);
    assert.ok(Date.now() - started < 1500, `took ${Date.now() - started}ms`);
    assert.equal(await server.detail(fx.worktreePath), null);
    await server.stop();
  });
});

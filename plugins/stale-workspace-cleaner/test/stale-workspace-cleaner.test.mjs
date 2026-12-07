// Unit tests and real-git integration tests for the stale workspace cleaner.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import "./ts-resolve.mjs";

const base = realpathSync(mkdtempSync(join(tmpdir(), "stale-cleaner-")));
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

const { parsePorcelainZ, summarizeStatus, isIgnoredUntracked, checkWorktreeSafety, headContainment, resolveMainRepoRoot } =
  await import("../server/git.ts");
const { parseGitHubRemote, indexMergedPrs, fallbackSelectors, parsePrView, MergedPrResolver } = await import("../server/pr.ts");
const { runCleanup, lastActivityOf, describeWorkspace } = await import("../server/cleaner.ts");
const { cleanupSettingsSchema, parsePathList } = await import("../shared/settings.ts");
const { cleanupReportSchema } = await import("../shared/rpc.ts");

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const sha = (cwd, ref = "HEAD") => git(cwd, "rev-parse", ref);

let counter = 0;
function commitFile(cwd, file, content, message) {
  writeFileSync(join(cwd, file), content);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", message ?? `edit ${file}`);
}

/** A bare remote, a main checkout cloned from it, and a feature worktree pushed with an upstream. */
function repoFixture() {
  const root = join(base, `case-${++counter}`);
  mkdirSync(root);
  const remote = join(root, "remote.git");
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  const repo = join(root, "repo");
  git(root, "clone", "-q", remote, repo);
  git(repo, "checkout", "-q", "-b", "main");
  commitFile(repo, "README.md", "hello\n", "init");
  git(repo, "push", "-q", "-u", "origin", "main");
  git(repo, "remote", "set-head", "origin", "main");
  const worktree = join(root, "wt");
  git(repo, "worktree", "add", "-q", "-b", "feat/x", worktree, "main");
  commitFile(worktree, "feature.txt", "one\n", "feature one");
  commitFile(worktree, "feature.txt", "one\ntwo\n", "feature two");
  git(worktree, "push", "-q", "-u", "origin", "feat/x");
  return { root, remote, repo, worktree };
}

/** Squash-merges feat/x into main on the remote, deletes the remote branch, and prunes it locally. */
function squashMerge(fx) {
  const prHead = sha(fx.worktree);
  git(fx.repo, "fetch", "-q", "origin");
  git(fx.repo, "merge", "-q", "--squash", "origin/feat/x");
  git(fx.repo, "commit", "-q", "-m", "feat: x (#42)");
  git(fx.repo, "push", "-q", "origin", "main");
  git(fx.repo, "push", "-q", "origin", "--delete", "feat/x");
  git(fx.repo, "fetch", "-q", "--prune", "origin");
  return prHead;
}

const settings = (patch = {}) => cleanupSettingsSchema.parse(patch);

/** Fake gh: `repo view` returns the default branch (or fails when null), `pr list` returns the PRs. */
function fakeGh(prs, defaultBranch, calls = []) {
  return async (args) => {
    calls.push(args);
    if (args[0] === "repo") {
      return defaultBranch
        ? { ok: true, stdout: `${defaultBranch}\n` }
        : { ok: false, message: "HTTP 404", exitCode: 1, notFound: false };
    }
    if (args[0] === "pr" && args[1] === "list") return { ok: true, stdout: JSON.stringify(prs) };
    return { ok: false, message: "no pull requests found", exitCode: 1, notFound: false };
  };
}

// ---------------------------------------------------------------------------

describe("git status parsing", () => {
  it("parses -z porcelain output including renames and spaces", () => {
    const out = " M src/a.ts\0R  new name.ts\0old name.ts\0?? paseo.json\0?? notes/todo.md\0UU conflict.txt\0";
    assert.deepEqual(parsePorcelainZ(out), [
      { code: " M", path: "src/a.ts" },
      { code: "R ", path: "new name.ts", origPath: "old name.ts" },
      { code: "??", path: "paseo.json" },
      { code: "??", path: "notes/todo.md" },
      { code: "UU", path: "conflict.txt" },
    ]);
  });

  it("separates tracked changes, real untracked files, and ignored untracked files", () => {
    const entries = parsePorcelainZ(" M src/a.ts\0?? paseo.json\0?? notes/todo.md\0 D gone.ts\0");
    assert.deepEqual(summarizeStatus(entries, ["paseo.json"]), {
      tracked: ["src/a.ts", "gone.ts"],
      untracked: ["notes/todo.md"],
      ignoredUntracked: ["paseo.json"],
    });
  });

  it("matches ignored paths exactly or by folder prefix only", () => {
    assert.equal(isIgnoredUntracked("paseo.json", ["paseo.json"]), true);
    assert.equal(isIgnoredUntracked("sub/paseo.json", ["paseo.json"]), false);
    assert.equal(isIgnoredUntracked("paseo.json.bak", ["paseo.json"]), false);
    assert.equal(isIgnoredUntracked(".cache/a/b", [".cache/"]), true);
    assert.equal(isIgnoredUntracked(".cachex", [".cache/"]), false);
    assert.equal(isIgnoredUntracked("paseo.json", ["./paseo.json"]), true);
  });

  it("parses comma separated ignore lists", () => {
    assert.deepEqual(parsePathList(" paseo.json, ./tmp/ ,\n paseo.json,,"), ["paseo.json", "tmp/"]);
    assert.deepEqual(settings({}).ignoredUntrackedFiles, ["paseo.json"]);
    assert.deepEqual(settings({ ignoredUntrackedFiles: "a.json, b/" }).ignoredUntrackedFiles, ["a.json", "b/"]);
  });

  it("uses the requested defaults", () => {
    const values = settings({});
    assert.equal(values.autoArchiveMergedPrs, true);
    assert.equal(values.autoArchiveStale, true);
    assert.equal(values.mergedPrGraceHours, 0);
    assert.equal(values.includeLocalCheckouts, true);
    assert.throws(() => settings({ mergedPrGraceHours: 169 }));
    assert.throws(() => settings({ mergedPrGraceHours: 1.5 }));
  });
});

describe("checkWorktreeSafety with real git", () => {
  it("ignores an untracked paseo.json but still blocks other untracked files and tracked changes", async () => {
    const fx = repoFixture();
    const options = { ignoredUntrackedFiles: ["paseo.json"] };
    assert.deepEqual(await checkWorktreeSafety(fx.worktree, options), { safe: true });

    writeFileSync(join(fx.worktree, "paseo.json"), "{}\n");
    assert.deepEqual(await checkWorktreeSafety(fx.worktree, options), { safe: true });
    // Without the ignore list paseo.json is local work like any other file.
    assert.equal((await checkWorktreeSafety(fx.worktree, { ignoredUntrackedFiles: [] })).safe, false);

    writeFileSync(join(fx.worktree, "scratch.md"), "notes\n");
    const untracked = await checkWorktreeSafety(fx.worktree, options);
    assert.deepEqual(untracked, { safe: false, reason: "untracked files (1 paths)" });
    rmSync(join(fx.worktree, "scratch.md"));

    writeFileSync(join(fx.worktree, "feature.txt"), "changed\n");
    const tracked = await checkWorktreeSafety(fx.worktree, options);
    assert.equal(tracked.safe, false);
    assert.match(tracked.reason, /uncommitted changes to tracked files \(1 paths\)/);
  });

  it("allows a clean squash-merged worktree only through the merged PR", async () => {
    const fx = repoFixture();
    const prHead = squashMerge(fx);
    writeFileSync(join(fx.worktree, "paseo.json"), "{}\n");
    const ignored = ["paseo.json"];

    // The upstream is gone and the commits are on no remote branch: unsafe without PR context.
    const unmerged = await checkWorktreeSafety(fx.worktree, { ignoredUntrackedFiles: ignored });
    assert.equal(unmerged.safe, false);
    assert.match(unmerged.reason, /not on any remote branch/);

    const merged = await checkWorktreeSafety(fx.worktree, {
      ignoredUntrackedFiles: ignored,
      mergedPr: { number: 42, headRefOid: prHead },
    });
    assert.equal(merged.safe, true);
  });

  it("blocks a squash-merged worktree with modified tracked files", async () => {
    const fx = repoFixture();
    const prHead = squashMerge(fx);
    writeFileSync(join(fx.worktree, "feature.txt"), "edited after merge\n");
    const result = await checkWorktreeSafety(fx.worktree, {
      ignoredUntrackedFiles: ["paseo.json"],
      mergedPr: { number: 42, headRefOid: prHead },
    });
    assert.equal(result.safe, false);
    assert.match(result.reason, /tracked files/);
  });

  it("blocks a squash-merged worktree with commits after the PR head", async () => {
    const fx = repoFixture();
    const prHead = squashMerge(fx);
    commitFile(fx.worktree, "later.txt", "follow-up\n", "follow-up");
    const result = await checkWorktreeSafety(fx.worktree, { mergedPr: { number: 42, headRefOid: prHead } });
    assert.deepEqual(result, { safe: false, reason: "local commits that are not in merged PR #42" });
    assert.equal((await headContainment(fx.worktree, prHead)).kind, "diverged");
  });

  it("resolves the main repository root from a worktree", async () => {
    const fx = repoFixture();
    assert.equal(await resolveMainRepoRoot(fx.worktree), realpathSync(fx.repo));
  });
});

// ---------------------------------------------------------------------------

describe("GitHub pull request helpers", () => {
  it("parses GitHub remotes", () => {
    const expected = { host: "github.com", owner: "acme", name: "app" };
    assert.deepEqual(parseGitHubRemote("git@github.com:acme/app.git"), expected);
    assert.deepEqual(parseGitHubRemote("https://github.com/acme/app"), expected);
    assert.deepEqual(parseGitHubRemote("ssh://git@github.com/acme/app.git"), expected);
    assert.equal(parseGitHubRemote("/tmp/remote.git"), null);
    assert.equal(parseGitHubRemote("https://github.com/acme/app/extra"), null);
  });

  it("indexes merged PRs and only matches fork PRs as owner/branch", () => {
    const index = indexMergedPrs(
      JSON.stringify([
        { number: 1, headRefName: "feat/x", headRefOid: "a", mergedAt: "2026-01-01T00:00:00Z", isCrossRepository: false },
        { number: 5, headRefName: "feat/x", headRefOid: "b", mergedAt: "2026-02-01T00:00:00Z", isCrossRepository: false },
        {
          number: 7,
          headRefName: "main",
          headRefOid: "c",
          mergedAt: "2026-02-01T00:00:00Z",
          isCrossRepository: true,
          headRepositoryOwner: { login: "someone" },
        },
        { number: 9, headRefName: "broken", mergedAt: null },
      ]),
    );
    assert.equal(index.byBranch.get("feat/x").number, 5, "newest merge wins");
    assert.equal(index.byBranch.has("main"), false, "a fork's main never matches the local main");
    assert.equal(index.byBranch.get("someone/main").number, 7);
    assert.equal(index.byBranch.has("broken"), false);
    assert.equal(indexMergedPrs("not json").byBranch.size, 0);
  });

  it("only falls back to gh pr view for PR-numbered or owner/branch names", () => {
    assert.deepEqual(fallbackSelectors("pr1234-fix-login"), ["1234"]);
    assert.deepEqual(fallbackSelectors("pr-77"), ["77"]);
    assert.deepEqual(fallbackSelectors("someone/fix-thing"), ["someone:fix-thing"]);
    assert.deepEqual(fallbackSelectors("fix-thing"), []);
    assert.deepEqual(fallbackSelectors("feat/login"), [], "conventional prefixes are topic branches");
    assert.deepEqual(fallbackSelectors("Fix/login"), []);
    assert.equal(parsePrView(JSON.stringify({ number: 3, state: "OPEN", headRefName: "x" })), null);
    assert.equal(
      parsePrView(JSON.stringify({ number: 3, state: "MERGED", headRefName: "x", headRefOid: "z", mergedAt: "2026-01-01T00:00:00Z" })).number,
      3,
    );
  });

  it("lists merged PRs once per repository and survives gh failures", async () => {
    const fx = repoFixture();
    git(fx.repo, "remote", "set-url", "origin", "git@github.com:acme/app.git");
    const second = join(fx.root, "wt2");
    git(fx.repo, "worktree", "add", "-q", "-b", "feat/y", second, "main");
    const calls = [];
    const runGh = fakeGh(
      [{ number: 42, headRefName: "feat/x", headRefOid: "abc", mergedAt: "2026-01-01T00:00:00Z", isCrossRepository: false }],
      "main",
      calls,
    );
    const resolver = new MergedPrResolver({ runGh });
    const first = await resolver.lookup(fx.worktree);
    assert.equal(first.pr.number, 42);
    assert.equal(first.branch, "feat/x");
    assert.equal(first.repoRoot, realpathSync(fx.repo));
    const other = await resolver.lookup(second);
    assert.equal(other.pr, null);
    const lists = calls.filter((args) => args[0] === "pr" && args[1] === "list");
    assert.equal(lists.length, 1, "one gh pr list call for both worktrees");
    assert.equal(calls.filter((args) => args[0] === "repo").length, 1, "one gh repo view call per repository");
    assert.deepEqual(lists[0].slice(0, 4), ["pr", "list", "--repo", "github.com/acme/app"]);
    assert.ok(lists[0].includes("merged"));

    // The default branch is never matched, even if a PR used it as its head.
    const onMain = await resolver.lookup(fx.repo);
    assert.equal(onMain.pr, null);

    const failing = new MergedPrResolver({
      runGh: async () => ({ ok: false, message: "gh: not logged in", exitCode: 4, notFound: false }),
    });
    assert.equal((await failing.lookup(fx.worktree)).pr, null);
    const missing = new MergedPrResolver({
      runGh: async () => ({ ok: false, message: "spawn gh ENOENT", exitCode: null, notFound: true }),
    });
    assert.equal((await missing.lookup(fx.worktree)).pr, null);
  });

  it("never classifies a default branch as merged when origin/HEAD is absent", async () => {
    const fx = repoFixture();
    git(fx.repo, "remote", "set-url", "origin", "git@github.com:acme/app.git");
    git(fx.repo, "remote", "set-head", "origin", "-d");
    // A same-repo PR whose head was `main` (or the custom default) must not match local checkouts of it.
    const prs = [
      { number: 7, headRefName: "main", headRefOid: "abc", mergedAt: "2026-01-01T00:00:00Z", isCrossRepository: false },
      { number: 8, headRefName: "stable", headRefOid: "abc", mergedAt: "2026-01-01T00:00:00Z", isCrossRepository: false },
      { number: 9, headRefName: "feat/x", headRefOid: "abc", mergedAt: "2026-01-01T00:00:00Z", isCrossRepository: false },
    ];
    const stable = join(fx.root, "stable");
    git(fx.repo, "worktree", "add", "-q", "-b", "stable", stable, "main");

    // gh repo view fails and origin/HEAD is gone: main stays protected, and every branch fails closed.
    const unknown = new MergedPrResolver({ runGh: fakeGh(prs, null) });
    assert.equal((await unknown.lookup(fx.repo)).pr, null);
    assert.equal((await unknown.lookup(stable)).pr, null);
    const unknownFeature = await unknown.lookup(fx.worktree);
    assert.equal(unknownFeature.pr, null);
    assert.equal(unknownFeature.note, "default branch unknown");

    // GitHub reports a custom default branch: it is protected even though origin/HEAD is absent.
    const known = new MergedPrResolver({ runGh: fakeGh(prs, "stable") });
    assert.equal((await known.lookup(stable)).pr, null);
    assert.equal((await known.lookup(fx.repo)).pr, null, "main is always protected");
    assert.equal((await known.lookup(fx.worktree)).pr.number, 9);
  });

  it("fails closed when gh repo view fails even if a stale origin/HEAD points elsewhere", async () => {
    const fx = repoFixture();
    git(fx.repo, "remote", "set-url", "origin", "git@github.com:acme/app.git");
    // The fixture leaves origin/HEAD -> origin/main, but GitHub's default is now `stable`.
    assert.equal(git(fx.repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"), "origin/main");
    const stable = join(fx.root, "stable");
    git(fx.repo, "worktree", "add", "-q", "-b", "stable", stable, "main");
    const prs = [
      { number: 8, headRefName: "stable", headRefOid: "abc", mergedAt: "2026-01-01T00:00:00Z", isCrossRepository: false },
      { number: 9, headRefName: "feat/x", headRefOid: "abc", mergedAt: "2026-01-01T00:00:00Z", isCrossRepository: false },
    ];
    const calls = [];
    const resolver = new MergedPrResolver({ runGh: fakeGh(prs, null, calls) });
    const result = await resolver.lookup(stable);
    assert.equal(result.pr, null, "stable must not be classified as merged");
    assert.equal(result.note, "default branch unknown");
    assert.equal((await resolver.lookup(fx.worktree)).pr, null);
    assert.equal(calls.filter((args) => args[0] === "pr").length, 0, "no PR list without a trusted default branch");
  });

  it("skips repositories that are not on GitHub without calling gh", async () => {
    const fx = repoFixture();
    let called = false;
    const resolver = new MergedPrResolver({
      runGh: async () => {
        called = true;
        return { ok: true, stdout: "[]" };
      },
    });
    const result = await resolver.lookup(fx.worktree);
    assert.equal(result.pr, null);
    assert.equal(called, false);
  });
});

// ---------------------------------------------------------------------------

const NOW = new Date("2026-12-07T12:00:00Z");
const daysAgo = (days) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
const hoursAgo = (hours) => new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString();

function workspace(id, patch = {}) {
  return {
    id,
    name: id,
    title: id,
    workspaceDirectory: `/work/${id}`,
    workspaceKind: "worktree",
    pinnedAt: null,
    archivingAt: null,
    status: "done",
    setupStatus: "done",
    activityAt: daysAgo(1),
    lastUserMessageAt: null,
    createdAt: daysAgo(20),
    ...patch,
  };
}

function agent(id, workspaceId, patch = {}) {
  return {
    id,
    workspaceId,
    cwd: `/work/${workspaceId}`,
    status: "idle",
    updatedAt: daysAgo(1),
    lastUserMessageAt: null,
    attentionTimestamp: null,
    createdAt: daysAgo(20),
    ...patch,
  };
}

function fakePaseo(workspaces, agents = []) {
  const archived = [];
  const page = (entries) => ({ entries, pageInfo: { hasMore: false, nextCursor: null } });
  return {
    archived,
    workspaces: {
      list: async () => page(workspaces),
      ref: (target) => {
        const id = typeof target === "string" ? target : target.id;
        return {
          refresh: async () => workspaces.find((w) => w.id === id) ?? null,
          archive: async () => {
            archived.push(id);
            return { error: null };
          },
        };
      },
    },
    agents: { list: async () => page(agents.map((a) => ({ agent: a }))) },
  };
}

/** Deps with merged PRs by workspace directory; git safety always passes unless overridden. */
function fakeDeps(mergedByCwd = {}, patch = {}) {
  const pruned = [];
  return {
    pruned,
    deps: {
      readRecords: async () => new Map(),
      checkSafety: async () => ({ safe: true }),
      checkTrackedClean: async () => ({ safe: true }),
      lookupMergedPr: async (cwd) => ({ branch: "b", repoRoot: "/repo", pr: mergedByCwd[cwd] ?? null }),
      headContainment: async () => ({ kind: "equal" }),
      resolveRepoRoot: async () => "/repo",
      pruneWorktrees: async (root) => {
        pruned.push(root);
        return { ok: true };
      },
      ...patch,
    },
  };
}

const mergedPr = (number, mergedAt) => ({ number, headRefName: "b", headRefOid: "abc", mergedAt });

describe("runCleanup", () => {
  it("archives merged PR worktrees past the grace period and reports the reason", async () => {
    const workspaces = [
      workspace("old-merge", { activityAt: hoursAgo(1) }),
      workspace("fresh-merge", { activityAt: hoursAgo(1) }),
      workspace("active", { activityAt: hoursAgo(1) }),
    ];
    const { deps } = fakeDeps({
      "/work/old-merge": mergedPr(1234, hoursAgo(30)),
      "/work/fresh-merge": mergedPr(1300, hoursAgo(2)),
    });
    const report = await runCleanup({
      paseo: fakePaseo(workspaces),
      settings: settings({ mergedPrGraceHours: 24 }),
      dryRun: true,
      now: NOW,
      deps,
    });
    assert.deepEqual(
      report.archived.map((e) => [e.workspaceId, e.cause, e.reason, e.prNumber]),
      [["old-merge", "merged-pr", "Merged PR #1234", 1234]],
    );
    assert.equal(report.skipped.length, 0, "fresh workspaces are not reported");
    cleanupReportSchema.parse(report);

    const noGrace = await runCleanup({
      paseo: fakePaseo(workspaces),
      settings: settings({ mergedPrGraceHours: 0 }),
      dryRun: true,
      now: NOW,
      deps,
    });
    assert.deepEqual(noGrace.archived.map((e) => e.workspaceId).sort(), ["fresh-merge", "old-merge"]);
  });

  it("ignores merged PRs when the feature is off, for workspaces created after the merge, and for diverged HEADs", async () => {
    const workspaces = [
      workspace("a", { activityAt: hoursAgo(1) }),
      workspace("b", { activityAt: hoursAgo(1), createdAt: hoursAgo(5) }),
      workspace("c", { activityAt: hoursAgo(1) }),
    ];
    const merged = {
      "/work/a": mergedPr(1, hoursAgo(10)),
      "/work/b": mergedPr(2, hoursAgo(10)),
      "/work/c": mergedPr(3, hoursAgo(10)),
    };
    const { deps } = fakeDeps(merged, {
      headContainment: async (cwd) => (cwd === "/work/c" ? { kind: "diverged" } : { kind: "equal" }),
    });
    const off = await runCleanup({
      paseo: fakePaseo(workspaces),
      settings: settings({ autoArchiveMergedPrs: false }),
      dryRun: true,
      now: NOW,
      deps,
    });
    assert.equal(off.archived.length, 0);
    const on = await runCleanup({ paseo: fakePaseo(workspaces), settings: settings(), dryRun: true, now: NOW, deps });
    assert.deepEqual(on.archived.map((e) => e.workspaceId), ["a"]);
  });

  it("still protects pinned and running merged worktrees", async () => {
    const workspaces = [
      workspace("pinned", { pinnedAt: daysAgo(3) }),
      workspace("busy"),
    ];
    const agents = [agent("ag1", "busy", { status: "running" })];
    const { deps } = fakeDeps({
      "/work/pinned": mergedPr(1, hoursAgo(10)),
      "/work/busy": mergedPr(2, hoursAgo(10)),
    });
    const report = await runCleanup({ paseo: fakePaseo(workspaces, agents), settings: settings(), dryRun: true, now: NOW, deps });
    assert.equal(report.archived.length, 0);
    assert.deepEqual(report.skipped.map((s) => s.reason), ["pinned", "agent ag1 is running"]);
  });

  it("skips unmerged stale workspaces on scheduled runs when autoArchiveStale is off, but keeps merged PRs and manual runs", async () => {
    const workspaces = [
      workspace("stale", { activityAt: daysAgo(10) }),
      workspace("merged", { activityAt: hoursAgo(1) }),
    ];
    const agents = [agent("a1", "stale", { updatedAt: daysAgo(10) }), agent("a2", "merged", { updatedAt: hoursAgo(1) })];
    const values = settings({ autoArchiveStale: false });

    const scheduledFake = fakeDeps({ "/work/merged": mergedPr(77, hoursAgo(3)) });
    const scheduledPaseo = fakePaseo(workspaces, agents);
    const scheduled = await runCleanup({
      paseo: scheduledPaseo,
      settings: values,
      dryRun: false,
      trigger: "scheduled",
      now: NOW,
      deps: scheduledFake.deps,
    });
    assert.deepEqual(scheduledPaseo.archived, ["merged"]);
    assert.deepEqual(scheduled.archived.map((e) => e.reason), ["Merged PR #77"]);
    assert.equal(scheduled.skipped.length, 1);
    assert.match(scheduled.skipped[0].reason, /inactive 10d; automatic archiving of stale workspaces is off/);

    const preview = await runCleanup({
      paseo: fakePaseo(workspaces, agents),
      settings: values,
      dryRun: true,
      trigger: "manual",
      now: NOW,
      deps: fakeDeps({ "/work/merged": mergedPr(77, hoursAgo(3)) }).deps,
    });
    assert.deepEqual(
      preview.archived.map((e) => [e.workspaceId, e.reason]),
      [
        ["stale", "Inactive 10d"],
        ["merged", "Merged PR #77"],
      ],
    );
  });

  it("uses attached agent timestamps for local checkouts instead of the bulk-updated workspace time", async () => {
    const workspaces = [
      // Paseo bumped updatedAt/activityAt on every local checkout of the repository 1.9 days ago.
      workspace("local-old", { workspaceKind: "local_checkout", activityAt: daysAgo(1.9), createdAt: daysAgo(30) }),
      workspace("local-recent", { workspaceKind: "local_checkout", activityAt: daysAgo(1.9), createdAt: daysAgo(30) }),
      workspace("local-empty", { workspaceKind: "local_checkout", activityAt: daysAgo(1.9), createdAt: daysAgo(12) }),
      workspace("worktree-bumped", { activityAt: daysAgo(1.9) }),
    ];
    const agents = [
      agent("a1", "local-old", { updatedAt: daysAgo(10), createdAt: daysAgo(25) }),
      agent("a2", "local-recent", { updatedAt: daysAgo(10) }),
      agent("a3", "local-recent", { updatedAt: daysAgo(2), lastUserMessageAt: daysAgo(3) }),
      agent("a4", "worktree-bumped", { updatedAt: daysAgo(10) }),
    ];
    const records = new Map([["local-old", { workspaceId: "local-old", updatedAt: daysAgo(1.9) }]]);
    const { deps } = fakeDeps({}, { readRecords: async () => records });
    const report = await runCleanup({ paseo: fakePaseo(workspaces, agents), settings: settings(), dryRun: true, now: NOW, deps });
    assert.deepEqual(
      report.archived.map((e) => [e.workspaceId, e.reason]),
      [
        ["local-old", "Inactive 10d"],
        ["local-empty", "Inactive 12d"],
      ],
    );

    const view = describeWorkspace(workspaces[0], records.get("local-old"));
    assert.equal(lastActivityOf(view, [agents[0]]), Date.parse(daysAgo(10)));
    // A worktree still counts its own workspace activity.
    const worktreeView = describeWorkspace(workspaces[3], undefined);
    assert.equal(lastActivityOf(worktreeView, [agents[3]]), Date.parse(daysAgo(1.9)));
  });

  it("keeps local checkouts when includeLocalCheckouts is off", async () => {
    const workspaces = [workspace("local", { workspaceKind: "local_checkout", createdAt: daysAgo(30) })];
    const report = await runCleanup({
      paseo: fakePaseo(workspaces),
      settings: settings({ includeLocalCheckouts: false }),
      dryRun: true,
      now: NOW,
      deps: fakeDeps().deps,
    });
    assert.equal(report.archived.length, 0);
    assert.match(report.skipped[0].reason, /local checkout/);
  });

  it("passes the ignore list and merged PR to the git safety check", async () => {
    const calls = [];
    const { deps } = fakeDeps(
      { "/work/merged": mergedPr(9, hoursAgo(3)) },
      {
        checkSafety: async (cwd, options) => {
          calls.push([cwd, options.ignoredUntrackedFiles, options.mergedPr]);
          return cwd === "/work/stale" ? { safe: false, reason: "untracked files (1 paths)" } : { safe: true };
        },
      },
    );
    const report = await runCleanup({
      paseo: fakePaseo([workspace("merged", { activityAt: hoursAgo(1) }), workspace("stale", { activityAt: daysAgo(9) })]),
      settings: settings(),
      dryRun: true,
      now: NOW,
      deps,
    });
    assert.deepEqual(calls, [
      ["/work/merged", ["paseo.json"], { number: 9, headRefOid: "abc" }],
      ["/work/stale", ["paseo.json"], null],
    ]);
    assert.deepEqual(report.archived.map((e) => e.workspaceId), ["merged"]);
    assert.deepEqual(report.skipped, [{ workspaceId: "stale", name: "stale", reason: "untracked files (1 paths)" }]);
  });

  it("prunes worktrees once per repository after a real run, never on a dry run, and survives prune errors", async () => {
    const workspaces = [
      workspace("w1", { activityAt: daysAgo(9) }),
      workspace("w2", { activityAt: daysAgo(9) }),
      workspace("w3", { activityAt: daysAgo(9) }),
      workspace("local", { workspaceKind: "local_checkout", createdAt: daysAgo(30) }),
    ];
    const roots = { "/work/w1": "/repo-a", "/work/w2": "/repo-a", "/work/w3": "/repo-b" };
    const make = () =>
      fakeDeps(
        {},
        {
          resolveRepoRoot: async (cwd) => roots[cwd] ?? null,
          pruneWorktrees: async (root) => {
            fake.pruned.push(root);
            return root === "/repo-b" ? { ok: false, message: "locked" } : { ok: true };
          },
        },
      );
    let fake = make();
    const dry = await runCleanup({ paseo: fakePaseo(workspaces), settings: settings(), dryRun: true, now: NOW, deps: fake.deps });
    assert.equal(dry.archived.length, 4);
    assert.deepEqual(fake.pruned, []);
    assert.deepEqual(dry.prunedRepos, []);

    fake = make();
    const paseo = fakePaseo(workspaces);
    const real = await runCleanup({ paseo, settings: settings(), dryRun: false, now: NOW, deps: fake.deps });
    assert.deepEqual(paseo.archived, ["w1", "w2", "w3", "local"]);
    assert.deepEqual(fake.pruned, ["/repo-a", "/repo-b"]);
    assert.deepEqual(real.prunedRepos, ["/repo-a"]);
    assert.equal(real.errors.length, 0);
  });

  it("archives a squash-merged worktree end to end with real git, and keeps it when a tracked file changes", async () => {
    const fx = repoFixture();
    const prHead = squashMerge(fx);
    writeFileSync(join(fx.worktree, "paseo.json"), "{}\n");
    const ws = workspace("squashed", { workspaceDirectory: fx.worktree, activityAt: hoursAgo(1), createdAt: daysAgo(3) });
    const lookupMergedPr = async () => ({
      branch: "feat/x",
      repoRoot: fx.repo,
      pr: { number: 42, headRefName: "feat/x", headRefOid: prHead, mergedAt: hoursAgo(2) },
    });
    const deps = {
      readRecords: async () => new Map(),
      lookupMergedPr,
      pruneWorktrees: async () => ({ ok: true }),
    };

    const ok = await runCleanup({ paseo: fakePaseo([ws]), settings: settings(), dryRun: true, now: NOW, deps });
    assert.deepEqual(ok.archived.map((e) => e.reason), ["Merged PR #42"]);

    writeFileSync(join(fx.worktree, "feature.txt"), "dirty\n");
    const blocked = await runCleanup({ paseo: fakePaseo([ws]), settings: settings(), dryRun: true, now: NOW, deps });
    assert.equal(blocked.archived.length, 0);
    assert.match(blocked.skipped[0].reason, /uncommitted changes to tracked files/);
  });

  it("blocks a merged worktree with tracked edits even when skipDirtyWorktrees is off", async () => {
    const fx = repoFixture();
    const prHead = squashMerge(fx);
    const ws = workspace("squashed", { workspaceDirectory: fx.worktree, activityAt: hoursAgo(1), createdAt: daysAgo(3) });
    const stale = workspace("stale", { workspaceDirectory: fx.worktree, activityAt: daysAgo(9) });
    const deps = {
      readRecords: async () => new Map(),
      lookupMergedPr: async (cwd) => ({
        branch: "feat/x",
        repoRoot: fx.repo,
        pr: { number: 42, headRefName: "feat/x", headRefOid: prHead, mergedAt: hoursAgo(2) },
      }),
      pruneWorktrees: async () => ({ ok: true }),
    };
    const values = settings({ skipDirtyWorktrees: false });

    // Untracked files and unpushed commits are not checked with the toggle off.
    writeFileSync(join(fx.worktree, "scratch.md"), "notes\n");
    const clean = await runCleanup({ paseo: fakePaseo([ws]), settings: values, dryRun: true, now: NOW, deps });
    assert.deepEqual(clean.archived.map((e) => e.reason), ["Merged PR #42"]);

    writeFileSync(join(fx.worktree, "feature.txt"), "dirty\n");
    const paseo = fakePaseo([ws]);
    const blocked = await runCleanup({ paseo, settings: values, dryRun: false, now: NOW, deps });
    assert.deepEqual(paseo.archived, []);
    assert.equal(blocked.archived.length, 0);
    assert.match(blocked.skipped[0].reason, /uncommitted changes to tracked files \(1 paths\)/);

    // An unmerged inactive workspace keeps the toggle semantics.
    const unmerged = await runCleanup({
      paseo: fakePaseo([stale]),
      settings: values,
      dryRun: true,
      now: NOW,
      deps: { ...deps, lookupMergedPr: async () => ({ branch: "feat/x", repoRoot: fx.repo, pr: null }) },
    });
    assert.deepEqual(unmerged.archived.map((e) => e.reason), ["Inactive 9d"]);
  });
});

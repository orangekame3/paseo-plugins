import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import "./ts-resolve.mjs";

const { normalizePath, parseWorktreeList, resolveSourceCheckout, shortBranchName } = await import("../shared/git-worktree.ts");
const { locateWorktree } = await import("../server/runner.ts");

const porcelain = [
  "worktree /home/me/repo",
  "HEAD 1111111111111111111111111111111111111111",
  "branch refs/heads/main",
  "",
  "worktree /home/me/.paseo/worktrees/abc/feat x",
  "HEAD 2222222222222222222222222222222222222222",
  "branch refs/heads/feat/x",
  "",
  "worktree /home/me/detached",
  "HEAD 3333333333333333333333333333333333333333",
  "detached",
  "",
].join("\n");

describe("git worktree porcelain", () => {
  it("parses entries, including paths with spaces", () => {
    const entries = parseWorktreeList(porcelain);
    assert.equal(entries.length, 3);
    assert.deepEqual(entries[1], {
      path: "/home/me/.paseo/worktrees/abc/feat x",
      head: "2222222222222222222222222222222222222222",
      branch: "refs/heads/feat/x",
      bare: false,
      detached: false,
    });
    assert.equal(entries[2].detached, true);
    assert.equal(entries[2].branch, null);
  });

  it("resolves the main checkout for a linked worktree", () => {
    const resolution = resolveSourceCheckout(porcelain, "/home/me/.paseo/worktrees/abc/feat x/");
    assert.equal(resolution?.sourceCheckout, "/home/me/repo");
    assert.equal(shortBranchName(resolution?.worktree.branch ?? null), "feat/x");
    assert.equal(resolveSourceCheckout(porcelain, ["/nope", "/home/me/detached"])?.sourceCheckout, "/home/me/repo");
  });

  it("returns null for the main checkout, unknown paths, single entries, and bare mains", () => {
    assert.equal(resolveSourceCheckout(porcelain, "/home/me/repo"), null);
    assert.equal(resolveSourceCheckout(porcelain, "/home/me/repo/"), null);
    assert.equal(resolveSourceCheckout(porcelain, "/elsewhere"), null);
    assert.equal(resolveSourceCheckout("worktree /home/me/repo\nHEAD abc\nbranch refs/heads/main\n", "/home/me/repo"), null);
    const bare = "worktree /srv/repo.git\nbare\n\nworktree /srv/wt\nHEAD abc\nbranch refs/heads/x\n";
    assert.equal(resolveSourceCheckout(bare, "/srv/wt"), null);
  });

  it("normalizes paths", () => {
    assert.equal(normalizePath("/a//b/./c/"), "/a/b/c");
    assert.equal(normalizePath("/a/b/../c"), "/a/c");
    assert.equal(normalizePath("/"), "/");
    assert.equal(normalizePath("/.."), "/");
    assert.equal(normalizePath("C:\\Users\\me\\repo\\"), "C:/Users/me/repo");
    assert.equal(normalizePath("a/../.."), "..");
  });
});

let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  hasGit = false;
}

describe("locateWorktree with real git", { skip: !hasGit && "git is not installed" }, () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "worktree-warmup-git-")));
  after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const linked = join(root, "linked");
  const git = (cwd, ...args) =>
    execFileSync("git", args, {
      cwd,
      stdio: "pipe",
      env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" },
    });

  it("finds the main checkout from a linked worktree and nothing from the main checkout", async () => {
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, "README.md"), "hi\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
    git(repo, "worktree", "add", "-q", "-b", "feat/warm", linked);

    const fromLinked = await locateWorktree(linked);
    assert.equal(normalizePath(fromLinked.worktreePath), normalizePath(linked));
    assert.equal(normalizePath(fromLinked.sourceCheckout), normalizePath(repo));
    assert.equal(fromLinked.branch, "feat/warm");

    const fromMain = await locateWorktree(repo);
    assert.equal(fromMain.sourceCheckout, null);

    assert.equal(await locateWorktree(root), null);
  });
});

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import "./ts-resolve.mjs";

const { createWarmupRunner, inspectRoot, locateWorktree } = await import("../server/runner.ts");
const { defaultSettings } = await import("../shared/settings.ts");

const posix = process.platform !== "win32";
let hasGit = true;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
} catch {
  hasGit = false;
}

describe("warmup runner end to end", { skip: (!hasGit || !posix) && "needs git and a POSIX shell" }, () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "worktree-warmup-e2e-")));
  const repo = join(root, "repo");
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe", env });
  let worktreeCount = 0;
  const addWorktree = () => {
    const path = join(root, `wt-${++worktreeCount}`);
    git(repo, "worktree", "add", "-q", "-b", `feat/${worktreeCount}`, path);
    return path;
  };

  before(() => {
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, ".gitignore"), ".env\n.env.*\n!.env.example\napps/web/.env.local\n");
    writeFileSync(join(repo, ".env.example"), "EXAMPLE=1\n");
    writeFileSync(join(repo, "package-lock.json"), "{}\n");
    // A tracked directory, so it exists in every new worktree.
    mkdirSync(join(repo, "apps/web"), { recursive: true });
    writeFileSync(join(repo, "apps/web/README.md"), "web\n");
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "init");
    // Ignored local files that a new worktree would not have.
    writeFileSync(join(repo, ".env"), "SECRET=1\n");
    writeFileSync(join(repo, ".env.local"), "LOCAL=1\n");
    writeFileSync(join(repo, "apps/web/.env.local"), "WEB=1\n");
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  it("copies ignored files into a new worktree and runs the custom setup command there", async () => {
    const worktree = addWorktree();
    const updates = [];
    const runner = createWarmupRunner((record) => updates.push(record));
    const settings = {
      ...defaultSettings(),
      copyPatterns: [".env", ".env.*", "apps/web/.env.local"],
      setupCommandMode: "custom",
      customSetupCommand: "pwd > setup-ran.txt && echo installed",
    };
    const result = await runner.start({
      worktreePath: worktree,
      sourceCheckout: repo,
      branch: "feat/1",
      trigger: "hook",
      copy: true,
      setup: "settings",
      waitForSetup: true,
      settings,
    });
    assert.equal(result.started, true);
    const record = result.record;
    assert.equal(record.status, "ready", JSON.stringify(record, null, 2));
    assert.deepEqual(record.copied.map((file) => file.path).sort(), [".env", ".env.local", "apps/web/.env.local"]);
    // Tracked in git, so it already exists in the worktree; excluded by default anyway.
    assert.equal(record.skipped.find((entry) => entry.path === ".env.example")?.reason, "Excluded by pattern");
    assert.equal(readFileSync(join(worktree, ".env"), "utf8"), "SECRET=1\n");
    assert.equal(readFileSync(join(worktree, "apps/web/.env.local"), "utf8"), "WEB=1\n");
    assert.equal(record.setup.status, "passed");
    assert.match(record.setup.outputTail, /installed/);
    assert.equal(realpathSync(readFileSync(join(worktree, "setup-ran.txt"), "utf8").trim()), worktree);
    assert.equal(updates.at(-1).status, "ready");
    await runner.dispose();
  });

  it("resolves the source of a pre-existing worktree for a manual run", async () => {
    const worktree = addWorktree();
    const location = await locateWorktree(worktree);
    assert.equal(realpathSync(location.sourceCheckout), repo);
    const files = await inspectRoot(worktree);
    assert.equal(files.has("package-lock.json"), true);

    const runner = createWarmupRunner(() => {});
    const result = await runner.start({
      worktreePath: location.worktreePath,
      sourceCheckout: location.sourceCheckout,
      branch: location.branch,
      workspaceId: "ws-manual",
      trigger: "manual",
      copy: true,
      setup: "skip",
      waitForSetup: false,
      settings: defaultSettings(),
    });
    assert.equal(result.record.status, "ready");
    assert.ok(existsSync(join(worktree, ".env")));
    assert.equal(runner.summaries()["ws-manual"].copiedCount, 2);
    await runner.dispose();
  });

  it("cancelling a detached setup command kills its process group", async () => {
    const worktree = addWorktree();
    const runner = createWarmupRunner(() => {});
    const marker = join(worktree, "late.txt");
    const result = await runner.start({
      worktreePath: worktree,
      sourceCheckout: repo,
      branch: null,
      trigger: "manual",
      copy: false,
      setup: "settings",
      waitForSetup: false,
      settings: { ...defaultSettings(), setupCommandMode: "custom", customSetupCommand: `sleep 2 && touch "${marker}"` },
    });
    assert.equal(result.record.setup.status, "running");
    assert.equal(await runner.cancel({ path: worktree }), true);
    await result.done;
    const record = await runner.record({ path: worktree });
    assert.equal(record.setup.status, "cancelled");
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(existsSync(marker), false);
    await runner.dispose();
  });

  it("times out a slow setup command", async () => {
    const worktree = addWorktree();
    const runner = createWarmupRunner(() => {});
    const result = await runner.start({
      worktreePath: worktree,
      sourceCheckout: repo,
      branch: null,
      trigger: "manual",
      copy: true,
      setup: "settings",
      waitForSetup: true,
      settings: { ...defaultSettings(), setupCommandMode: "custom", customSetupCommand: "sleep 30", timeoutSeconds: 5 },
    });
    assert.equal(result.record.setup.status, "timed_out");
    assert.equal(result.record.status, "partial");
    await runner.dispose();
  });
});

import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import "./ts-resolve.mjs";

const { copyLocalFiles, SKIP_REASONS } = await import("../server/copy-files.ts");
const { defaultStrategy, MISSING_PARENT_MESSAGE } = await import("../server/contained-fs.ts");

const posix = process.platform !== "win32";
const base = realpathSync(mkdtempSync(join(tmpdir(), "worktree-warmup-copy-")));
after(() => rmSync(base, { recursive: true, force: true }));

let counter = 0;
let source;
let worktree;
let outside;

function write(root, relative, content = "x", mode) {
  const path = join(root, relative);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
  if (mode !== undefined) chmodSync(path, mode);
  return path;
}

const run = (overrides = {}) =>
  copyLocalFiles({
    sourceCheckout: source,
    worktreePath: worktree,
    patterns: [".env"],
    excludePatterns: [],
    overwriteExisting: false,
    maxFileBytes: 1024 * 1024,
    ...overrides,
  });

const reasonFor = (result, path) => result.skipped.find((entry) => entry.path === path)?.reason;

beforeEach(() => {
  counter += 1;
  source = join(base, `src-${counter}`);
  worktree = join(base, `wt-${counter}`);
  outside = join(base, `outside-${counter}`);
  mkdirSync(source);
  mkdirSync(worktree);
  mkdirSync(outside);
});

describe("copyLocalFiles", () => {
  it("copies exact paths into existing directories and reports bytes", async () => {
    write(source, ".env", "A=1\n");
    write(source, "apps/web/.env.local", "B=2\n");
    // Tracked directories exist in a fresh worktree.
    mkdirSync(join(worktree, "apps/web"), { recursive: true });
    const result = await run({ patterns: [".env", "apps/web/.env.local", ".npmrc"] });
    assert.deepEqual(result.copied, [
      { path: ".env", bytes: 4 },
      { path: "apps/web/.env.local", bytes: 4 },
    ]);
    // Missing optional files are not reported.
    assert.deepEqual(result.skipped, []);
    assert.deepEqual(result.errors, []);
    assert.equal(readFileSync(join(worktree, "apps/web/.env.local"), "utf8"), "B=2\n");
  });

  it("creates a missing top-level parent directory on every platform strategy", async () => {
    write(source, "config/.env", "C=1");
    const result = await run({ patterns: ["config/.env"] });
    assert.deepEqual(result.copied, [{ path: "config/.env", bytes: 3 }]);
    assert.equal(lstatSync(join(worktree, "config")).isDirectory(), true);
  });

  it("creates deeper missing parents only where the platform can anchor them", async () => {
    write(source, "apps/web/.env.local", "B=2");
    const result = await run({ patterns: ["apps/web/.env.local"] });
    if (defaultStrategy() === "proc-fd") {
      assert.deepEqual(result.copied, [{ path: "apps/web/.env.local", bytes: 3 }]);
    } else {
      assert.equal(reasonFor(result, "apps/web/.env.local"), MISSING_PARENT_MESSAGE);
      assert.equal(existsSync(join(worktree, "apps")), false);
    }
  });

  it("preserves the file mode", { skip: !posix }, async () => {
    write(source, ".envrc", "use nix\n", 0o750);
    write(source, ".env", "S=1\n", 0o600);
    await run({ patterns: [".envrc", ".env"] });
    assert.equal(statSync(join(worktree, ".envrc")).mode & 0o777, 0o750);
    assert.equal(statSync(join(worktree, ".env")).mode & 0o777, 0o600);
  });

  it("expands single-directory globs without walking subdirectories", async () => {
    write(source, ".env.local", "1");
    write(source, ".env.test", "2");
    write(source, ".env.example", "3");
    write(source, "nested/.env.deep", "4");
    mkdirSync(join(source, ".env.dir"));
    write(source, "config/db.local.json", "{}");
    write(source, "config/db.json", "{}");
    const result = await run({ patterns: [".env.*", "config/*.local.json"], excludePatterns: [".env.example"] });
    assert.deepEqual(
      result.copied.map((file) => file.path),
      [".env.local", ".env.test", "config/db.local.json"],
    );
    assert.equal(reasonFor(result, ".env.example"), SKIP_REASONS.excluded);
    assert.equal(existsSync(join(worktree, "nested")), false);
    assert.equal(existsSync(join(worktree, ".env.dir")), false);
  });

  it("never copies .git, even through a * glob", async () => {
    write(source, ".git/config", "[core]");
    write(source, "a.txt", "a");
    const result = await run({ patterns: ["*"] });
    assert.deepEqual(result.copied.map((file) => file.path), ["a.txt"]);
    assert.equal(existsSync(join(worktree, ".git")), false);
  });

  it("rejects invalid and traversal patterns as errors without touching anything", async () => {
    write(outside, ".env", "SECRET");
    const result = await run({ patterns: ["../outside-x/.env", "/etc/hosts", ".git/config", "a\\b"] });
    assert.equal(result.copied.length, 0);
    assert.equal(result.errors.length, 4);
    for (const error of result.errors) assert.match(error.message, /^Invalid pattern/);
  });

  it("keeps existing files unless overwrite is on", async () => {
    write(source, ".env", "NEW");
    write(worktree, ".env", "OLD");
    const kept = await run();
    assert.equal(reasonFor(kept, ".env"), SKIP_REASONS.exists);
    assert.equal(readFileSync(join(worktree, ".env"), "utf8"), "OLD");

    const replaced = await run({ overwriteExisting: true });
    assert.deepEqual(replaced.copied, [{ path: ".env", bytes: 3 }]);
    assert.equal(readFileSync(join(worktree, ".env"), "utf8"), "NEW");
  });

  it("skips files over the size limit", async () => {
    write(source, ".env", "x".repeat(2048));
    write(source, ".envrc", "small");
    const result = await run({ patterns: [".env", ".envrc"], maxFileBytes: 1024 });
    assert.match(reasonFor(result, ".env"), /Larger than the 1 KB limit/);
    assert.deepEqual(result.copied.map((file) => file.path), [".envrc"]);
    assert.equal(existsSync(join(worktree, ".env")), false);
  });

  it("stops at the file limit", async () => {
    for (let index = 0; index < 55; index++) write(source, `f${String(index).padStart(2, "0")}.local`, "x");
    const result = await run({ patterns: ["*.local"] });
    assert.equal(result.copied.length, 50);
    const limited = result.skipped.filter((entry) => entry.reason.startsWith(SKIP_REASONS.limit));
    assert.equal(limited.length, 5);
  });

  it("honors a smaller maxFiles", async () => {
    write(source, "a.local", "x");
    write(source, "b.local", "x");
    const result = await run({ patterns: ["*.local"], maxFiles: 1 });
    assert.equal(result.copied.length, 1);
  });

  it("skips symlinked source files, including ones pointing outside", { skip: !posix }, async () => {
    write(outside, "secret", "TOP SECRET");
    symlinkSync(join(outside, "secret"), join(source, ".env"));
    const result = await run();
    assert.equal(reasonFor(result, ".env"), SKIP_REASONS.symlink);
    assert.equal(existsSync(join(worktree, ".env")), false);
  });

  it("refuses source paths through a symlinked parent directory", { skip: !posix }, async () => {
    write(outside, ".env.local", "TOP SECRET");
    symlinkSync(outside, join(source, "apps"));
    const exact = await run({ patterns: ["apps/.env.local"] });
    assert.equal(reasonFor(exact, "apps/.env.local"), SKIP_REASONS.symlink);
    const glob = await run({ patterns: ["apps/*.local"] });
    assert.equal(glob.copied.length, 0);
    assert.equal(reasonFor(glob, "apps/*.local"), SKIP_REASONS.symlink);
    assert.equal(existsSync(join(worktree, "apps")), false);
  });

  it("refuses to write through a symlinked destination directory", { skip: !posix }, async () => {
    write(source, "apps/web/.env", "A=1");
    symlinkSync(outside, join(worktree, "apps"));
    const result = await run({ patterns: ["apps/web/.env"] });
    assert.equal(reasonFor(result, "apps/web/.env"), SKIP_REASONS.destinationSymlink);
    assert.equal(existsSync(join(outside, "web")), false);
  });

  it("refuses to write through a destination file symlink, even with overwrite", { skip: !posix }, async () => {
    write(source, ".env", "A=1");
    const target = write(outside, "target", "ORIGINAL");
    symlinkSync(target, join(worktree, ".env"));
    for (const overwriteExisting of [false, true]) {
      const result = await run({ overwriteExisting });
      assert.equal(reasonFor(result, ".env"), SKIP_REASONS.destinationSymlink);
    }
    assert.equal(readFileSync(target, "utf8"), "ORIGINAL");
    assert.equal(lstatSync(join(worktree, ".env")).isSymbolicLink(), true);
  });

  it("skips non-regular files and destinations that are directories", async () => {
    mkdirSync(join(source, ".env"));
    write(source, ".envrc", "x");
    mkdirSync(join(worktree, ".envrc"));
    const result = await run({ patterns: [".env", ".envrc"] });
    assert.equal(reasonFor(result, ".env"), SKIP_REASONS.notFile);
    assert.equal(reasonFor(result, ".envrc"), SKIP_REASONS.destinationNotFile);
  });

  it("refuses when the source and worktree are the same directory", async () => {
    write(source, ".env", "x");
    const result = await copyLocalFiles({ sourceCheckout: source, worktreePath: source + "/", patterns: [".env"], maxFileBytes: 1024 });
    assert.equal(result.copied.length, 0);
    assert.match(result.errors[0].message, /same directory/);
  });

  it("reports unreadable roots as errors", async () => {
    const result = await run({ sourceCheckout: join(base, "missing") });
    assert.match(result.errors[0].message, /Source checkout is not readable/);
  });

  it("stops when the signal aborts", async () => {
    write(source, ".env", "x");
    const controller = new AbortController();
    controller.abort();
    const result = await run({ signal: controller.signal });
    assert.equal(result.cancelled, true);
    assert.equal(result.copied.length, 0);
  });

  it("deduplicates files named by several patterns", async () => {
    write(source, ".env.local", "x");
    const result = await run({ patterns: [".env.local", ".env.*", "./.env.local"] });
    assert.deepEqual(result.copied.map((file) => file.path), [".env.local"]);
  });
});

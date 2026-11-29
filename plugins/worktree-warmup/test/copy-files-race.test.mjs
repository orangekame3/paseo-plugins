// Regression tests for parent-directory swaps between the copier's checks and its open() calls.
// fs.promises.open is wrapped so a test can swap a directory for a symlink right before the open.
import assert from "node:assert/strict";
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import "./ts-resolve.mjs";

const originalOpen = fsPromises.open;
const originalMkdir = fsPromises.mkdir;
let swap = null;
let mkdirSwap = null;
const mkdirCalls = [];
fsPromises.mkdir = async (...args) => {
  const path = String(args[0]);
  mkdirCalls.push(path);
  if (mkdirSwap && mkdirSwap.match(path)) {
    const action = mkdirSwap;
    mkdirSwap = null;
    action.run();
  }
  return originalMkdir(...args);
};
fsPromises.open = async (...args) => {
  const path = String(args[0]);
  if (swap && swap.match(path)) {
    const action = swap;
    swap = null;
    action.run();
  }
  return originalOpen(...args);
};
syncBuiltinESMExports();
after(() => {
  fsPromises.open = originalOpen;
  fsPromises.mkdir = originalMkdir;
  syncBuiltinESMExports();
});

const { copyLocalFiles, SKIP_REASONS } = await import("../server/copy-files.ts");
const { defaultStrategy, MISSING_PARENT_MESSAGE, NESTED_WRITE_MESSAGE } = await import("../server/contained-fs.ts");

const posix = process.platform !== "win32";
const strategy = defaultStrategy();
const base = realpathSync(mkdtempSync(join(tmpdir(), "worktree-warmup-race-")));
after(() => rmSync(base, { recursive: true, force: true }));

/**
 * The path an open or mkdir actually targets. Linux (proc-fd) reaches files through
 * `/proc/self/fd/<fd>/<name>`; resolve the directory fd so matchers see the real path on every
 * strategy and can tell source opens from destination opens.
 */
function logicalPath(path) {
  const anchored = /^\/proc\/self\/fd\/(\d+)\/(.+)$/.exec(path);
  if (!anchored) return path;
  try {
    return join(readlinkSync(`/proc/self/fd/${anchored[1]}`), anchored[2]);
  } catch {
    return path;
  }
}

let counter = 0;
function fixture() {
  const root = join(base, `case-${++counter}`);
  const dirs = { src: join(root, "src"), dst: join(root, "dst"), outside: join(root, "outside") };
  for (const dir of [join(dirs.src, "config"), join(dirs.dst, "config"), dirs.outside]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dirs.src, "config/.env"), "INSIDE");
  return dirs;
}

/** Runs `action` right before the first open whose real target is `expected`. */
function beforeOpenOf(expected, action) {
  swap = { match: (path) => logicalPath(path) === expected, run: action };
}

/** Swaps `directory` for a symlink to `target` right before the first open of `expected`. */
function swapDirectoryBeforeOpen(expected, directory, target) {
  beforeOpenOf(expected, () => {
    renameSync(directory, `${directory}-old`);
    symlinkSync(target, directory);
  });
}

const copy = (dirs, overrides = {}) =>
  copyLocalFiles({
    sourceCheckout: dirs.src,
    worktreePath: dirs.dst,
    patterns: ["config/.env"],
    maxFileBytes: 1024,
    ...overrides,
  });

// Expected outcomes per strategy when a directory is swapped right before the final open:
// - nofollow-any (macOS): the open sees the symlink in the path and is refused.
// - proc-fd (Linux): the directory was already opened as an fd before the swap, so the open stays
//   in the original directory (now renamed `*-old`) and succeeds there.
// - verify (fallback): a nested read is detected after the open; a nested write is refused before it.
// On every strategy nothing is read from or written to `outside/`.
describe("copy containment under directory swaps", { skip: !posix && "symlink swaps need POSIX" }, () => {
  it("never reads through a source parent swapped for a symlink", async () => {
    const dirs = fixture();
    writeFileSync(join(dirs.outside, ".env"), "OUTSIDE_SECRET");
    swapDirectoryBeforeOpen(join(dirs.src, "config/.env"), join(dirs.src, "config"), dirs.outside);
    const result = await copy(dirs);
    assert.equal(swap, null, "the swap ran");
    const copiedText = existsSync(join(dirs.dst, "config/.env")) ? readFileSync(join(dirs.dst, "config/.env"), "utf8") : null;
    assert.notEqual(copiedText, "OUTSIDE_SECRET");
    if (strategy === "proc-fd") {
      assert.deepEqual(result.copied, [{ path: "config/.env", bytes: 6 }]);
      assert.equal(copiedText, "INSIDE");
    } else {
      assert.equal(result.copied.length, 0);
      assert.equal(result.skipped[0].reason, strategy === "nofollow-any" ? SKIP_REASONS.symlink : SKIP_REASONS.sourceEscape);
      assert.equal(copiedText, null);
    }
  });

  it("never creates a file through a destination parent swapped for a symlink", { skip: strategy === "verify" && "needs a native strategy" }, async () => {
    const dirs = fixture();
    swapDirectoryBeforeOpen(join(dirs.dst, "config/.env"), join(dirs.dst, "config"), dirs.outside);
    const result = await copy(dirs);
    assert.equal(swap, null, "the swap ran");
    assert.deepEqual(readdirSync(dirs.outside), []);
    if (strategy === "proc-fd") {
      assert.deepEqual(result.copied, [{ path: "config/.env", bytes: 6 }]);
      assert.equal(readFileSync(join(dirs.dst, "config-old/.env"), "utf8"), "INSIDE");
    } else {
      assert.equal(result.copied.length, 0);
      assert.equal(result.skipped[0].reason, SKIP_REASONS.destinationSymlink);
    }
  });

  it("never overwrites through a destination parent swapped for a symlink", { skip: strategy === "verify" && "needs a native strategy" }, async () => {
    const dirs = fixture();
    writeFileSync(join(dirs.dst, "config/.env"), "OLD");
    writeFileSync(join(dirs.outside, ".env"), "ORIGINAL");
    swapDirectoryBeforeOpen(join(dirs.dst, "config/.env"), join(dirs.dst, "config"), dirs.outside);
    const result = await copy(dirs, { overwriteExisting: true });
    assert.equal(swap, null, "the swap ran");
    assert.equal(readFileSync(join(dirs.outside, ".env"), "utf8"), "ORIGINAL");
    assert.deepEqual(readdirSync(dirs.outside), [".env"]);
    if (strategy === "proc-fd") {
      assert.deepEqual(result.copied, [{ path: "config/.env", bytes: 6 }]);
      assert.equal(readFileSync(join(dirs.dst, "config-old/.env"), "utf8"), "INSIDE");
    } else {
      assert.equal(result.copied.length, 0);
      assert.equal(result.skipped[0].reason, SKIP_REASONS.destinationSymlink);
      assert.equal(readFileSync(join(dirs.dst, "config-old/.env"), "utf8"), "OLD");
    }
  });

  it("does not follow a destination file swapped for a symlink in overwrite mode", { skip: strategy === "verify" && "needs a native strategy" }, async () => {
    const dirs = fixture();
    const destination = join(dirs.dst, "config/.env");
    writeFileSync(destination, "OLD");
    const target = join(dirs.outside, "target");
    writeFileSync(target, "ORIGINAL");
    beforeOpenOf(destination, () => {
      rmSync(destination);
      symlinkSync(target, destination);
    });
    const result = await copy(dirs, { overwriteExisting: true });
    // The final component is never followed on either native strategy.
    assert.equal(swap, null, "the swap ran");
    assert.equal(result.copied.length, 0);
    assert.equal(result.skipped[0].reason, SKIP_REASONS.destinationSymlink);
    assert.equal(readFileSync(target, "utf8"), "ORIGINAL");
    assert.equal(lstatSync(destination).isSymbolicLink(), true);
  });

  it("refuses to truncate a destination with other hard links", async () => {
    // Root-level so the refusal is exercised on every strategy, including the fallback.
    const dirs = fixture();
    writeFileSync(join(dirs.src, ".env"), "NEW");
    const outsideFile = join(dirs.outside, "linked");
    writeFileSync(outsideFile, "ORIGINAL");
    linkSync(outsideFile, join(dirs.dst, ".env"));
    const result = await copy(dirs, { overwriteExisting: true, patterns: [".env"] });
    assert.equal(result.skipped[0].reason, SKIP_REASONS.destinationHardLink);
    assert.equal(readFileSync(outsideFile, "utf8"), "ORIGINAL");
  });

  it("the verify fallback detects a swapped source parent", async () => {
    const dirs = fixture();
    writeFileSync(join(dirs.outside, ".env"), "OUTSIDE_SECRET");
    swapDirectoryBeforeOpen(join(dirs.src, "config/.env"), join(dirs.src, "config"), dirs.outside);
    const result = await copy(dirs, { strategy: "verify" });
    assert.equal(swap, null, "the swap ran");
    assert.equal(result.copied.length, 0);
    assert.equal(result.skipped[0].reason, SKIP_REASONS.sourceEscape);
    assert.equal(existsSync(join(dirs.dst, "config/.env")), false);
  });

  it("copies normally when nothing is swapped", async () => {
    // The fallback copies root-level files only; native strategies also copy nested ones.
    const dirs = fixture();
    writeFileSync(join(dirs.src, ".env"), "ROOT");
    const relative = strategy === "verify" ? ".env" : "config/.env";
    const result = await copy(dirs, { patterns: [relative] });
    const expected = strategy === "verify" ? "ROOT" : "INSIDE";
    assert.deepEqual(result.copied, [{ path: relative, bytes: expected.length }]);
    assert.equal(readFileSync(join(dirs.dst, relative), "utf8"), expected);
  });

  it("the verify fallback copies root-level files", async () => {
    const dirs = fixture();
    writeFileSync(join(dirs.src, ".env"), "ROOT");
    const result = await copy(dirs, { strategy: "verify", patterns: [".env"] });
    assert.deepEqual(result.copied, [{ path: ".env", bytes: 4 }]);
    assert.equal(readFileSync(join(dirs.dst, ".env"), "utf8"), "ROOT");
  });

  it("the verify fallback refuses nested writes before any open or mkdir", async () => {
    const dirs = fixture();
    swapDirectoryBeforeOpen(join(dirs.dst, "config/.env"), join(dirs.dst, "config"), dirs.outside);
    mkdirCalls.length = 0;
    const result = await copy(dirs, { strategy: "verify" });
    assert.notEqual(swap, null, "no destination open happened");
    swap = null;
    assert.equal(result.copied.length, 0);
    assert.equal(result.skipped[0].reason, NESTED_WRITE_MESSAGE);
    assert.deepEqual(mkdirCalls, []);
    assert.deepEqual(readdirSync(dirs.outside), []);
  });

  it("never creates a deeper parent through a swapped directory (config/nested/.env)", async () => {
    const dirs = fixture();
    mkdirSync(join(dirs.src, "config/nested"));
    writeFileSync(join(dirs.src, "config/nested/.env"), "SECRET");
    const parent = join(dirs.dst, "config");
    // Swap right before any attempt to create config/nested, by path or through an anchored fd.
    mkdirSwap = {
      match: (path) => logicalPath(path) === join(parent, "nested"),
      run: () => {
        renameSync(parent, `${parent}-old`);
        symlinkSync(dirs.outside, parent);
      },
    };
    const result = await copy(dirs, { patterns: ["config/nested/.env"] });
    const swapped = mkdirSwap === null;
    mkdirSwap = null;
    assert.deepEqual(readdirSync(dirs.outside), []);
    if (strategy === "proc-fd") {
      // The anchored mkdir and open stay in the original directory, now renamed to config-old.
      assert.equal(swapped, true);
      assert.deepEqual(result.copied, [{ path: "config/nested/.env", bytes: 6 }]);
      assert.equal(readFileSync(join(dirs.dst, "config-old/nested/.env"), "utf8"), "SECRET");
    } else {
      // macOS refuses deeper missing parents and the fallback refuses nested writes, without mkdir.
      assert.equal(swapped, false);
      assert.equal(result.copied.length, 0);
      assert.equal(result.skipped[0].reason, strategy === "nofollow-any" ? MISSING_PARENT_MESSAGE : NESTED_WRITE_MESSAGE);
    }
  });

  it("copies into an existing two-level directory", { skip: strategy === "verify" && "the fallback copies root-level files only" }, async () => {
    const dirs = fixture();
    mkdirSync(join(dirs.src, "apps/web"), { recursive: true });
    mkdirSync(join(dirs.dst, "apps/web"), { recursive: true });
    writeFileSync(join(dirs.src, "apps/web/.env.local"), "WEB");
    mkdirCalls.length = 0;
    const result = await copy(dirs, { patterns: ["apps/web/.env.local"] });
    assert.deepEqual(result.copied, [{ path: "apps/web/.env.local", bytes: 3 }]);
    assert.equal(readFileSync(join(dirs.dst, "apps/web/.env.local"), "utf8"), "WEB");
    // macOS opens existing directories directly; Linux mkdirs through fds and tolerates EEXIST.
    if (strategy === "nofollow-any") assert.deepEqual(mkdirCalls, []);
  });
});

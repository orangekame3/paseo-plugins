import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  countUntracked,
  makefileHasTest,
  parseGitShortStat,
  parseShortStatCounts,
  porcelainHasChanges,
  resolveVerificationCommand,
  stripAnsi,
  taskfileHasCheck,
  truncateOutputTail,
} from "../shared/detection.ts";

const files = (...names) => new Set(names);
const resolve = (input) => resolveVerificationCommand({ filesPresent: files(), ...input });

describe("resolveVerificationCommand precedence", () => {
  const repo = { filesPresent: files("package.json"), packageJsonScripts: { test: "vitest run" } };

  it("prefers an explicit command over everything", () => {
    assert.deepEqual(resolve({ ...repo, explicitCommand: "  make lint ", configuredCommand: "npm test" }), {
      command: "make lint",
      source: "explicit",
      reason: "Command given to /verify",
    });
  });

  it("uses the configured command when no explicit command is given", () => {
    const result = resolve({ ...repo, explicitCommand: "   ", configuredCommand: " just check " });
    assert.equal(result.command, "just check");
    assert.equal(result.source, "configured");
  });

  it("falls back to detection when explicit and configured are empty", () => {
    const result = resolve({ ...repo, explicitCommand: "", configuredCommand: "" });
    assert.equal(result.command, "npm run test");
    assert.equal(result.source, "detected");
  });

  it("returns null when nothing is known", () => {
    assert.equal(resolve({}), null);
    assert.equal(resolve({ filesPresent: files("README.md", "LICENSE") }), null);
  });
});

describe("package.json detection", () => {
  const pkg = (scripts, ...extra) => resolve({ filesPresent: files("package.json", ...extra), packageJsonScripts: scripts });

  it("chains typecheck and test when both exist", () => {
    assert.equal(pkg({ typecheck: "tsc", test: "vitest run", check: "x" }).command, "npm run typecheck && npm run test");
  });

  it("prefers check, then test, then typecheck", () => {
    assert.equal(pkg({ check: "biome check", test: "jest" }).command, "npm run check");
    assert.equal(pkg({ test: "jest", lint: "eslint" }).command, "npm run test");
    assert.equal(pkg({ typecheck: "tsc" }).command, "npm run typecheck");
  });

  it("picks the runner from the lockfile", () => {
    assert.equal(pkg({ test: "x" }, "bun.lock").command, "bun run test");
    assert.equal(pkg({ test: "x" }, "bun.lockb").command, "bun run test");
    assert.equal(pkg({ test: "x" }, "pnpm-lock.yaml").command, "pnpm run test");
    assert.equal(pkg({ test: "x" }, "bun.lock", "pnpm-lock.yaml").command, "bun run test");
  });

  it("ignores the npm init placeholder, empty, and non-string scripts", () => {
    assert.equal(pkg({ test: 'echo "Error: no test specified" && exit 1' }), null);
    assert.equal(pkg({ test: "  ", typecheck: 42 }), null);
    assert.equal(pkg(null), null);
  });

  it("continues to other ecosystems when package.json has no usable script", () => {
    assert.equal(pkg({ build: "tsc" }, "go.mod").command, "go test ./...");
  });
});

describe("other ecosystems", () => {
  it("detects pytest with and without uv", () => {
    assert.equal(resolve({ filesPresent: files("pyproject.toml") }).command, "pytest");
    assert.equal(resolve({ filesPresent: files("pyproject.toml", "uv.lock") }).command, "uv run pytest");
  });

  it("detects cargo and go", () => {
    assert.equal(resolve({ filesPresent: files("Cargo.toml") }).command, "cargo test");
    assert.equal(resolve({ filesPresent: files("go.mod") }).command, "go test ./...");
  });

  it("orders ecosystems deterministically", () => {
    assert.equal(resolve({ filesPresent: files("go.mod", "Cargo.toml", "pyproject.toml") }).command, "pytest");
    assert.equal(resolve({ filesPresent: files("go.mod", "Cargo.toml") }).command, "cargo test");
  });

  it("uses task check only when the Taskfile declares it", () => {
    const taskfile = 'version: "3"\ntasks:\n  build:\n    cmds: [go build]\n  check:\n    cmds: [go vet]\n';
    assert.equal(resolve({ filesPresent: files("Taskfile.yml"), taskfileText: taskfile }).command, "task check");
    assert.equal(resolve({ filesPresent: files("Taskfile.yaml"), taskfileText: taskfile }).command, "task check");
    assert.equal(resolve({ filesPresent: files("Taskfile.yml"), taskfileText: "tasks:\n  build: {}\n" }), null);
    assert.equal(resolve({ filesPresent: files("Taskfile.yml"), taskfileText: null }), null);
  });

  it("uses make test only when the Makefile has a test rule", () => {
    assert.equal(resolve({ filesPresent: files("Makefile"), makefileText: "test:\n\tgo test\n" }).command, "make test");
    assert.equal(resolve({ filesPresent: files("Makefile"), makefileText: "build:\n\tcc\n" }), null);
  });
});

describe("taskfileHasCheck and makefileHasTest", () => {
  it("ignores nested or unrelated check keys", () => {
    assert.equal(taskfileHasCheck("tasks:\n  lint:\n    deps:\n      check: true\n"), false);
    assert.equal(taskfileHasCheck("check:\n  cmds: []\n"), false);
    assert.equal(taskfileHasCheck("tasks:\n\tcheck:\n"), true);
  });

  it("ignores variable assignments and double-colon rules named test", () => {
    assert.equal(makefileHasTest("test := 1\n"), false);
    assert.equal(makefileHasTest("test ::= 1\n"), false);
    assert.equal(makefileHasTest("testing:\n\techo\n"), false);
    assert.equal(makefileHasTest(".PHONY: test\nall test: build\n"), true);
    assert.equal(makefileHasTest("test: build\n"), true);
  });
});

describe("stripAnsi", () => {
  it("removes color, cursor, and OSC sequences", () => {
    assert.equal(stripAnsi("\u001b[31mFAIL\u001b[0m \u001b[1;32mok\u001b[m"), "FAIL ok");
    assert.equal(stripAnsi("\u001b]8;;https://x\u0007link\u001b]8;;\u0007"), "link");
    assert.equal(stripAnsi("a\u001b[2Kb\u001b[1A"), "ab");
  });

  it("keeps the last redraw of carriage-return progress lines", () => {
    assert.equal(stripAnsi("10%\r50%\r100%\ndone"), "100%\ndone");
    assert.equal(stripAnsi("line\r\nnext"), "line\nnext");
  });

  it("drops other control characters but keeps tabs", () => {
    assert.equal(stripAnsi("a\u0007b\u0000c\td"), "abc\td");
  });
});

describe("truncateOutputTail", () => {
  it("returns short output unchanged apart from trailing whitespace", () => {
    assert.deepEqual(truncateOutputTail("all good\n\n", 4000), { text: "all good", truncated: false });
  });

  it("keeps the end of long output within the limit", () => {
    const lines = Array.from({ length: 2000 }, (_, i) => `line ${i}`);
    lines.push("FAILED: expected 1 to equal 2");
    const { text, truncated } = truncateOutputTail(lines.join("\n"), 4000);
    assert.equal(truncated, true);
    assert.ok(text.length <= 4000, `length ${text.length}`);
    assert.ok(text.endsWith("FAILED: expected 1 to equal 2"));
    assert.match(text, /^\[\d+ earlier characters omitted\]\n/);
    // Starts on a full line after the marker.
    assert.match(text.split("\n")[1], /^line \d+$/);
  });

  it("respects tiny limits", () => {
    const { text, truncated } = truncateOutputTail("x".repeat(100), 10);
    assert.equal(truncated, true);
    assert.equal(text.length, 10);
  });

  it("strips ANSI before measuring", () => {
    const colored = `\u001b[31m${"e".repeat(50)}\u001b[0m`;
    assert.deepEqual(truncateOutputTail(colored, 50), { text: "e".repeat(50), truncated: false });
  });

  it("marks output the buffer already cut as truncated", () => {
    const result = truncateOutputTail("tail of output", 4000, true);
    assert.equal(result.truncated, true);
    assert.ok(result.text.endsWith("tail of output"));
    assert.ok(result.text.length <= 4000);
  });

  it("never exceeds the limit for any length", () => {
    for (const length of [0, 1, 3999, 4000, 4001, 10000, 200000]) {
      const { text } = truncateOutputTail("ab\n".repeat(Math.ceil(length / 3)).slice(0, length), 4000);
      assert.ok(text.length <= 4000, `${length} -> ${text.length}`);
    }
  });
});

describe("git summaries", () => {
  it("normalizes a shortstat line", () => {
    assert.equal(
      parseGitShortStat(" 3 files changed, 42 insertions(+), 7 deletions(-)\n"),
      "3 files changed, 42 insertions(+), 7 deletions(-)",
    );
  });

  it("handles singular forms and missing clauses", () => {
    assert.equal(parseGitShortStat(" 1 file changed, 1 insertion(+)"), "1 file changed, 1 insertion(+)");
    assert.equal(parseGitShortStat(" 1 file changed, 2 deletions(-)"), "1 file changed, 2 deletions(-)");
    assert.deepEqual(parseShortStatCounts(" 1 file changed, 2 deletions(-)"), { files: 1, insertions: 0, deletions: 2 });
  });

  it("sums staged and unstaged lines and appends untracked files", () => {
    const text = " 2 files changed, 10 insertions(+)\n 1 file changed, 1 insertion(+), 4 deletions(-)\n";
    assert.equal(parseGitShortStat(text, 2), "3 files changed, 11 insertions(+), 4 deletions(-), 2 untracked files");
    assert.equal(parseGitShortStat("", 1), "1 untracked file");
  });

  it("returns null for clean or unparseable output", () => {
    assert.equal(parseGitShortStat(""), null);
    assert.equal(parseGitShortStat(null), null);
    assert.equal(parseGitShortStat("fatal: not a git repository"), null);
  });

  it("reads porcelain status", () => {
    const porcelain = " M src/a.ts\n?? new.ts\n?? other/\nA  staged.ts\n";
    assert.equal(countUntracked(porcelain), 2);
    assert.equal(porcelainHasChanges(porcelain), true);
    assert.equal(porcelainHasChanges("\n"), false);
    assert.equal(porcelainHasChanges(""), false);
  });
});

describe("review fix #8: taskfile scope", () => {
  it("ignores check keys under other top-level blocks", () => {
    assert.equal(taskfileHasCheck("vars:\n  check: true\ntasks:\n  build:\n    cmds: [x]\n"), false);
    assert.equal(taskfileHasCheck("tasks:\n  build: {}\nvars:\n  check: true\n"), false);
  });

  it("finds check inside tasks at any consistent indentation", () => {
    assert.equal(taskfileHasCheck("version: '3'\n# comment\ntasks:\n  build: {}\n\n  check:\n    cmds: [x]\n"), true);
    assert.equal(taskfileHasCheck("tasks:\n    check:\n      cmds: []\n"), true);
    assert.equal(taskfileHasCheck("tasks:\n  \"check\":\n    cmds: []\n"), true);
  });
});

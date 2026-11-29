import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./ts-resolve.mjs";

const {
  isExcluded,
  matchPath,
  matchSegment,
  parsePatternList,
  serializePatternList,
  validatePattern,
  validatePatternList,
} = await import("../shared/patterns.ts");

describe("validatePattern", () => {
  it("accepts plain relative paths and last-segment globs", () => {
    assert.deepEqual(validatePattern(".env"), { ok: true, segments: [".env"], hasWildcard: false });
    assert.deepEqual(validatePattern("apps/web/.env.local"), {
      ok: true,
      segments: ["apps", "web", ".env.local"],
      hasWildcard: false,
    });
    assert.deepEqual(validatePattern("config/*.local.json"), {
      ok: true,
      segments: ["config", "*.local.json"],
      hasWildcard: true,
    });
    assert.deepEqual(validatePattern("./.envrc").segments, [".envrc"]);
  });

  const rejected = [
    ["", /empty/],
    [" .env", /spaces/],
    ["/etc/passwd", /Absolute/],
    ["C:\\secrets", /Backslash/],
    ["C:/secrets", /Absolute/],
    ["~/.ssh/id_rsa", /Home/],
    ["../outside/.env", /\.\./],
    ["apps/../../.env", /\.\./],
    [".git", /\.git/],
    [".git/config", /\.git/],
    ["sub/.GIT/hooks/pre-commit", /\.git/],
    [".env\u0000x", /null/],
    ["apps\\.env", /Backslash/],
    ["apps//.env", /empty path segment/],
    ["apps/", /empty path segment/],
    ["**/.env", /Recursive/],
    ["*/.env", /last path segment/],
    [".", /does not name a file/],
    ["x".repeat(201), /longer than/],
  ];
  for (const [pattern, error] of rejected) {
    it(`rejects ${JSON.stringify(pattern.length > 30 ? pattern.slice(0, 30) + "..." : pattern)}`, () => {
      const result = validatePattern(pattern);
      assert.equal(result.ok, false);
      assert.match(result.error, error);
    });
  }
});

describe("glob matching", () => {
  it("matches * within one segment", () => {
    assert.equal(matchSegment(".env.*", ".env.local"), true);
    assert.equal(matchSegment(".env.*", ".env."), true);
    assert.equal(matchSegment(".env.*", ".env"), false);
    assert.equal(matchSegment("*.local.json", "db.local.json"), true);
    assert.equal(matchSegment("*.local.json", "db.json"), false);
    assert.equal(matchSegment("*", "anything"), true);
    assert.equal(matchSegment("a*b*c", "aXXbYYc"), true);
    assert.equal(matchSegment("a*b*c", "aXXbYY"), false);
    assert.equal(matchSegment("exact", "exact"), true);
    assert.equal(matchSegment("exact", "exactly"), false);
    // Regex metacharacters are literal.
    assert.equal(matchSegment("a.b", "aXb"), false);
    assert.equal(matchSegment("(x)+", "(x)+"), true);
  });

  it("is segment aware", () => {
    assert.equal(matchPath(["config", "*.json"], ["config", "a.json"]), true);
    assert.equal(matchPath(["config", "*.json"], ["config", "nested", "a.json"]), false);
    assert.equal(matchPath(["*.json"], ["config", "a.json"]), false);
  });

  it("matches exclude patterns by name at any depth, or by full path when they contain /", () => {
    assert.equal(isExcluded(".env.example", [".env.example"]), true);
    assert.equal(isExcluded("apps/web/.env.example", [".env.example"]), true);
    assert.equal(isExcluded("apps/web/.env.local", [".env.example"]), false);
    assert.equal(isExcluded("apps/web/.env.local", ["apps/*/.env.local"]), false);
    assert.equal(isExcluded("apps/web/.env.local", ["apps/web/*.local"]), true);
    assert.equal(isExcluded("other/web/.env.local", ["apps/web/*.local"]), false);
    assert.equal(isExcluded(".env.sample", [".env.s*"]), true);
    // Invalid exclude patterns are ignored rather than matching everything.
    assert.equal(isExcluded(".env", ["../.env"]), false);
  });
});

describe("pattern lists", () => {
  it("parses newline-separated text", () => {
    assert.deepEqual(parsePatternList("  .env \n\n# comment\r\n.env.local\n.env\n"), [".env", ".env.local"]);
    assert.deepEqual(parsePatternList(""), []);
  });

  it("serializes one per line and round-trips", () => {
    const list = [".env", "apps/web/.env.local", ".env.*"];
    assert.equal(serializePatternList(list), ".env\napps/web/.env.local\n.env.*");
    assert.deepEqual(parsePatternList(serializePatternList(list)), list);
  });

  it("reports every invalid pattern and the list length", () => {
    const problems = validatePatternList([".env", "../x", "/abs"]);
    assert.deepEqual(
      problems.map((problem) => problem.pattern),
      ["../x", "/abs"],
    );
    const tooMany = validatePatternList(Array.from({ length: 51 }, (_, index) => `f${index}`));
    assert.equal(tooMany.length, 1);
    assert.match(tooMany[0].error, /At most 50/);
  });
});

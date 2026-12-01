import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./ts-resolve.mjs";

const { isSafeRefName, matchesBranchPatterns, parseBaseRef, parseBranchPatterns } = await import("../shared/branch-filter.ts");

describe("parseBranchPatterns", () => {
  it("splits on newlines and commas, trims, and drops blanks and duplicates", () => {
    assert.deepEqual(parseBranchPatterns(" develop,main\n\n release/* , main\n"), ["develop", "main", "release/*"]);
    assert.deepEqual(parseBranchPatterns(""), []);
  });
});

describe("matchesBranchPatterns", () => {
  it("matches every branch when there are no patterns", () => {
    assert.equal(matchesBranchPatterns("anything/at/all", []), true);
  });
  it("matches exact names", () => {
    assert.equal(matchesBranchPatterns("develop", ["develop", "main"]), true);
    assert.equal(matchesBranchPatterns("developer", ["develop"]), false);
  });
  it("keeps * within one path part and lets ** cross parts", () => {
    assert.equal(matchesBranchPatterns("release/1.2", ["release/*"]), true);
    assert.equal(matchesBranchPatterns("release/1.2/hotfix", ["release/*"]), false);
    assert.equal(matchesBranchPatterns("release/1.2/hotfix", ["release/**"]), true);
    assert.equal(matchesBranchPatterns("release", ["release/*"]), false);
  });
  it("treats regex characters literally", () => {
    assert.equal(matchesBranchPatterns("v1.0", ["v1.0"]), true);
    assert.equal(matchesBranchPatterns("v1x0", ["v1.0"]), false);
    assert.equal(matchesBranchPatterns("a+b", ["a+b"]), true);
  });
});

describe("parseBaseRef", () => {
  const remotes = ["origin", "upstream", "origin/mirror"];
  it("reads local branches", () => {
    assert.deepEqual(parseBaseRef("develop", remotes), { kind: "local", branch: "develop" });
    assert.deepEqual(parseBaseRef("refs/heads/develop", remotes), { kind: "local", branch: "develop" });
    assert.deepEqual(parseBaseRef("refs/heads/origin/develop", remotes), { kind: "local", branch: "origin/develop" });
  });
  it("reads remote-tracking refs", () => {
    assert.deepEqual(parseBaseRef("origin/develop", remotes), { kind: "remote", remote: "origin", branch: "develop" });
    assert.deepEqual(parseBaseRef("refs/remotes/upstream/feat/x", remotes), {
      kind: "remote",
      remote: "upstream",
      branch: "feat/x",
    });
  });
  it("prefers the longest matching remote name", () => {
    assert.deepEqual(parseBaseRef("origin/mirror/main", remotes), { kind: "remote", remote: "origin/mirror", branch: "main" });
  });
  it("keeps a local branch literally named like a remote ref", () => {
    assert.deepEqual(parseBaseRef("origin/develop", remotes, () => true), { kind: "local", branch: "origin/develop" });
  });
  it("treats unknown prefixes as local", () => {
    assert.deepEqual(parseBaseRef("feature/x", remotes), { kind: "local", branch: "feature/x" });
  });
});

describe("isSafeRefName", () => {
  it("rejects option-like and malformed names", () => {
    assert.equal(isSafeRefName("develop"), true);
    assert.equal(isSafeRefName("release/1.2"), true);
    assert.equal(isSafeRefName("-delete"), false);
    assert.equal(isSafeRefName("a b"), false);
    assert.equal(isSafeRefName("a..b:c"), false);
    assert.equal(isSafeRefName(""), false);
  });
});

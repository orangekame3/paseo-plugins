import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./ts-resolve.mjs";

const { deriveStatus, formatBytes, formatDuration, parseIntegerInput, statusLabel, workspaceBadgeFor } = await import(
  "../shared/presentation.ts"
);

describe("deriveStatus", () => {
  const cases = [
    [{ copiedCount: 0, errorCount: 0, setupStatus: null, copying: true }, "running"],
    [{ copiedCount: 2, errorCount: 0, setupStatus: "running" }, "running"],
    [{ copiedCount: 0, errorCount: 0, setupStatus: null }, "ready"],
    [{ copiedCount: 3, errorCount: 0, setupStatus: "passed" }, "ready"],
    [{ copiedCount: 3, errorCount: 1, setupStatus: null }, "partial"],
    [{ copiedCount: 3, errorCount: 0, setupStatus: "failed" }, "partial"],
    [{ copiedCount: 0, errorCount: 0, setupStatus: "timed_out" }, "failed"],
    [{ copiedCount: 0, errorCount: 2, setupStatus: null }, "failed"],
    [{ copiedCount: 0, errorCount: 1, setupStatus: "passed" }, "partial"],
    [{ copiedCount: 1, errorCount: 0, setupStatus: "cancelled" }, "cancelled"],
    [{ copiedCount: 0, errorCount: 1, setupStatus: "cancelled" }, "failed"],
  ];
  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} is ${expected}`, () => assert.equal(deriveStatus(input), expected));
  }
});

describe("badges and labels", () => {
  it("labels badges", () => {
    assert.equal(workspaceBadgeFor({ status: "running", copiedCount: 0 }).label, "Warming");
    assert.equal(workspaceBadgeFor({ status: "ready", copiedCount: 0 }).label, "Warmed");
    assert.equal(workspaceBadgeFor({ status: "ready", copiedCount: 4 }).label, "Warmed · 4");
    assert.equal(workspaceBadgeFor({ status: "partial", copiedCount: 1 }).tone, "warning");
    assert.equal(workspaceBadgeFor({ status: "failed", copiedCount: 0 }).label, "Warmup failed");
    assert.equal(statusLabel(null), "Not run");
    assert.equal(statusLabel("running"), "Warming up");
  });

  it("formats sizes and durations", () => {
    assert.equal(formatBytes(12), "12 B");
    assert.equal(formatBytes(1536), "1.5 KB");
    assert.equal(formatBytes(5 * 1024 * 1024), "5.0 MB");
    assert.equal(formatDuration(250), "250 ms");
    assert.equal(formatDuration(2500), "2.5 s");
    assert.equal(formatDuration(125_000), "2 min 5 s");
    assert.equal(formatDuration(null), "");
  });

  it("parses integer inputs", () => {
    assert.deepEqual(parseIntegerInput(" 30 ", 5, 1800), { ok: true, value: 30 });
    assert.equal(parseIntegerInput("4", 5, 1800).ok, false);
    assert.equal(parseIntegerInput("1.5", 5, 1800).ok, false);
    assert.equal(parseIntegerInput("abc", 5, 1800).ok, false);
  });
});

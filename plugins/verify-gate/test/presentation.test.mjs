import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cardLabelFor,
  formatDuration,
  outputExpandedByDefault,
  parseTimeoutInput,
  workspaceBadgeFor,
} from "../shared/presentation.ts";

describe("workspaceBadgeFor", () => {
  it("maps statuses to sidebar badges", () => {
    assert.deepEqual(workspaceBadgeFor("passed"), { icon: "CheckCircle2", label: "Verified", tone: "success" });
    assert.deepEqual(workspaceBadgeFor("running"), { icon: "Loader", label: "Verifying", tone: "info" });
    for (const status of ["failed", "timed_out", "error"]) {
      assert.deepEqual(workspaceBadgeFor(status), { icon: "XCircle", label: "Failed", tone: "danger" }, status);
    }
  });
});

describe("card presentation", () => {
  it("labels every status", () => {
    assert.deepEqual(
      ["running", "passed", "failed", "timed_out", "error"].map(cardLabelFor),
      ["Running", "Verified", "Failed", "Timed Out", "Error"],
    );
  });

  it("expands output only when attention is needed", () => {
    assert.equal(outputExpandedByDefault("passed"), false);
    assert.equal(outputExpandedByDefault("running"), false);
    assert.equal(outputExpandedByDefault("failed"), true);
    assert.equal(outputExpandedByDefault("timed_out"), true);
    assert.equal(outputExpandedByDefault("error"), true);
  });

  it("formats durations", () => {
    assert.equal(formatDuration(null), null);
    assert.equal(formatDuration(-1), null);
    assert.equal(formatDuration(850), "850 ms");
    assert.equal(formatDuration(12_340), "12.3 s");
    assert.equal(formatDuration(125_000), "2 m 05 s");
  });
});

describe("parseTimeoutInput", () => {
  it("accepts whole seconds in range", () => {
    assert.deepEqual(parseTimeoutInput(" 120 "), { ok: true, value: 120 });
    assert.deepEqual(parseTimeoutInput("5"), { ok: true, value: 5 });
    assert.deepEqual(parseTimeoutInput("1800"), { ok: true, value: 1800 });
  });

  it("rejects out of range, fractional, and non-numeric input", () => {
    for (const text of ["4", "1801", "12.5", "-10", "", "abc", "1e3"]) {
      assert.equal(parseTimeoutInput(text).ok, false, text);
    }
  });
});

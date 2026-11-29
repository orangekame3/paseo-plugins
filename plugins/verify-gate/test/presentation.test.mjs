import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cardLabelFor,
  followupLabelFor,
  followupToneFor,
  formatDuration,
  outputExpandedByDefault,
  parseRetryLimitInput,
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

describe("parseRetryLimitInput", () => {
  it("accepts whole numbers from 1 to 10", () => {
    assert.deepEqual(parseRetryLimitInput(" 2 "), { ok: true, value: 2 });
    assert.deepEqual(parseRetryLimitInput("1"), { ok: true, value: 1 });
    assert.deepEqual(parseRetryLimitInput("10"), { ok: true, value: 10 });
  });

  it("rejects out of range, fractional, and non-numeric input", () => {
    for (const text of ["0", "11", "1.5", "-1", "", "abc", "1e1"]) {
      const result = parseRetryLimitInput(text);
      assert.equal(result.ok, false, text);
      assert.equal(result.error, "Enter a whole number from 1 to 10.");
    }
  });

  it("honors custom bounds", () => {
    assert.equal(parseRetryLimitInput("3", 1, 2).ok, false);
  });
});

describe("followupLabelFor", () => {
  it("labels each follow-up status", () => {
    assert.equal(followupLabelFor({ status: "sent", attempt: 1, maxAttempts: 2 }), "Auto-followup sent (1/2)");
    assert.equal(followupLabelFor({ status: "limit_reached", attempt: 2, maxAttempts: 2 }), "Auto-followup stopped after 2 attempts");
    assert.equal(followupLabelFor({ status: "limit_reached", attempt: 1, maxAttempts: 1 }), "Auto-followup stopped after 1 attempt");
    assert.equal(
      followupLabelFor({ status: "skipped", attempt: 0, maxAttempts: 2, reason: "Agent is archived." }),
      "Auto-followup skipped: Agent is archived.",
    );
    assert.equal(followupLabelFor({ status: "skipped", attempt: 0, maxAttempts: 2 }), "Auto-followup skipped");
    assert.equal(
      followupLabelFor({ status: "error", attempt: 0, maxAttempts: 2, reason: "agent offline" }),
      "Auto-followup failed: agent offline",
    );
    assert.equal(followupLabelFor({ status: "error", attempt: 0, maxAttempts: 2, reason: "  " }), "Auto-followup failed");
  });

  it("maps statuses to tones", () => {
    assert.deepEqual(
      ["sent", "limit_reached", "skipped", "error"].map(followupToneFor),
      ["info", "warning", "muted", "danger"],
    );
  });
});

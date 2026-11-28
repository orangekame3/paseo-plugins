import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_ROLE_PIPELINE_SETTINGS, rolePipelineSettings } from "../shared/settings.ts";

describe("settings", () => {
  it("has auto-detect roles and safe defaults", () => {
    assert.deepEqual(DEFAULT_ROLE_PIPELINE_SETTINGS, {
      implementerProfileId: null,
      reviewerProfileId: null,
      gitOpsProfileId: null,
      maxFixRounds: 2,
      stageTimeoutMinutes: 15,
      runWorkersInBackground: false,
      showWorkspaceBadges: true,
      showComposerPill: true,
      autoOpenPanel: true,
    });
    assert.equal(rolePipelineSettings.id, "config");
    assert.equal(rolePipelineSettings.scope, "host");
    assert.equal(rolePipelineSettings.version, 1);
  });

  it("validates bounds", () => {
    const parse = (values) => rolePipelineSettings.schema.safeParse(values).success;
    assert.equal(parse({ maxFixRounds: 0 }), true);
    assert.equal(parse({ maxFixRounds: 5 }), true);
    assert.equal(parse({ maxFixRounds: 6 }), false);
    assert.equal(parse({ maxFixRounds: -1 }), false);
    assert.equal(parse({ maxFixRounds: 1.5 }), false);
    assert.equal(parse({ stageTimeoutMinutes: 1 }), true);
    assert.equal(parse({ stageTimeoutMinutes: 60 }), true);
    assert.equal(parse({ stageTimeoutMinutes: 0 }), false);
    assert.equal(parse({ stageTimeoutMinutes: 61 }), false);
    assert.equal(parse({ implementerProfileId: "impl" }), true);
    assert.equal(parse({ implementerProfileId: 3 }), false);
  });
});

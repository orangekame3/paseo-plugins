// Server helpers and settings defaults: session names, metadata opt-out, and prompt text.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./ts-resolve.mjs";

const { buildSessionName, isEnabledForAgent, buildPromptInstructions } = await import("../server/session.ts");
const { AGENT_BROWSER_METADATA_KEY } = await import("../shared/contracts.ts");
const { defaultSettings } = await import("../shared/settings.ts");

describe("buildSessionName", () => {
  it("prefixes the agent id with paseo-", () => {
    assert.equal(buildSessionName("3f2a9c1e-7b4d-4e2a-9f00-123456789abc"), "paseo-3f2a9c1e-7b4d-4e2a-9f00-123456789abc");
  });

  it("replaces characters outside [a-zA-Z0-9_-]", () => {
    assert.equal(buildSessionName("a b/c.d;$(rm)"), "paseo-a-b-c-d---rm-");
    assert.match(buildSessionName("日本語:id"), /^paseo-[a-zA-Z0-9_-]+$/);
  });

  it("is deterministic and never empty", () => {
    assert.equal(buildSessionName("x_1"), buildSessionName("x_1"));
    assert.equal(buildSessionName(""), "paseo-agent");
    assert.equal(buildSessionName("  "), "paseo-agent");
  });
});

describe("isEnabledForAgent", () => {
  it("only an explicit false opts out", () => {
    assert.equal(isEnabledForAgent(undefined), true);
    assert.equal(isEnabledForAgent({}), true);
    assert.equal(isEnabledForAgent({ [AGENT_BROWSER_METADATA_KEY]: null }), true);
    assert.equal(isEnabledForAgent({ [AGENT_BROWSER_METADATA_KEY]: true }), true);
    assert.equal(isEnabledForAgent({ [AGENT_BROWSER_METADATA_KEY]: false }), false);
  });
});

describe("buildPromptInstructions", () => {
  it("names the session and the core workflow", () => {
    const text = buildPromptInstructions("paseo-a1", "/opt/homebrew/bin/agent-browser");
    for (const needle of ["paseo-a1", "AGENT_BROWSER_SESSION", "/opt/homebrew/bin/agent-browser", "agent-browser open", "snapshot -i", "@e", "screenshot", "agent-browser close", "--session"]) {
      assert.ok(text.includes(needle), `missing ${needle}`);
    }
  });

});

describe("defaultSettings", () => {
  it("turns everything on", () => {
    assert.deepEqual(defaultSettings(), { enabled: true, injectPrompt: true, cleanupOnArchive: true });
  });
});

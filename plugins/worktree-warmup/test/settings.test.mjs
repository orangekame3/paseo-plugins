import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./ts-resolve.mjs";

const { defaultSettings, worktreeWarmupSettings, DEFAULT_COPY_PATTERNS } = await import("../shared/settings.ts");
const schema = worktreeWarmupSettings.schema;

describe("settings schema", () => {
  it("has safe defaults", () => {
    assert.deepEqual(defaultSettings(), {
      enabled: true,
      copyFilesEnabled: true,
      copyPatterns: [".env", ".env.local", ".env.development.local", ".envrc", ".npmrc", ".tool-versions", ".mise.toml"],
      excludePatterns: [".env.example", ".env.sample", ".env.template"],
      overwriteExisting: false,
      maxFileSizeKb: 1024,
      setupCommandMode: "off",
      customSetupCommand: "",
      waitForSetupCommand: false,
      timeoutSeconds: 180,
      showWorkspaceBadges: true,
    });
    assert.equal(worktreeWarmupSettings.id, "config");
    assert.equal(worktreeWarmupSettings.scope, "host");
  });

  it("does not share default arrays between parses", () => {
    const a = defaultSettings();
    a.copyPatterns.push("mutated");
    assert.equal(defaultSettings().copyPatterns.includes("mutated"), false);
    assert.equal(DEFAULT_COPY_PATTERNS.includes("mutated"), false);
  });

  const invalid = [
    { timeoutSeconds: 4 },
    { timeoutSeconds: 1801 },
    { timeoutSeconds: 1.5 },
    { maxFileSizeKb: 0 },
    { maxFileSizeKb: 10241 },
    { setupCommandMode: "always" },
    { customSetupCommand: "x".repeat(2001) },
    { copyPatterns: [""] },
    { copyPatterns: ["x".repeat(201)] },
    { copyPatterns: Array.from({ length: 51 }, (_, index) => `f${index}`) },
    { excludePatterns: [""] },
  ];
  for (const patch of invalid) {
    it(`rejects ${JSON.stringify(patch).slice(0, 60)}`, () => {
      assert.equal(schema.safeParse(patch).success, false);
    });
  }

  it("accepts bounds", () => {
    assert.equal(schema.safeParse({ timeoutSeconds: 5, maxFileSizeKb: 10240, setupCommandMode: "custom" }).success, true);
  });
});

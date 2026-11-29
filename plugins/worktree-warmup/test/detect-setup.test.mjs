import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./ts-resolve.mjs";

const { detectSetupCommand, resolveSetupCommand, SETUP_DETECTION_FILES, stripAnsi, truncateOutputTail } = await import(
  "../shared/detect-setup.ts"
);

const files = (...names) => new Set(names);

describe("setup command detection", () => {
  const cases = [
    [["bun.lock"], "bun install --frozen-lockfile"],
    [["bun.lockb"], "bun install --frozen-lockfile"],
    [["pnpm-lock.yaml"], "pnpm install --frozen-lockfile"],
    [["yarn.lock"], "yarn install --frozen-lockfile"],
    [["package-lock.json"], "npm ci"],
    [["uv.lock"], "uv sync --frozen"],
    [["poetry.lock"], "poetry install --no-interaction"],
    [["Cargo.lock"], "cargo fetch"],
    [["go.sum"], "go mod download"],
  ];
  for (const [present, command] of cases) {
    it(`detects ${command} from ${present.join(", ")}`, () => {
      assert.equal(detectSetupCommand(files(...present))?.command, command);
    });
  }

  it("uses the documented priority order", () => {
    assert.equal(detectSetupCommand(files("go.sum", "package-lock.json", "pnpm-lock.yaml"))?.command, "pnpm install --frozen-lockfile");
    assert.equal(detectSetupCommand(files("yarn.lock", "bun.lockb"))?.command, "bun install --frozen-lockfile");
    assert.equal(detectSetupCommand(files("Cargo.lock", "uv.lock"))?.command, "uv sync --frozen");
    assert.equal(detectSetupCommand(files("package.json")), null);
  });

  it("lists every detection file", () => {
    assert.deepEqual(
      [...SETUP_DETECTION_FILES].sort(),
      ["Cargo.lock", "bun.lock", "bun.lockb", "go.sum", "package-lock.json", "pnpm-lock.yaml", "poetry.lock", "uv.lock", "yarn.lock"].sort(),
    );
  });
});

describe("resolveSetupCommand", () => {
  const lock = files("pnpm-lock.yaml");
  it("returns null when off", () => {
    assert.equal(resolveSetupCommand({ mode: "off", filesPresent: lock }), null);
  });
  it("falls back to detection when off but forced", () => {
    assert.equal(resolveSetupCommand({ mode: "off", filesPresent: lock, force: true })?.command, "pnpm install --frozen-lockfile");
  });
  it("trims the custom command", () => {
    const resolved = resolveSetupCommand({ mode: "custom", customCommand: "  make bootstrap \n", filesPresent: lock });
    assert.deepEqual(resolved, { command: "make bootstrap", source: "custom", reason: "Custom command from settings" });
  });
  it("returns null for an empty custom command", () => {
    assert.equal(resolveSetupCommand({ mode: "custom", customCommand: "   ", filesPresent: lock }), null);
  });
  it("detects in auto mode", () => {
    assert.equal(resolveSetupCommand({ mode: "auto", customCommand: "ignored", filesPresent: lock })?.source, "detected");
    assert.equal(resolveSetupCommand({ mode: "auto", filesPresent: files() }), null);
  });
});

describe("output cleanup", () => {
  it("strips ANSI and carriage-return redraws", () => {
    assert.equal(stripAnsi("\u001b[32mok\u001b[0m\nprogress 1\rprogress 2\n"), "ok\nprogress 2\n");
  });
  it("keeps the tail within the limit", () => {
    const text = Array.from({ length: 500 }, (_, index) => `line ${index}`).join("\n");
    const out = truncateOutputTail(text, 300);
    assert.equal(out.truncated, true);
    assert.ok(out.text.length <= 300);
    assert.match(out.text, /line 499$/);
    assert.match(out.text, /^\[\d+ earlier characters omitted\]/);
  });
  it("leaves short output alone", () => {
    assert.deepEqual(truncateOutputTail("done\n", 300), { text: "done", truncated: false });
  });
});

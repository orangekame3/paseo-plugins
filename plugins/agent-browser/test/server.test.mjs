// Server entry driven through a fake PluginServerContext: hooks, RPC, and CLI lookup.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { after, describe, it } from "node:test";
import "./ts-resolve.mjs";

const { createAgentBrowserServer } = await import("../index.server.ts");
const { resolveBinary, readVersion, candidateDirectories } = await import("../server/cli.ts");

const BIN = "/fake/bin/agent-browser";

function fakeServer(settingsState) {
  const hooks = new Map();
  const handlers = new Map();
  const server = {
    registerSettings: () => ({
      read: async () => {
        if (settingsState instanceof Error) throw settingsState;
        return settingsState;
      },
      subscribe: () => () => {},
    }),
    handle: (contract, handler) => handlers.set(contract.name, handler),
    addHook: (name, handler) => {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
  };
  return { server, hooks, handlers };
}

const ready = (values = {}) => ({
  status: "ready",
  revision: "r1",
  values: { enabled: true, injectPrompt: true, cleanupOnArchive: true, ...values },
});

function setup({ settings = ready(), binary = BIN, exec } = {}) {
  const calls = [];
  const fake = fakeServer(settings);
  const cleanup = createAgentBrowserServer(fake.server, {
    resolveBinary: async () => binary,
    exec:
      exec ??
      (async (command, args, options) => {
        calls.push({ command, args, options });
        return { stdout: "agent-browser 0.9.1\n", stderr: "" };
      }),
  });
  return { ...fake, calls, cleanup };
}

function openRequest(overrides = {}) {
  return {
    agentId: "agent-123",
    workspaceId: "ws-1",
    provider: "claude",
    cwd: "/tmp/project",
    reason: "create",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata: {},
    tools: [],
    env: { EXISTING: "1" },
    mcpServers: {},
    ...overrides,
  };
}

const archivePayload = (id = "agent-123") => ({
  agent: { id, workspaceId: "ws-1", parentAgentId: null, provider: "claude", cwd: "/tmp", title: null, background: false, metadata: {} },
  archivedAt: new Date().toISOString(),
});

describe("agent.open.before", () => {
  it("injects the session env and appends the prompt", async () => {
    const { hooks } = setup();
    const result = await hooks.get("agent.open.before")({ request: openRequest({ appendSystemPrompt: ["earlier"] }) }, {});
    assert.deepEqual(result.env, { EXISTING: "1", AGENT_BROWSER_SESSION: "paseo-agent-123" });
    assert.equal(result.appendSystemPrompt.length, 2);
    assert.equal(result.appendSystemPrompt[0], "earlier");
    assert.match(result.appendSystemPrompt[1], /paseo-agent-123/);
    assert.match(result.appendSystemPrompt[1], /\/fake\/bin\/agent-browser/);
    assert.equal(result.agentId, "agent-123");
  });

  it("sanitizes the agent id in the session name", async () => {
    const { hooks } = setup();
    const result = await hooks.get("agent.open.before")({ request: openRequest({ agentId: "a/b c" }) }, {});
    assert.equal(result.env.AGENT_BROWSER_SESSION, "paseo-a-b-c");
  });

  it("sets env without a prompt when injectPrompt is off", async () => {
    const { hooks } = setup({ settings: ready({ injectPrompt: false }) });
    const request = openRequest();
    const result = await hooks.get("agent.open.before")({ request }, {});
    assert.equal(result.env.AGENT_BROWSER_SESSION, "paseo-agent-123");
    assert.equal(result.appendSystemPrompt, undefined);
  });

  it("does nothing when disabled in settings", async () => {
    const { hooks } = setup({ settings: ready({ enabled: false }) });
    assert.equal(await hooks.get("agent.open.before")({ request: openRequest() }, {}), undefined);
  });

  it("does nothing when the agent opted out via metadata", async () => {
    const { hooks } = setup();
    const request = openRequest({ metadata: { "agent-browser.enabled": false } });
    assert.equal(await hooks.get("agent.open.before")({ request }, {}), undefined);
  });

  it("falls back to defaults when settings cannot be read", async () => {
    const { hooks } = setup({ settings: new Error("boom") });
    const result = await hooks.get("agent.open.before")({ request: openRequest() }, {});
    assert.equal(result.env.AGENT_BROWSER_SESSION, "paseo-agent-123");
  });

  it("sets env but omits the prompt when the binary is missing", async () => {
    const { hooks } = setup({ binary: null });
    const result = await hooks.get("agent.open.before")({ request: openRequest({ appendSystemPrompt: ["earlier"] }) }, {});
    assert.equal(result.env.AGENT_BROWSER_SESSION, "paseo-agent-123");
    assert.deepEqual(result.appendSystemPrompt, ["earlier"]);
  });

  it("omits the prompt when the binary lookup throws", async () => {
    const fake = fakeServer(ready());
    createAgentBrowserServer(fake.server, {
      resolveBinary: async () => {
        throw new Error("fs error");
      },
      exec: async () => ({ stdout: "", stderr: "" }),
    });
    const result = await fake.hooks.get("agent.open.before")({ request: openRequest() }, {});
    assert.equal(result.env.AGENT_BROWSER_SESSION, "paseo-agent-123");
    assert.equal(result.appendSystemPrompt, undefined);
  });
});

describe("agent.archive.after", () => {
  it("closes the agent's session", async () => {
    const { hooks, calls } = setup();
    await hooks.get("agent.archive.after")(archivePayload(), {});
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, BIN);
    assert.deepEqual(calls[0].args, ["--session", "paseo-agent-123", "close"]);
    assert.ok(calls[0].options.timeout > 0);
  });

  it("skips when cleanupOnArchive is off", async () => {
    const { hooks, calls } = setup({ settings: ready({ cleanupOnArchive: false }) });
    await hooks.get("agent.archive.after")(archivePayload(), {});
    assert.equal(calls.length, 0);
  });

  it("skips when the CLI is missing", async () => {
    const { hooks, calls } = setup({ binary: null });
    await hooks.get("agent.archive.after")(archivePayload(), {});
    assert.equal(calls.length, 0);
  });

  it("never throws when close fails", async () => {
    const { hooks } = setup({
      exec: async () => {
        throw new Error("no such session");
      },
    });
    await assert.doesNotReject(hooks.get("agent.archive.after")(archivePayload(), {}));
  });

  it("never throws when settings cannot be read", async () => {
    const { hooks, calls } = setup({ settings: new Error("boom") });
    await assert.doesNotReject(hooks.get("agent.archive.after")(archivePayload(), {}));
    assert.equal(calls.length, 1);
  });
});

describe("status RPC", () => {
  it("reports the version and path", async () => {
    const { handlers } = setup();
    assert.deepEqual(await handlers.get("status")({}, {}), { available: true, version: "agent-browser 0.9.1", binaryPath: BIN });
  });

  it("reports unavailable when the binary is missing", async () => {
    const { handlers } = setup({ binary: null });
    assert.deepEqual(await handlers.get("status")({}, {}), { available: false, version: null, binaryPath: null });
  });

  it("reports unavailable when --version fails", async () => {
    const { handlers } = setup({ exec: async () => Promise.reject(new Error("crash")) });
    assert.deepEqual(await handlers.get("status")({}, {}), { available: false, version: null, binaryPath: BIN });
  });
});

describe("cleanup", () => {
  it("removes both hooks", () => {
    const { hooks, cleanup } = setup();
    assert.equal(hooks.size, 2);
    cleanup();
    assert.equal(hooks.size, 0);
  });
});

describe("cli", () => {
  const base = mkdtempSync(join(tmpdir(), "agent-browser-cli-"));
  after(() => rmSync(base, { recursive: true, force: true }));

  it("finds the first executable and skips non-executable files", async () => {
    const plain = join(base, "plain");
    const exe = join(base, "exe");
    mkdirSync(plain);
    mkdirSync(exe);
    writeFileSync(join(plain, "agent-browser"), "not executable");
    chmodSync(join(plain, "agent-browser"), 0o644);
    writeFileSync(join(exe, "agent-browser"), "#!/bin/sh\necho 'agent-browser 1.2.3'\n");
    chmodSync(join(exe, "agent-browser"), 0o755);
    const found = await resolveBinary([join(base, "missing"), plain, exe]);
    assert.equal(found, join(exe, "agent-browser"));
    assert.equal(await readVersion(found), "agent-browser 1.2.3");
  });

  it("resolves a relative PATH entry to an absolute binary path", async () => {
    const rel = join(base, "rel");
    mkdirSync(rel);
    writeFileSync(join(rel, "agent-browser"), "#!/bin/sh\necho ok\n");
    chmodSync(join(rel, "agent-browser"), 0o755);
    const previous = process.cwd();
    process.chdir(base);
    try {
      const found = await resolveBinary(["rel", "./rel"]);
      assert.ok(isAbsolute(found), `expected absolute path, got ${found}`);
      assert.equal(found, join(realpathSync(base), "rel", "agent-browser"));
    } finally {
      process.chdir(previous);
    }
  });

  it("returns null when nothing is found", async () => {
    assert.equal(await resolveBinary([join(base, "nope")]), null);
  });

  it("searches PATH then the common install directories", () => {
    const dirs = candidateDirectories({ PATH: "/a:/b:/usr/local/bin" }, "/home/me");
    assert.deepEqual(dirs, ["/a", "/b", "/usr/local/bin", "/opt/homebrew/bin", "/home/me/.local/bin"]);
  });
});

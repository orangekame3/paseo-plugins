// Drives index.server.ts contribute() directly: hooks in both orders with aliased paths.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import "./ts-resolve.mjs";

const { default: contribute } = await import("../index.server.ts");
const { defaultSettings } = await import("../shared/settings.ts");
const { cancelWarmupRpc, getWarmupStatusesRpc, runWarmupRpc, WORKSPACE_METADATA_KEY } = await import("../shared/contracts.ts");

const posix = process.platform !== "win32";
// tmpdir() is itself a symlink on macOS (/var -> /private/var), which adds a second alias.
const base = mkdtempSync(join(tmpdir(), "worktree-warmup-link-"));
after(() => rmSync(base, { recursive: true, force: true }));

let counter = 0;
function fixture() {
  const root = join(base, `case-${++counter}`);
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "real"));
  symlinkSync(join(root, "real"), join(root, "alias"));
  writeFileSync(join(root, "src/.env"), "fixture");
  return root;
}

function boot(settingsPatch = {}) {
  const hooks = new Map();
  const handlers = new Map();
  const writes = [];
  const stop = contribute({
    registerSettings: () => ({
      read: async () => ({ status: "ready", revision: "r", values: { ...defaultSettings(), ...settingsPatch } }),
      subscribe: () => () => {},
    }),
    handle: (contract, handler) => handlers.set(contract, handler),
    addHook: (name, handler) => {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
  });
  const context = {
    paseo: { workspaces: { ref: (id) => ({ setMetadata: async (value) => void writes.push({ id, value }) }) } },
    signal: new AbortController().signal,
  };
  return {
    writes,
    context,
    worktreeHook: (path, sourceCheckout) =>
      hooks.get("worktree.create.after")({ worktree: { path, sourceCheckout, branch: "feat" } }, context),
    workspaceHook: (id, cwd) => hooks.get("workspace.create.after")({ workspace: { id, cwd } }, context),
    rpc: (contract, input) => handlers.get(contract)(input, context),
    stop,
  };
}

const cases = [
  { name: "worktree hook sees a symlink alias, workspace sees the real path with a trailing slash", worktree: "alias", workspace: "real/" },
  { name: "worktree hook sees the real path, workspace sees a symlink alias with a trailing slash", worktree: "real", workspace: "alias/" },
  { name: "both see trailing slashes", worktree: "real/", workspace: "real//" },
];

describe("workspace linking through contribute()", { skip: !posix && "needs symlinks" }, () => {
  for (const order of ["worktree-first", "workspace-first"]) {
    for (const spelling of cases) {
      it(`${order}: ${spelling.name}`, async () => {
        const root = fixture();
        const server = boot();
        const worktreePath = join(root, spelling.worktree);
        const cwd = join(root, spelling.workspace);
        if (order === "worktree-first") {
          await server.worktreeHook(worktreePath, join(root, "src"));
          await server.workspaceHook("ws-1", cwd);
        } else {
          await server.workspaceHook("ws-1", cwd);
          await server.worktreeHook(worktreePath, join(root, "src"));
        }
        const { statuses } = await server.rpc(getWarmupStatusesRpc, {});
        assert.deepEqual(Object.keys(statuses), ["ws-1"]);
        assert.equal(statuses["ws-1"].status, "ready");
        assert.equal(statuses["ws-1"].copiedCount, 1);
        assert.equal(statuses["ws-1"].worktreePath, realpathSync(join(root, "real")));
        assert.equal(readFileSync(join(root, "real/.env"), "utf8"), "fixture");

        const detail = await server.rpc(getWarmupStatusesRpc, { workspaceId: "ws-1", cwd });
        assert.equal(detail.detail.record.workspaceId, "ws-1");
        await server.stop();
        assert.ok(server.writes.length > 0, "metadata was written");
        const last = server.writes.at(-1);
        assert.equal(last.id, "ws-1");
        assert.equal(last.value[WORKSPACE_METADATA_KEY].status, "ready");
        assert.equal(last.value[WORKSPACE_METADATA_KEY].copiedCount, 1);
      });
    }
  }

  it("runWarmupRpc with an aliased cwd reuses the hook's record and links the workspace", async () => {
    const root = fixture();
    const server = boot({ overwriteExisting: true });
    await server.worktreeHook(join(root, "real"), join(root, "src"));
    writeFileSync(join(root, "src/.env"), "updated");
    const result = await server.rpc(runWarmupRpc, { workspaceId: "ws-rpc", cwd: join(root, "alias/") });
    assert.equal(result.started, true, result.reason);
    assert.equal(result.record.workspaceId, "ws-rpc");
    assert.equal(result.record.trigger, "manual");
    assert.equal(result.record.worktreePath, realpathSync(join(root, "real")));
    assert.equal(result.record.sourceCheckout, realpathSync(join(root, "src")));
    assert.deepEqual(result.record.copied, [{ path: ".env", bytes: 7 }]);
    assert.equal(readFileSync(join(root, "real/.env"), "utf8"), "updated");
    const { statuses } = await server.rpc(getWarmupStatusesRpc, {});
    assert.deepEqual(Object.keys(statuses), ["ws-rpc"]);
    await server.stop();
    assert.equal(server.writes.at(-1).id, "ws-rpc");
  });

  it("finds and cancels a run by an aliased cwd", async () => {
    const root = fixture();
    const server = boot({ setupCommandMode: "custom", customSetupCommand: "sleep 5" });
    await server.worktreeHook(join(root, "alias"), join(root, "src"));
    // No workspace link yet: the lookup has to go through the aliased directory.
    const result = await server.rpc(cancelWarmupRpc, { workspaceId: "unlinked", cwd: join(root, "real/") });
    assert.equal(result.cancelled, true);
    await server.stop();
  });
});

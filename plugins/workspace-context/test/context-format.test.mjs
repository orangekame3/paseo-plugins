import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  agentContextValue,
  basename,
  clip,
  contextFromAgent,
  contextFromWorkspace,
  formatContextLabel,
  formatContextTitle,
  toAgentContextPage,
  toWorkspaceContextPage,
} from "../shared/context-format.ts";

const all = { showWorkspaceName: true, showBranch: true, maxLabelLength: 48 };
const info = (projectName, workspaceName = "", branch = "", directory = "") => ({
  projectName,
  workspaceName,
  branch,
  directory,
});

describe("formatContextLabel", () => {
  it("shows project, workspace, and branch", () => {
    assert.equal(
      formatContextLabel(info("paseo-plugins", "feat-inbox", "feat/inbox"), all),
      "paseo-plugins / feat-inbox @ feat/inbox",
    );
  });

  it("drops a workspace name that matches the project or the branch", () => {
    assert.equal(formatContextLabel(info("paseo-plugins", "paseo-plugins", "main"), all), "paseo-plugins @ main");
    assert.equal(formatContextLabel(info("paseo-plugins", "main", "main"), all), "paseo-plugins @ main");
    assert.equal(formatContextLabel(info("paseo-plugins", "", "main"), all), "paseo-plugins @ main");
  });

  it("omits the branch when unknown", () => {
    assert.equal(formatContextLabel(info("notes", "draft"), all), "notes / draft");
    assert.equal(formatContextLabel(info("notes"), all), "notes");
  });

  it("falls back to workspace name, directory name, then a generic name", () => {
    assert.equal(formatContextLabel(info("", "scratch", "dev"), all), "scratch @ dev");
    assert.equal(formatContextLabel(info("  ", "", "", "/Users/me/src/tool/"), all), "tool");
    assert.equal(formatContextLabel(info("", "", "", "C:\\work\\app"), all), "app");
    assert.equal(formatContextLabel(info(""), all), "workspace");
  });

  it("honors the workspace and branch flags", () => {
    const value = info("paseo-plugins", "feat-inbox", "feat/inbox");
    assert.equal(formatContextLabel(value, { ...all, showWorkspaceName: false }), "paseo-plugins @ feat/inbox");
    assert.equal(formatContextLabel(value, { ...all, showBranch: false }), "paseo-plugins / feat-inbox");
    assert.equal(formatContextLabel(value, { ...all, showWorkspaceName: false, showBranch: false }), "paseo-plugins");
  });

  it("shortens the workspace name first", () => {
    const value = info("paseo-plugins", "feat-workspace-context-indicator", "feat/ctx");
    const label = formatContextLabel(value, { ...all, maxLabelLength: 40 });
    assert.equal(label.length, 40);
    assert.ok(label.startsWith("paseo-plugins / feat-"), label);
    assert.ok(label.endsWith("… @ feat/ctx"), label);
  });

  it("drops the workspace name before cutting project or branch", () => {
    const value = info("paseo-plugins", "feat-workspace-context", "feat/ctx");
    assert.equal(formatContextLabel(value, { ...all, maxLabelLength: 28 }), "paseo-plugins @ feat/ctx");
  });

  it("shares the room between project and branch, keeping most of the project", () => {
    const value = info("a-really-long-project-name", "", "feature/an-even-longer-branch-name");
    const label = formatContextLabel(value, { ...all, maxLabelLength: 32 });
    assert.ok(label.length <= 32, label);
    const [project, branch] = label.split(" @ ");
    assert.ok(project.endsWith("…") && branch.endsWith("…"), label);
    assert.ok(project.length >= branch.length, label);
    assert.ok(label.startsWith("a-really-long-p"), label);
  });

  it("gives the branch whatever the project does not need", () => {
    const label = formatContextLabel(info("app", "", "feature/a-very-long-branch-name-here"), { ...all, maxLabelLength: 20 });
    assert.equal(label.length, 20);
    assert.ok(label.startsWith("app @ feature/"), label);
  });

  it("never exceeds the limit", () => {
    const value = info("p".repeat(90), "w".repeat(90), "b".repeat(90), "/x");
    for (let max = 16; max <= 80; max += 1) {
      for (const flags of [all, { ...all, showWorkspaceName: false }, { ...all, showBranch: false }]) {
        const label = formatContextLabel(value, { ...flags, maxLabelLength: max });
        assert.ok(label.length <= max, `${max}: ${label}`);
        assert.ok(label.startsWith("p"), label);
      }
    }
  });
});

describe("formatContextTitle", () => {
  it("is the full untruncated context with the directory", () => {
    assert.equal(
      formatContextTitle(info("paseo-plugins", "feat-inbox", "feat/inbox", "/src/wt/feat-inbox")),
      "paseo-plugins / feat-inbox @ feat/inbox (/src/wt/feat-inbox)",
    );
    assert.equal(formatContextTitle(info("notes", "notes")), "notes");
  });
});

describe("helpers", () => {
  it("clips with an ellipsis", () => {
    assert.equal(clip("abcdef", 10), "abcdef");
    assert.equal(clip("abcdef", 4), "abc…");
    assert.equal(clip("abcdef", 1), "…");
    assert.equal(clip("abcdef", 0), "");
  });

  it("never splits a surrogate pair when clipping", () => {
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    const value = "a".repeat(14) + "🚀project";
    const clipped = clip(value, 16);
    assert.doesNotMatch(clipped, loneSurrogate);
    assert.equal(clipped, "a".repeat(14) + "🚀…");
    assert.equal(clip("🚀🚀🚀", 3), "🚀🚀🚀", "three code points fit in three");
    assert.equal(clip("🚀🚀🚀🚀", 3), "🚀🚀…");
    for (let max = 16; max <= 30; max += 1) {
      const label = formatContextLabel(info(value, "🌟".repeat(20), "feat/🚀🚀🚀🚀🚀🚀"), { ...all, maxLabelLength: max });
      assert.doesNotMatch(label, loneSurrogate, `${max}: ${label}`);
      assert.ok(Array.from(label).length <= max, `${max}: ${label}`);
    }
  });

  it("reads basenames", () => {
    assert.equal(basename("/a/b/c"), "c");
    assert.equal(basename("/a/b/c///"), "c");
    assert.equal(basename("c"), "c");
    assert.equal(basename(""), "");
  });
});

describe("descriptor mapping", () => {
  it("prefers custom project names, titles, and live Git state", () => {
    assert.deepEqual(
      contextFromWorkspace({
        id: "w1",
        name: "feat-inbox",
        title: "Inbox work",
        projectDisplayName: "paseo-plugins",
        projectCustomName: "Plugins",
        projectRootPath: "/src/paseo-plugins",
        workspaceDirectory: "/src/wt/feat-inbox",
        gitRuntime: { currentBranch: "feat/inbox" },
        project: { projectName: "x", checkout: { cwd: "/other", currentBranch: "stale" } },
      }),
      { projectName: "Plugins", workspaceName: "Inbox work", branch: "feat/inbox", directory: "/src/wt/feat-inbox" },
    );
  });

  it("falls back to the placement and project root", () => {
    assert.deepEqual(
      contextFromWorkspace({
        id: "w1",
        name: "",
        projectDisplayName: "",
        projectRootPath: "/src/root",
        project: { projectName: "placed", workspaceName: "ws", checkout: { cwd: "", currentBranch: "dev" } },
      }),
      { projectName: "placed", workspaceName: "ws", branch: "dev", directory: "/src/root" },
    );
  });

  it("treats an explicit null live branch (detached HEAD) as no branch, not the placement's", () => {
    const base = {
      id: "w1",
      name: "wt",
      projectDisplayName: "app",
      workspaceDirectory: "/wt",
      project: { projectName: "app", checkout: { cwd: "/wt", currentBranch: "stale-branch" } },
    };
    assert.equal(contextFromWorkspace({ ...base, gitRuntime: { currentBranch: null } }).branch, "");
    assert.equal(formatContextLabel(contextFromWorkspace({ ...base, gitRuntime: { currentBranch: null } }), all), "app / wt");
    // Not provided at all: the placement is the best information available.
    assert.equal(contextFromWorkspace({ ...base, gitRuntime: {} }).branch, "stale-branch");
    assert.equal(contextFromWorkspace({ ...base, gitRuntime: null }).branch, "stale-branch");
    assert.equal(contextFromWorkspace(base).branch, "stale-branch");
  });

  it("uses an agent's own placement and cwd", () => {
    assert.deepEqual(contextFromAgent({ cwd: "/src/app" }, null), info("", "", "", "/src/app"));
    assert.deepEqual(
      contextFromAgent({ cwd: "/src/app" }, { projectName: "app", checkout: { cwd: "/src/app/wt", currentBranch: "x" } }),
      info("app", "", "x", "/src/app/wt"),
    );
  });

  it("gives no pill to archived, closed, or workspace-less agents", () => {
    assert.equal(agentContextValue({ id: "a", cwd: "/x" }), null);
    assert.equal(agentContextValue({ id: "a", workspaceId: "w", archivedAt: "2026-01-01" }), null);
    assert.equal(agentContextValue({ id: "a", workspaceId: "w", status: "closed" }), null);
    assert.deepEqual(agentContextValue({ id: "a", workspaceId: "w", status: "idle", cwd: "/x" }), {
      workspaceId: "w",
      fallback: info("", "", "", "/x"),
    });
  });

  it("maps list pages", () => {
    const pageInfo = { hasMore: true, nextCursor: "c" };
    const workspaces = toWorkspaceContextPage({
      entries: [{ id: "w1", projectDisplayName: "p", name: "n", workspaceDirectory: "/d" }],
      pageInfo,
    });
    assert.deepEqual(workspaces, {
      entries: [{ id: "w1", value: info("p", "n", "", "/d") }],
      pageInfo,
    });
    const agents = toAgentContextPage({
      entries: [
        { agent: { id: "a1", workspaceId: "w1", cwd: "/d" }, project: { projectName: "p" } },
        { agent: { id: "a2", workspaceId: "w1", status: "closed" } },
        { agent: { id: "a3" } },
      ],
      pageInfo,
    });
    assert.deepEqual(agents.entries.map((entry) => entry.id), ["a1"]);
    assert.equal(agents.entries[0].value.fallback.projectName, "p");
  });
});

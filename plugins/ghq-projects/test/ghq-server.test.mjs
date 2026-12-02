// Binary resolution, ghq scanning, caching, Paseo enrichment, and project registration.
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import "./ts-resolve.mjs";

const {
  createGhqService,
  enrichRepos,
  findProjectForPath,
  ghqFallbackPaths,
  readPaseoIndex,
  resolveGhqBinary,
  scanGhq,
} = await import("../server/ghq.ts");
const { paseoFallbackPaths, parseProjectCreateOutput, registerProject, resolvePaseoBinary } = await import(
  "../server/paseo-cli.ts"
);
const { childEnv, createSystemDeps, describeExecError, expandHome, findExecutable, pathEntries } = await import(
  "../server/system.ts"
);

const HOME = "/Users/me";

/** Fake system: `files` are executable paths, `dirs` are directories, `exec` is scripted per command. */
function fakeDeps({ files = [], dirs = [], env = {}, exec, platform = "darwin", realpaths = {}, now } = {}) {
  const calls = [];
  let clock = 1_000_000;
  const deps = {
    calls,
    advance(ms) {
      clock += ms;
    },
    exec: async (command, args, options) => {
      calls.push({ command, args, options });
      if (!exec) throw Object.assign(new Error("no exec"), { code: "ENOENT" });
      return exec(command, args, options);
    },
    isExecutable: (file) => files.includes(file),
    isDirectory: (dir) => dirs.includes(dir),
    realpath: (file) => realpaths[file] ?? file,
    env: { PATH: "/usr/bin:/bin", ...env },
    homedir: platform === "win32" ? "C:\\Users\\me" : HOME,
    username: "me",
    platform,
    now: now ?? (() => clock),
  };
  return deps;
}

function ghqExec({ roots = "/src\n", list = "/src/github.com/o/a\n/src/github.com/o/b\n", rootAllFails = false, listFails } = {}) {
  return async (_command, args) => {
    const key = args.join(" ");
    if (key === "root --all") {
      if (rootAllFails) throw Object.assign(new Error("unknown flag --all"), { stderr: "flag provided but not defined: -all" });
      return { stdout: roots, stderr: "" };
    }
    if (key === "root") return { stdout: roots, stderr: "" };
    if (key === "list --full-path") {
      if (listFails) throw listFails;
      return { stdout: list, stderr: "" };
    }
    throw new Error(`unexpected ${key}`);
  };
}

function fakePaseo({ projects = [], workspaces = [], projectsError, workspacesError, pageSize } = {}) {
  const state = { projects: [...projects], listCalls: 0, workspaceCalls: 0 };
  return {
    state,
    projects: {
      async list() {
        state.listCalls += 1;
        if (projectsError) throw projectsError;
        return { projects: state.projects };
      },
    },
    workspaces: {
      async list(options) {
        state.workspaceCalls += 1;
        if (workspacesError) throw workspacesError;
        const size = pageSize ?? workspaces.length;
        const start = options?.page?.cursor ? Number(options.page.cursor) : 0;
        const entries = workspaces.slice(start, start + size);
        const next = start + size < workspaces.length ? String(start + size) : null;
        return { entries, pageInfo: { nextCursor: next, prevCursor: null, hasMore: next !== null } };
      },
    },
  };
}

const project = (projectId, path, name = path.split("/").pop()) => ({
  projectId,
  projectDisplayName: name,
  projectRootPath: path,
  projectKind: "git",
});

// ---------------------------------------------------------------------------

describe("system helpers", () => {
  it("expands a leading tilde", () => {
    assert.equal(expandHome("~/bin/ghq", HOME, "darwin"), "/Users/me/bin/ghq");
    assert.equal(expandHome("~", HOME, "darwin"), HOME);
    assert.equal(expandHome("/abs/ghq", HOME, "darwin"), "/abs/ghq");
  });

  it("splits PATH with the platform delimiter", () => {
    assert.deepEqual(pathEntries({ PATH: "/a::/b" }, "darwin"), ["/a", "/b"]);
    assert.deepEqual(pathEntries({ Path: "C:\\a;C:\\b" }, "win32"), ["C:\\a", "C:\\b"]);
    assert.deepEqual(pathEntries({}, "linux"), []);
  });

  it("finds Windows executables by extension", () => {
    const lookup = findExecutable("ghq", [], {
      env: { Path: "C:\\tools" },
      platform: "win32",
      isExecutable: (file) => file === "C:\\tools\\ghq.exe",
    });
    assert.equal(lookup.path, "C:\\tools\\ghq.exe");
  });

  it("prepends the binary directory and common tool directories to PATH", () => {
    const env = childEnv("/nix/store/x/bin/ghq", { env: { PATH: "/usr/bin" }, platform: "darwin", homedir: HOME, username: "me" });
    const entries = env.PATH.split(":");
    assert.equal(entries[0], "/nix/store/x/bin");
    assert.ok(entries.includes("/etc/profiles/per-user/me/bin"));
    assert.ok(entries.includes("/opt/homebrew/bin"));
    assert.equal(entries.filter((entry) => entry === "/usr/bin").length, 1);
  });

  it("fills in HOME and disables color for the child", () => {
    const env = childEnv("/bin/ghq", { env: { PATH: "/usr/bin" }, platform: "darwin", homedir: HOME, username: "me" });
    assert.equal(env.HOME, HOME);
    assert.equal(env.NO_COLOR, "1");
    const kept = childEnv("/bin/ghq", { env: { PATH: "", HOME: "/h" }, platform: "linux", homedir: HOME, username: "" });
    assert.equal(kept.HOME, "/h");
  });

  it("strips ANSI color codes from error messages", () => {
    const stderr = "\u001b[0;31m     error\u001b[0m failed to filter repos\n";
    assert.equal(describeExecError({ stderr }, "ghq list"), "ghq list failed: error failed to filter repos");
  });

  it("describes timeouts, missing executables, and stderr", () => {
    assert.match(describeExecError({ killed: true, signal: "SIGTERM" }, "ghq list", 10_000), /timed out after 10s/);
    assert.match(describeExecError({ code: "ENOENT" }, "ghq list"), /executable not found/);
    assert.match(describeExecError({ stderr: "boom\nmore\n", message: "x" }, "ghq list"), /ghq list failed: boom more/);
    assert.match(describeExecError("plain", "ghq"), /ghq failed: plain/);
  });
});

describe("resolveGhqBinary", () => {
  it("uses the configured path when it is executable", () => {
    const deps = fakeDeps({ files: ["/custom/ghq"] });
    assert.deepEqual(resolveGhqBinary("/custom/ghq", deps), { binary: "/custom/ghq", searched: ["/custom/ghq"] });
  });

  it("expands ~ in the configured path", () => {
    const deps = fakeDeps({ files: ["/Users/me/go/bin/ghq"] });
    assert.equal(resolveGhqBinary(" ~/go/bin/ghq ", deps).binary, "/Users/me/go/bin/ghq");
  });

  it("reports a configured path that is not executable without falling back", () => {
    const deps = fakeDeps({ files: ["/usr/bin/ghq"], env: { PATH: "/usr/bin" } });
    const result = resolveGhqBinary("/missing/ghq", deps);
    assert.equal(result.binary, null);
    assert.match(result.error, /not an executable file/);
  });

  it("rejects a relative configured path", () => {
    const result = resolveGhqBinary("bin/ghq", fakeDeps());
    assert.equal(result.binary, null);
    assert.match(result.error, /must be absolute/);
  });

  it("prefers PATH over the fallbacks", () => {
    const deps = fakeDeps({ files: ["/opt/bin/ghq", "/opt/homebrew/bin/ghq"], env: { PATH: "/opt/bin" } });
    assert.equal(resolveGhqBinary("", deps).binary, "/opt/bin/ghq");
  });

  it("falls back to Nix, Homebrew, /usr/local, and Go locations in order", () => {
    const fallbacks = ghqFallbackPaths(fakeDeps());
    assert.deepEqual(
      fallbacks.filter((entry) =>
        [
          "/etc/profiles/per-user/me/bin/ghq",
          "/Users/me/.nix-profile/bin/ghq",
          "/run/current-system/sw/bin/ghq",
          "/opt/homebrew/bin/ghq",
          "/usr/local/bin/ghq",
          "/Users/me/go/bin/ghq",
        ].includes(entry),
      ),
      [
        "/etc/profiles/per-user/me/bin/ghq",
        "/Users/me/.nix-profile/bin/ghq",
        "/run/current-system/sw/bin/ghq",
        "/opt/homebrew/bin/ghq",
        "/usr/local/bin/ghq",
        "/Users/me/go/bin/ghq",
      ],
    );
    for (const target of ["/etc/profiles/per-user/me/bin/ghq", "/opt/homebrew/bin/ghq", "/Users/me/go/bin/ghq"]) {
      assert.equal(resolveGhqBinary("", fakeDeps({ files: [target], env: { PATH: "" } })).binary, target);
    }
  });

  it("includes GOPATH/bin when GOPATH is set", () => {
    assert.ok(ghqFallbackPaths(fakeDeps({ env: { GOPATH: "/gopath" } })).includes("/gopath/bin/ghq"));
  });

  it("reports when ghq is nowhere", () => {
    const result = resolveGhqBinary("", fakeDeps({ env: { PATH: "/usr/bin" } }));
    assert.equal(result.binary, null);
    assert.match(result.error, /ghq was not found/);
    assert.ok(result.searched.includes("/usr/bin/ghq"));
    assert.ok(result.searched.includes("/opt/homebrew/bin/ghq"));
  });
});

describe("scanGhq", () => {
  it("lists repositories under the roots", async () => {
    const deps = fakeDeps({ exec: ghqExec() });
    const scan = await scanGhq("/bin/ghq", deps);
    assert.equal(scan.ok, true);
    assert.deepEqual(scan.roots, ["/src"]);
    assert.deepEqual(
      scan.repos.map((entry) => entry.relativePath),
      ["github.com/o/a", "github.com/o/b"],
    );
    assert.equal(deps.calls[0].options.timeout, 10_000);
    assert.ok(deps.calls[0].options.env.PATH.startsWith("/bin"));
  });

  it("falls back to `ghq root` when --all is unsupported", async () => {
    const deps = fakeDeps({ exec: ghqExec({ rootAllFails: true }) });
    const scan = await scanGhq("/bin/ghq", deps);
    assert.equal(scan.ok, true);
    assert.deepEqual(scan.roots, ["/src"]);
    assert.deepEqual(
      deps.calls.map((call) => call.args.join(" ")),
      ["root --all", "root", "list --full-path"],
    );
  });

  it("returns an error when ghq list fails", async () => {
    const deps = fakeDeps({ exec: ghqExec({ listFails: Object.assign(new Error("x"), { killed: true, signal: "SIGTERM" }) }) });
    const scan = await scanGhq("/bin/ghq", deps);
    assert.equal(scan.ok, false);
    assert.match(scan.error, /ghq list timed out/);
    assert.equal(scan.ghqBinary, "/bin/ghq");
  });

  it("treats an empty list as success", async () => {
    const scan = await scanGhq("/bin/ghq", fakeDeps({ exec: ghqExec({ list: "" }) }));
    assert.equal(scan.ok, true);
    assert.deepEqual(scan.repos, []);
  });
});

describe("enrichRepos", () => {
  const parsed = [
    { fullPath: "/src/h/o/a", relativePath: "h/o/a", host: "h", owner: "o", name: "a", root: "/src" },
    { fullPath: "/src/h/o/b", relativePath: "h/o/b", host: "h", owner: "o", name: "b", root: "/src" },
    { fullPath: "/link/h/o/c", relativePath: "h/o/c", host: "h", owner: "o", name: "c", root: "/link" },
  ];

  it("marks registered repositories and counts active workspaces", () => {
    const deps = fakeDeps({ realpaths: { "/link/h/o/c": "/real/h/o/c" } });
    const index = {
      projects: [
        { projectId: "p-a", name: "a", path: "/src/h/o/a/" },
        { projectId: "p-c", name: "c", path: "/real/h/o/c" },
      ],
      workspaces: [
        { id: "w1", projectId: "p-a", workspaceDirectory: "/src/h/o/a", archivingAt: null },
        { id: "w2", projectId: "p-a", workspaceDirectory: "/wt/a-1", archivingAt: null },
        { id: "w3", projectId: "p-a", workspaceDirectory: "/wt/a-2", archivingAt: "2026-01-01T00:00:00Z" },
        { id: "w4", projectId: "p-other", workspaceDirectory: "/src/h/o/b/sub", projectRootPath: "/src/h/o/b/sub" },
      ],
    };
    const repos = enrichRepos(parsed, index, deps);
    assert.deepEqual(
      repos.map(({ name, registered, projectId, workspaceCount }) => ({ name, registered, projectId, workspaceCount })),
      [
        { name: "a", registered: true, projectId: "p-a", workspaceCount: 2 },
        { name: "b", registered: false, projectId: null, workspaceCount: 0 },
        { name: "c", registered: true, projectId: "p-c", workspaceCount: 0 },
      ],
    );
  });

  it("counts workspaces of an unregistered repository by their main repository root", () => {
    const index = {
      projects: [{ projectId: "p-x", name: "x", path: "/elsewhere" }],
      workspaces: [
        { id: "w1", projectId: "p-x", workspaceDirectory: "/wt/b-1", project: { checkout: { mainRepoRoot: "/src/h/o/b" } } },
      ],
    };
    const [, b] = enrichRepos(parsed, index, fakeDeps());
    assert.equal(b.registered, false);
    assert.equal(b.workspaceCount, 1);
  });
});

describe("readPaseoIndex", () => {
  it("follows workspace pages", async () => {
    const workspaces = Array.from({ length: 5 }, (_, i) => ({ id: `w${i}`, projectId: "p" }));
    const paseo = fakePaseo({ projects: [project("p", "/src/h/o/a")], workspaces, pageSize: 2 });
    const index = await readPaseoIndex(paseo);
    assert.equal(index.workspaces.length, 5);
    assert.equal(paseo.state.workspaceCalls, 3);
    assert.deepEqual(index.projects, [{ projectId: "p", name: "a", path: "/src/h/o/a" }]);
    assert.equal(index.error, undefined);
  });

  it("reports failures without throwing", async () => {
    const index = await readPaseoIndex(fakePaseo({ projectsError: new Error("offline"), workspacesError: new Error("nope") }));
    assert.deepEqual(index.projects, []);
    assert.match(index.error, /Could not read Paseo projects: offline/);
    assert.match(index.error, /Could not read Paseo workspaces: nope/);
  });
});

describe("createGhqService", () => {
  it("returns a clear error when ghq is missing", async () => {
    const service = createGhqService(fakeDeps({ env: { PATH: "" } }));
    const result = await service.listRepos(fakePaseo(), { ghqPath: "" });
    assert.equal(result.ok, false);
    assert.equal(result.ghqBinary, null);
    assert.deepEqual(result.repos, []);
    assert.match(result.error, /ghq was not found/);
  });

  it("caches scans for the TTL and rescans on forceRefresh or a changed path", async () => {
    const deps = fakeDeps({ files: ["/usr/bin/ghq", "/other/ghq"], exec: ghqExec() });
    const service = createGhqService(deps, { ghqTtlMs: 15_000 });
    const paseo = fakePaseo({ projects: [project("p-a", "/src/github.com/o/a")] });
    const listCalls = () => deps.calls.filter((call) => call.args[0] === "list").length;

    const first = await service.listRepos(paseo, { ghqPath: "" });
    assert.equal(first.ok, true);
    assert.equal(first.ghqBinary, "/usr/bin/ghq");
    assert.deepEqual(
      first.repos.map((entry) => [entry.name, entry.registered]),
      [
        ["a", true],
        ["b", false],
      ],
    );
    assert.equal(listCalls(), 1);

    await service.listRepos(paseo, { ghqPath: "" });
    assert.equal(listCalls(), 1, "cached within the TTL");

    await service.listRepos(paseo, { ghqPath: "", forceRefresh: true });
    assert.equal(listCalls(), 2, "forceRefresh rescans");

    await service.listRepos(paseo, { ghqPath: "/other/ghq" });
    assert.equal(listCalls(), 3, "a different ghq path rescans");
    assert.equal(deps.calls.at(-1).command, "/other/ghq");

    deps.advance(16_000);
    await service.listRepos(paseo, { ghqPath: "/other/ghq" });
    assert.equal(listCalls(), 4, "expired cache rescans");
  });

  it("shares one scan between concurrent callers", async () => {
    const deps = fakeDeps({ files: ["/usr/bin/ghq"], exec: ghqExec() });
    const service = createGhqService(deps);
    const paseo = fakePaseo();
    await Promise.all([service.listRepos(paseo, { ghqPath: "" }), service.searchRepos(paseo, { ghqPath: "", query: "a" })]);
    assert.equal(deps.calls.filter((call) => call.args[0] === "list").length, 1);
  });

  it("searches, ranks, and limits", async () => {
    const deps = fakeDeps({
      files: ["/usr/bin/ghq"],
      exec: ghqExec({ list: "/src/github.com/o/paseo\n/src/github.com/o/paseo-plugins\n/src/github.com/x/other\n" }),
    });
    const service = createGhqService(deps);
    const result = await service.searchRepos(fakePaseo(), { ghqPath: "", query: "paseo", limit: 1 });
    assert.deepEqual(
      result.repos.map((entry) => entry.name),
      ["paseo"],
    );
    assert.equal(result.error, undefined);
  });

  it("returns ghq errors from search instead of throwing", async () => {
    const service = createGhqService(fakeDeps({ env: { PATH: "" } }));
    const result = await service.searchRepos(fakePaseo(), { ghqPath: "", query: "x" });
    assert.deepEqual(result.repos, []);
    assert.match(result.error, /ghq was not found/);
  });

  it("keeps listing when Paseo state cannot be read", async () => {
    const deps = fakeDeps({ files: ["/usr/bin/ghq"], exec: ghqExec() });
    const service = createGhqService(deps);
    const result = await service.listRepos(fakePaseo({ projectsError: new Error("offline") }), { ghqPath: "" });
    assert.equal(result.ok, true);
    assert.equal(result.repos.length, 2);
    assert.match(result.error, /offline/);
  });

  it("re-reads Paseo state after invalidatePaseoIndex", async () => {
    const deps = fakeDeps({ files: ["/usr/bin/ghq"], exec: ghqExec() });
    const service = createGhqService(deps, { paseoTtlMs: 60_000 });
    const paseo = fakePaseo();
    const before = await service.listRepos(paseo, { ghqPath: "" });
    assert.equal(before.repos[0].registered, false);
    paseo.state.projects.push(project("p-a", "/src/github.com/o/a"));
    const cached = await service.listRepos(paseo, { ghqPath: "" });
    assert.equal(cached.repos[0].registered, false, "Paseo state is cached");
    service.invalidatePaseoIndex();
    const after = await service.listRepos(paseo, { ghqPath: "" });
    assert.equal(after.repos[0].registered, true);
  });
});

// ---------------------------------------------------------------------------

describe("parseProjectCreateOutput", () => {
  it("reads a single object", () => {
    assert.deepEqual(parseProjectCreateOutput('{"projectId":"prj_1","name":"repo","kind":"git","path":"/x"}'), {
      projectId: "prj_1",
      name: "repo",
    });
  });

  it("reads arrays, wrapped projects, and alternate field names", () => {
    assert.deepEqual(parseProjectCreateOutput('[{"projectId":"prj_2","name":"r"}]'), { projectId: "prj_2", name: "r" });
    assert.deepEqual(parseProjectCreateOutput('{"project":{"id":"prj_3","projectDisplayName":"d"}}'), {
      projectId: "prj_3",
      name: "d",
    });
  });

  it("skips log lines before the JSON", () => {
    assert.deepEqual(parseProjectCreateOutput('connecting...\n{"projectId":"prj_4","name":"n"}'), {
      projectId: "prj_4",
      name: "n",
    });
  });

  it("returns nothing for empty or non-JSON output", () => {
    assert.deepEqual(parseProjectCreateOutput(""), {});
    assert.deepEqual(parseProjectCreateOutput("Created project"), {});
  });
});

describe("resolvePaseoBinary", () => {
  it("checks PATH, then the app bundle and common locations", () => {
    assert.equal(resolvePaseoBinary(fakeDeps({ files: ["/usr/bin/paseo"] })), "/usr/bin/paseo");
    const fallbacks = paseoFallbackPaths(fakeDeps());
    assert.equal(fallbacks[0], "/Applications/Paseo.app/Contents/Resources/bin/paseo");
    assert.ok(fallbacks.includes("/opt/homebrew/bin/paseo"));
    assert.ok(fallbacks.includes("/usr/local/bin/paseo"));
    assert.ok(fallbacks.includes("/Users/me/.local/bin/paseo"));
    assert.equal(
      resolvePaseoBinary(fakeDeps({ files: ["/Applications/Paseo.app/Contents/Resources/bin/paseo"] })),
      "/Applications/Paseo.app/Contents/Resources/bin/paseo",
    );
    assert.equal(resolvePaseoBinary(fakeDeps()), null);
  });
});

describe("findProjectForPath", () => {
  it("matches trailing separators and canonical paths", () => {
    const deps = fakeDeps({ realpaths: { "/link/repo": "/real/repo" } });
    const projects = [{ projectId: "p", name: "repo", path: "/real/repo/" }];
    assert.equal(findProjectForPath(projects, "/link/repo", deps)?.projectId, "p");
    assert.equal(findProjectForPath(projects, "/other", deps), null);
  });
});

describe("registerProject", () => {
  const target = "/src/github.com/o/a";

  it("returns the existing project without running the CLI", async () => {
    const deps = fakeDeps({ dirs: [target], files: ["/usr/bin/paseo"] });
    const result = await registerProject(`${target}/`, fakePaseo({ projects: [project("p-a", target, "a")] }), deps);
    assert.deepEqual(result, { ok: true, alreadyRegistered: true, projectId: "p-a", name: "a" });
    assert.equal(deps.calls.length, 0);
  });

  it("rejects relative paths and missing directories", async () => {
    const relative = await registerProject("src/a", fakePaseo(), fakeDeps());
    assert.equal(relative.ok, false);
    assert.match(relative.error, /must be absolute/);
    const missing = await registerProject("/nope", fakePaseo(), fakeDeps({ files: ["/usr/bin/paseo"] }));
    assert.deepEqual(missing, { ok: false, alreadyRegistered: false, error: "Not a directory: /nope" });
  });

  it("reports a missing paseo CLI", async () => {
    const result = await registerProject(target, fakePaseo(), fakeDeps({ dirs: [target] }));
    assert.equal(result.ok, false);
    assert.match(result.error, /paseo CLI was not found/);
  });

  it("runs `paseo project create --json` with PASEO_HOME and parses the output", async () => {
    const deps = fakeDeps({
      dirs: [target],
      files: ["/usr/bin/paseo"],
      env: { PASEO_HOME: "/Users/me/.paseo-dev" },
      exec: async () => ({ stdout: '{"projectId":"prj_new","name":"a","kind":"git","path":"/src/github.com/o/a"}', stderr: "" }),
    });
    const result = await registerProject(target, fakePaseo(), deps);
    assert.deepEqual(result, { ok: true, alreadyRegistered: false, projectId: "prj_new", name: "a" });
    assert.equal(deps.calls.length, 1);
    assert.equal(deps.calls[0].command, "/usr/bin/paseo");
    assert.deepEqual(deps.calls[0].args, ["project", "create", "--json", target]);
    assert.equal(deps.calls[0].options.env.PASEO_HOME, "/Users/me/.paseo-dev");
    assert.ok(deps.calls[0].options.timeout > 0);
  });

  it("expands ~ before registering", async () => {
    const home = "/Users/me/src/r";
    const deps = fakeDeps({
      dirs: [home],
      files: ["/usr/bin/paseo"],
      exec: async () => ({ stdout: '{"projectId":"prj_h","name":"r"}', stderr: "" }),
    });
    const result = await registerProject("~/src/r", fakePaseo(), deps);
    assert.equal(result.ok, true);
    assert.equal(deps.calls[0].args.at(-1), home);
  });

  it("re-reads the project list when the CLI output has no project id", async () => {
    const paseo = fakePaseo();
    const deps = fakeDeps({
      dirs: [target],
      files: ["/usr/bin/paseo"],
      exec: async () => {
        paseo.state.projects.push(project("prj_listed", target, "a"));
        return { stdout: "Created project", stderr: "" };
      },
    });
    const result = await registerProject(target, paseo, deps);
    assert.deepEqual(result, { ok: true, alreadyRegistered: false, projectId: "prj_listed", name: "a" });
  });

  it("returns the CLI error instead of throwing", async () => {
    const deps = fakeDeps({
      dirs: [target],
      files: ["/usr/bin/paseo"],
      exec: async () => {
        throw Object.assign(new Error("Command failed"), { stderr: "daemon is not running\n" });
      },
    });
    const result = await registerProject(target, fakePaseo(), deps);
    assert.deepEqual(result, {
      ok: false,
      alreadyRegistered: false,
      error: "paseo project create failed: daemon is not running",
    });
  });

  it("still registers when the pre-check cannot read projects", async () => {
    const deps = fakeDeps({
      dirs: [target],
      files: ["/usr/bin/paseo"],
      exec: async () => ({ stdout: '{"projectId":"prj_z","name":"a"}', stderr: "" }),
    });
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      const result = await registerProject(target, fakePaseo({ projectsError: new Error("offline") }), deps);
      assert.deepEqual(result, { ok: true, alreadyRegistered: false, projectId: "prj_z", name: "a" });
    } finally {
      console.warn = originalWarn;
    }
  });
});

// ---------------------------------------------------------------------------
// Real system: runs only where ghq is installed. Uses a throwaway ghq root so it reads nothing private.

// ---------------------------------------------------------------------------
// Cache invalidation races

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Waits until `predicate` holds, yielding to pending promises between checks. */
async function until(predicate, label = "condition") {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

/** A Paseo reader whose `projects.list()` calls each wait for a gate the test opens. */
function gatedPaseo() {
  const gates = [];
  const state = { listCalls: 0, workspaceCalls: 0 };
  return {
    state,
    gates,
    projects: {
      list() {
        state.listCalls += 1;
        const gate = deferred();
        gates.push(gate);
        return gate.promise;
      },
    },
    workspaces: {
      async list() {
        state.workspaceCalls += 1;
        return { entries: [], pageInfo: { nextCursor: null, prevCursor: null, hasMore: false } };
      },
    },
  };
}

describe("cache generations", () => {
  const REPO_A = "/src/github.com/o/a";
  const registeredA = (result) => result.repos.find((entry) => entry.name === "a").registered;

  it("does not let a read in flight during invalidation repopulate the index cache", async () => {
    const deps = fakeDeps({ files: ["/usr/bin/ghq"], exec: ghqExec() });
    const service = createGhqService(deps, { paseoTtlMs: 60_000 });
    const paseo = gatedPaseo();

    const stale = service.listRepos(paseo, { ghqPath: "" });
    await until(() => paseo.state.listCalls === 1, "the first projects.list()");

    service.invalidatePaseoIndex();

    // A caller after the invalidation must start a new read instead of joining the stale one.
    const fresh = service.listRepos(paseo, { ghqPath: "" });
    await until(() => paseo.state.listCalls === 2, "a second projects.list()");
    paseo.gates[1].resolve({ projects: [project("p-a", REPO_A)] });
    assert.equal(registeredA(await fresh), true);

    // The stale read finishes last; its caller gets its own data, but the cache must keep the fresh index.
    paseo.gates[0].resolve({ projects: [] });
    assert.equal(registeredA(await stale), false);

    const cached = await service.listRepos(paseo, { ghqPath: "" });
    assert.equal(registeredA(cached), true, "the stale read did not overwrite the cache");
    assert.equal(paseo.state.listCalls, 2, "served from the fresh cache");
  });

  it("reads Paseo state again after an invalidation that raced a read", async () => {
    const deps = fakeDeps({ files: ["/usr/bin/ghq"], exec: ghqExec() });
    const service = createGhqService(deps, { paseoTtlMs: 60_000 });
    const paseo = gatedPaseo();

    const stale = service.listRepos(paseo, { ghqPath: "" });
    await until(() => paseo.state.listCalls === 1, "the first projects.list()");
    service.invalidatePaseoIndex();
    paseo.gates[0].resolve({ projects: [] });
    await stale;

    const next = service.listRepos(paseo, { ghqPath: "" });
    await until(() => paseo.state.listCalls === 2, "a fresh projects.list()");
    paseo.gates[1].resolve({ projects: [project("p-a", REPO_A)] });
    assert.equal(registeredA(await next), true);
    assert.equal(paseo.state.workspaceCalls, 2, "workspaces are read again too");
  });

  it("returns updated workspace counts after refreshIndex or invalidatePaseoIndex", async () => {
    const deps = fakeDeps({ files: ["/usr/bin/ghq"], exec: ghqExec() });
    const service = createGhqService(deps, { paseoTtlMs: 60_000 });
    const workspaces = [];
    const paseo = fakePaseo({ projects: [project("p-a", REPO_A)], workspaces });
    const countA = (result) => result.repos.find((entry) => entry.name === "a").workspaceCount;

    assert.equal(countA(await service.listRepos(paseo, { ghqPath: "" })), 0);

    // A workspace is created; the cached index still says 0.
    workspaces.push({ id: "w1", projectId: "p-a", workspaceDirectory: "/wt/a-1", archivingAt: null });
    assert.equal(countA(await service.listRepos(paseo, { ghqPath: "" })), 0, "cached index");

    const refreshed = await service.listRepos(paseo, { ghqPath: "", refreshIndex: true });
    assert.equal(countA(refreshed), 1, "refreshIndex re-reads workspaces");
    const ghqLists = deps.calls.filter((call) => call.args[0] === "list").length;
    assert.equal(ghqLists, 1, "refreshIndex does not rescan ghq");

    // Another workspace, picked up after a hook-style invalidation without any flag.
    workspaces.push({ id: "w2", projectId: "p-a", workspaceDirectory: "/wt/a-2", archivingAt: null });
    service.invalidatePaseoIndex();
    assert.equal(countA(await service.listRepos(paseo, { ghqPath: "" })), 2);

    // Search sees the invalidated state too.
    workspaces.pop();
    service.invalidatePaseoIndex();
    const searched = await service.searchRepos(paseo, { ghqPath: "", query: "a" });
    assert.equal(searched.repos.find((entry) => entry.name === "a").workspaceCount, 1);
  });

  it("does not let a ghq scan in flight during invalidateAll repopulate the scan cache", async () => {
    const gates = [];
    const lists = [];
    const exec = async (_command, args) => {
      const key = args.join(" ");
      if (key.startsWith("root")) return { stdout: "/src\n", stderr: "" };
      lists.push(key);
      const gate = deferred();
      gates.push(gate);
      return gate.promise;
    };
    const deps = fakeDeps({ files: ["/usr/bin/ghq"], exec });
    const service = createGhqService(deps, { ghqTtlMs: 60_000, paseoTtlMs: 60_000 });
    const paseo = fakePaseo();

    const stale = service.listRepos(paseo, { ghqPath: "" });
    await until(() => lists.length === 1, "the first ghq list");
    service.invalidateAll();

    const fresh = service.listRepos(paseo, { ghqPath: "" });
    await until(() => lists.length === 2, "a second ghq list");
    gates[1].resolve({ stdout: "/src/github.com/o/new\n", stderr: "" });
    assert.deepEqual((await fresh).repos.map((entry) => entry.name), ["new"]);

    gates[0].resolve({ stdout: "/src/github.com/o/old\n", stderr: "" });
    assert.deepEqual((await stale).repos.map((entry) => entry.name), ["old"]);

    const cached = await service.listRepos(paseo, { ghqPath: "" });
    assert.deepEqual(cached.repos.map((entry) => entry.name), ["new"], "the stale scan did not overwrite the cache");
    assert.equal(lists.length, 2);
  });

  it("forceRefresh does not join a scan that started before it", async () => {
    const gates = [];
    let lists = 0;
    const exec = async (_command, args) => {
      if (args[0] === "root") return { stdout: "/src\n", stderr: "" };
      lists += 1;
      const gate = deferred();
      gates.push(gate);
      return gate.promise;
    };
    const service = createGhqService(fakeDeps({ files: ["/usr/bin/ghq"], exec }), { ghqTtlMs: 60_000 });
    const paseo = fakePaseo();
    const first = service.listRepos(paseo, { ghqPath: "" });
    await until(() => lists === 1, "the first ghq list");
    const forced = service.listRepos(paseo, { ghqPath: "", forceRefresh: true });
    await until(() => lists === 2, "a forced ghq list");
    gates[0].resolve({ stdout: "/src/github.com/o/old\n", stderr: "" });
    gates[1].resolve({ stdout: "/src/github.com/o/new\n", stderr: "" });
    await first;
    assert.deepEqual((await forced).repos.map((entry) => entry.name), ["new"]);
  });
});

// ---------------------------------------------------------------------------
// Server entry: workspace hooks invalidate the Paseo index.

describe("index.server", () => {
  const deps = createSystemDeps();
  const ghq = resolveGhqBinary("", deps).binary;

  it("registers workspace create and archive hooks that invalidate the index, and removes them", { skip: ghq ? false : "ghq is not installed" }, async () => {
    const { default: contribute } = await import("../index.server.ts");
    const { listGhqReposRpc } = await import("../shared/contracts.ts");
    const { mkdirSync } = await import("node:fs");
    const { execFileSync } = await import("node:child_process");

    // Point ghq at a throwaway root so the test reads nothing private.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "ghq-projects-entry-")));
    const repoDir = join(root, "github.com", "owner", "sample");
    mkdirSync(repoDir, { recursive: true });
    execFileSync("git", ["init", "-q", repoDir]);
    const previousRoot = process.env.GHQ_ROOT;
    process.env.GHQ_ROOT = root;

    const handlers = new Map();
    const hooks = new Map();
    const removed = [];
    const server = {
      registerSettings: () => ({
        read: async () => ({
          status: "ready",
          revision: "r1",
          values: { ghqPath: "", defaultIsolation: "worktree", showNewWorkspaceItem: true, newWorkspaceAction: "register" },
        }),
        subscribe: () => () => {},
      }),
      handle: (contract, handler) => handlers.set(contract.name, handler),
      addHook: (name, handler) => {
        hooks.set(name, handler);
        return () => removed.push(name);
      },
    };

    try {
      const dispose = contribute(server);
      assert.deepEqual([...hooks.keys()].sort(), ["workspace.archive.after", "workspace.create.after"]);

      const workspaces = [];
      const paseo = fakePaseo({ projects: [project("p-s", repoDir)], workspaces });
      const list = handlers.get(listGhqReposRpc.name);
      const count = (result) => {
        assert.equal(result.ok, true, result.error);
        return result.repos.find((entry) => entry.name === "sample").workspaceCount;
      };

      assert.equal(count(await list({}, { paseo })), 0);
      workspaces.push({ id: "w1", projectId: "p-s", workspaceDirectory: repoDir, archivingAt: null });
      assert.equal(count(await list({}, { paseo })), 0, "cached until something invalidates it");

      await hooks.get("workspace.create.after")({});
      assert.equal(count(await list({}, { paseo })), 1, "workspace.create.after invalidated the index");

      workspaces.length = 0;
      await hooks.get("workspace.archive.after")({});
      assert.equal(count(await list({}, { paseo })), 0, "workspace.archive.after invalidated the index");

      workspaces.push({ id: "w2", projectId: "p-s", workspaceDirectory: repoDir, archivingAt: null });
      assert.equal(count(await list({ refreshIndex: true }, { paseo })), 1, "refreshIndex through the RPC");

      await dispose();
      assert.deepEqual(removed.sort(), ["workspace.archive.after", "workspace.create.after"]);
    } finally {
      if (previousRoot === undefined) delete process.env.GHQ_ROOT;
      else process.env.GHQ_ROOT = previousRoot;
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("real ghq", () => {
  const deps = createSystemDeps();
  const ghq = resolveGhqBinary("", deps).binary;
  const base = realpathSync(mkdtempSync(join(tmpdir(), "ghq-projects-")));
  after(() => rmSync(base, { recursive: true, force: true }));

  it("scans a temporary ghq root through execCommand", { skip: ghq ? false : "ghq is not installed" }, async () => {
    const { mkdirSync } = await import("node:fs");
    const { execFileSync } = await import("node:child_process");
    const repoDir = join(base, "github.com", "owner", "sample");
    mkdirSync(repoDir, { recursive: true });
    execFileSync("git", ["init", "-q", repoDir]);
    const scoped = { ...deps, env: { ...deps.env, GHQ_ROOT: base } };
    const scan = await scanGhq(ghq, scoped);
    assert.equal(scan.ok, true, scan.error);
    assert.deepEqual(scan.roots, [base]);
    assert.deepEqual(
      scan.repos.map(({ relativePath, host, owner, name }) => ({ relativePath, host, owner, name })),
      [{ relativePath: "github.com/owner/sample", host: "github.com", owner: "owner", name: "sample" }],
    );
  });
});

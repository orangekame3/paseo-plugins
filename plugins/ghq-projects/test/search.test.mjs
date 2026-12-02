// Pure parsing and ranking of ghq repositories.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./ts-resolve.mjs";

const {
  filterAndRankRepos,
  parseGhqOutput,
  parseGhqRoots,
  repoDisplayName,
  scoreRepo,
  splitRelativePath,
  subsequenceScore,
  tokenizeQuery,
  toSlashPath,
} = await import("../shared/search.ts");

const ROOT = "/Users/me/src";

function repo(relativePath, extra = {}) {
  const parts = splitRelativePath(relativePath);
  return { fullPath: `${ROOT}/${relativePath}`, relativePath, root: ROOT, ...parts, ...extra };
}

describe("parseGhqRoots", () => {
  it("trims, drops blank lines and trailing separators, and dedupes", () => {
    assert.deepEqual(parseGhqRoots("/Users/me/src\n\n/Users/me/src/\r\n/opt/ghq  \n"), ["/Users/me/src", "/opt/ghq"]);
  });

  it("dedupes Windows roots case-insensitively and keeps native separators", () => {
    assert.deepEqual(parseGhqRoots("C:\\Users\\me\\ghq\r\nc:\\users\\me\\ghq\\\r\n"), ["C:\\Users\\me\\ghq"]);
  });

  it("returns nothing for empty output", () => {
    assert.deepEqual(parseGhqRoots(""), []);
  });
});

describe("splitRelativePath", () => {
  it("splits host/owner/name", () => {
    assert.deepEqual(splitRelativePath("github.com/owner/name"), { host: "github.com", owner: "owner", name: "name" });
  });

  it("keeps nested groups in owner", () => {
    assert.deepEqual(splitRelativePath("gitlab.com/group/sub/name"), {
      host: "gitlab.com",
      owner: "group/sub",
      name: "name",
    });
  });

  it("handles short paths", () => {
    assert.deepEqual(splitRelativePath("host/name"), { host: "host", owner: "", name: "name" });
    assert.deepEqual(splitRelativePath("name"), { host: "", owner: "", name: "name" });
    assert.deepEqual(splitRelativePath(""), { host: "", owner: "", name: "" });
  });
});

describe("parseGhqOutput", () => {
  it("parses POSIX paths against a root", () => {
    const repos = parseGhqOutput(
      "/Users/me/src/github.com/orangekame3/paseo-plugins\n/Users/me/src/github.com/getpaseo/paseo\n",
      ["/Users/me/src"],
    );
    assert.deepEqual(repos, [
      {
        fullPath: "/Users/me/src/github.com/orangekame3/paseo-plugins",
        relativePath: "github.com/orangekame3/paseo-plugins",
        root: "/Users/me/src",
        host: "github.com",
        owner: "orangekame3",
        name: "paseo-plugins",
      },
      {
        fullPath: "/Users/me/src/github.com/getpaseo/paseo",
        relativePath: "github.com/getpaseo/paseo",
        root: "/Users/me/src",
        host: "github.com",
        owner: "getpaseo",
        name: "paseo",
      },
    ]);
  });

  it("matches the longest root when roots nest", () => {
    const [parsed] = parseGhqOutput("/src/work/github.com/a/b\n", ["/src", "/src/work"]);
    assert.equal(parsed.root, "/src/work");
    assert.equal(parsed.relativePath, "github.com/a/b");
  });

  it("does not treat a sibling directory with the same prefix as inside the root", () => {
    const [parsed] = parseGhqOutput("/src-other/github.com/a/b\n", ["/src"]);
    assert.notEqual(parsed.root, "/src");
    assert.equal(parsed.relativePath, "github.com/a/b");
    assert.equal(parsed.root, "/src-other");
  });

  it("parses Windows paths with backslashes and case-insensitive roots", () => {
    const [parsed] = parseGhqOutput("C:\\Users\\Me\\ghq\\github.com\\owner\\Repo\r\n", ["c:\\users\\me\\ghq"]);
    assert.equal(parsed.fullPath, "C:\\Users\\Me\\ghq\\github.com\\owner\\Repo");
    assert.equal(parsed.relativePath, "github.com/owner/Repo");
    assert.equal(parsed.host, "github.com");
    assert.equal(parsed.owner, "owner");
    assert.equal(parsed.name, "Repo");
    assert.equal(parsed.root, "c:\\users\\me\\ghq");
  });

  it("parses Windows paths that use forward slashes", () => {
    const [parsed] = parseGhqOutput("C:/ghq/github.com/o/r\n", ["C:\\ghq"]);
    assert.equal(parsed.relativePath, "github.com/o/r");
    assert.equal(parsed.root, "C:\\ghq");
  });

  it("falls back to the last three segments when no root matches", () => {
    const [parsed] = parseGhqOutput("/elsewhere/deep/github.com/owner/name\n", ["/Users/me/src"]);
    assert.equal(parsed.relativePath, "github.com/owner/name");
    assert.equal(parsed.root, "/elsewhere/deep");
    assert.equal(parsed.name, "name");
    assert.equal(parsed.owner, "owner");
  });

  it("falls back without any roots, including on Windows", () => {
    const [posix] = parseGhqOutput("/a/b\n", []);
    assert.equal(posix.relativePath, "a/b");
    assert.equal(posix.root, "/");
    const [win] = parseGhqOutput("D:\\x\\github.com\\o\\r\n", []);
    assert.equal(win.relativePath, "github.com/o/r");
    assert.equal(win.root, "D:\\x");
  });

  it("dedupes repeated paths and ignores blank lines and trailing separators", () => {
    const repos = parseGhqOutput("/src/h/o/r/\n\n/src/h/o/r\n", ["/src"]);
    assert.equal(repos.length, 1);
    assert.equal(repos[0].fullPath, "/src/h/o/r");
  });

  it("returns nothing for empty output", () => {
    assert.deepEqual(parseGhqOutput("", ["/src"]), []);
  });
});

describe("toSlashPath", () => {
  it("normalizes separators and trailing slashes", () => {
    assert.equal(toSlashPath("C:\\a\\b\\"), "C:/a/b");
    assert.equal(toSlashPath("/"), "/");
    assert.equal(toSlashPath("C:\\"), "C:/");
  });
});

describe("tokenizeQuery", () => {
  it("lowercases and splits on whitespace", () => {
    assert.deepEqual(tokenizeQuery("  Paseo   PLUG\tins "), ["paseo", "plug", "ins"]);
    assert.deepEqual(tokenizeQuery("   "), []);
  });
});

describe("subsequenceScore", () => {
  it("prefers tighter matches", () => {
    const tight = subsequenceScore("paseo-plugins", "plg");
    const loose = subsequenceScore("p-l-x-x-x-x-g", "plg");
    assert.ok(tight !== null && loose !== null);
    assert.ok(tight > loose);
  });

  it("returns null when characters are out of order or missing", () => {
    assert.equal(subsequenceScore("abc", "cba"), null);
    assert.equal(subsequenceScore("abc", "abd"), null);
  });
});

describe("filterAndRankRepos", () => {
  const repos = [
    repo("github.com/orangekame3/paseo-plugins"),
    repo("github.com/getpaseo/paseo"),
    repo("github.com/orangekame3/dotfiles"),
    repo("github.com/someone/paseo-extra"),
    repo("gitlab.com/group/sub/tool"),
    repo("github.com/oqtopus-team/qdash"),
  ];
  const names = (list) => list.map((entry) => entry.relativePath);

  it("ranks an exact name above prefix and substring matches", () => {
    assert.deepEqual(names(filterAndRankRepos(repos, "paseo")), [
      "github.com/getpaseo/paseo",
      "github.com/someone/paseo-extra",
      "github.com/orangekame3/paseo-plugins",
    ]);
  });

  it("is case-insensitive", () => {
    assert.deepEqual(names(filterAndRankRepos(repos, "DOTFILES")), ["github.com/orangekame3/dotfiles"]);
  });

  it("requires every token to match somewhere", () => {
    assert.deepEqual(names(filterAndRankRepos(repos, "orangekame3 paseo")), ["github.com/orangekame3/paseo-plugins"]);
    assert.deepEqual(filterAndRankRepos(repos, "orangekame3 qdash"), []);
  });

  it("matches owner/name queries", () => {
    assert.deepEqual(names(filterAndRankRepos(repos, "getpaseo/paseo")), ["github.com/getpaseo/paseo"]);
    assert.deepEqual(names(filterAndRankRepos(repos, "group/sub/tool")), ["gitlab.com/group/sub/tool"]);
  });

  it("matches by host", () => {
    assert.deepEqual(names(filterAndRankRepos(repos, "gitlab")), ["gitlab.com/group/sub/tool"]);
  });

  it("matches fuzzy subsequences", () => {
    assert.deepEqual(names(filterAndRankRepos(repos, "dtfls")), ["github.com/orangekame3/dotfiles"]);
    assert.equal(names(filterAndRankRepos(repos, "pplg"))[0], "github.com/orangekame3/paseo-plugins");
  });

  it("ranks name matches above owner-only matches", () => {
    const list = [repo("github.com/tool/other"), repo("github.com/x/tool")];
    assert.deepEqual(names(filterAndRankRepos(list, "tool")), ["github.com/x/tool", "github.com/tool/other"]);
  });

  it("breaks ties with registered first, then shorter paths, then alphabetically", () => {
    const list = [
      repo("github.com/bbbb/app"),
      repo("github.com/aaaa/app"),
      repo("github.com/longer-owner/app"),
      repo("github.com/zz/app", { registered: true }),
    ];
    assert.deepEqual(names(filterAndRankRepos(list, "app")), [
      "github.com/zz/app",
      "github.com/aaaa/app",
      "github.com/bbbb/app",
      "github.com/longer-owner/app",
    ]);
  });

  it("is deterministic regardless of input order", () => {
    const shuffled = [...repos].reverse();
    assert.deepEqual(names(filterAndRankRepos(shuffled, "paseo")), names(filterAndRankRepos(repos, "paseo")));
    assert.deepEqual(names(filterAndRankRepos(shuffled, "")), names(filterAndRankRepos(repos, "")));
  });

  it("keeps every repository for an empty query, registered first then alphabetical", () => {
    const list = [repo("github.com/b/b"), repo("github.com/a/a"), repo("github.com/c/c", { registered: true })];
    assert.deepEqual(names(filterAndRankRepos(list, "  ")), ["github.com/c/c", "github.com/a/a", "github.com/b/b"]);
  });

  it("applies the limit", () => {
    assert.equal(filterAndRankRepos(repos, "", 2).length, 2);
    assert.equal(filterAndRankRepos(repos, "paseo", 1).length, 1);
    assert.equal(filterAndRankRepos(repos, "paseo", 0).length, 0);
  });

  it("does not mutate the input and keeps extra fields", () => {
    const list = [repo("github.com/b/b", { projectId: "p1" }), repo("github.com/a/a")];
    const copy = [...list];
    const result = filterAndRankRepos(list, "");
    assert.deepEqual(list, copy);
    assert.equal(result.find((entry) => entry.name === "b").projectId, "p1");
  });

  it("returns nothing when no repository matches", () => {
    assert.deepEqual(filterAndRankRepos(repos, "zzzzzz"), []);
  });
});

describe("scoreRepo", () => {
  it("boosts a multi-token query that spells owner/name", () => {
    const target = repo("github.com/getpaseo/paseo");
    const single = scoreRepo(target, ["getpaseo"]) + scoreRepo(target, ["paseo"]);
    assert.ok(scoreRepo(target, ["getpaseo", "paseo"]) > single);
  });
});

describe("repoDisplayName", () => {
  it("joins owner and name", () => {
    assert.equal(repoDisplayName({ owner: "o", name: "n" }), "o/n");
    assert.equal(repoDisplayName({ owner: "", name: "n" }), "n");
  });
});

describe("contracts and settings", async () => {
  const { listGhqReposRpc, registerGhqProjectRpc, searchGhqReposRpc } = await import("../shared/contracts.ts");
  const { DEFAULT_GHQ_SETTINGS, ghqSettings } = await import("../shared/settings.ts");

  it("uses RPC names the SDK accepts", () => {
    assert.deepEqual(
      [listGhqReposRpc.name, searchGhqReposRpc.name, registerGhqProjectRpc.name],
      ["ghq.list-repos", "ghq.search-repos", "ghq.register-project"],
    );
  });

  it("fills settings defaults from an empty document", () => {
    assert.deepEqual(ghqSettings.schema.parse({}), DEFAULT_GHQ_SETTINGS);
    assert.equal(ghqSettings.schema.safeParse({ defaultIsolation: "directory" }).success, false);
  });

  it("validates search input bounds", () => {
    assert.equal(searchGhqReposRpc.input.safeParse({ query: "x", limit: 0 }).success, false);
    assert.equal(searchGhqReposRpc.input.safeParse({ query: "x", limit: 200 }).success, true);
    assert.equal(registerGhqProjectRpc.input.safeParse({ path: "" }).success, false);
  });
});

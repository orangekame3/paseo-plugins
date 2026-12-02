// Pure parsing and ranking for ghq repositories. No Node or React imports: both runtimes use it.

export interface ParsedGhqRepo {
  fullPath: string;
  relativePath: string;
  host: string;
  owner: string;
  name: string;
  root: string;
}

/** Anything with the parsed fields, optionally with Paseo registration state. */
export type RankableRepo = ParsedGhqRepo & { registered?: boolean };

const WINDOWS_DRIVE = /^[a-zA-Z]:[\\/]/;
const UNC_PREFIX = /^\\\\/;

/** True for `C:\...`, `C:/...`, and `\\server\share` paths, which compare case-insensitively. */
export function isWindowsPath(value: string): boolean {
  return WINDOWS_DRIVE.test(value) || UNC_PREFIX.test(value);
}

/** `/` separators, no trailing separator (except for a bare root such as `/` or `C:/`). */
export function toSlashPath(value: string): string {
  let result = value.trim().replace(/\\/g, "/");
  while (result.length > 1 && result.endsWith("/") && !/^[a-zA-Z]:\/$/.test(result)) {
    result = result.slice(0, -1);
  }
  return result;
}

/** Strips trailing separators but keeps the platform's own separators. */
function trimTrailingSeparators(value: string): string {
  let result = value.trim();
  while (result.length > 1 && /[\\/]$/.test(result) && !/^[a-zA-Z]:[\\/]$/.test(result)) {
    result = result.slice(0, -1);
  }
  return result;
}

function comparablePath(value: string): string {
  const slash = toSlashPath(value);
  return isWindowsPath(value) ? slash.toLowerCase() : slash;
}

function splitLines(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** Parses `ghq root --all` (or `ghq root`) output into unique roots, in order. */
export function parseGhqRoots(stdout: string): string[] {
  const seen = new Set<string>();
  const roots: string[] = [];
  for (const line of splitLines(stdout)) {
    const root = trimTrailingSeparators(line);
    const key = comparablePath(root);
    if (seen.has(key)) continue;
    seen.add(key);
    roots.push(root);
  }
  return roots;
}

/** Splits `host/owner/.../name` into its parts. Nested groups stay in `owner`. */
export function splitRelativePath(relativePath: string): { host: string; owner: string; name: string } {
  const segments = relativePath.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0) return { host: "", owner: "", name: "" };
  if (segments.length === 1) return { host: "", owner: "", name: segments[0] };
  if (segments.length === 2) return { host: segments[0], owner: "", name: segments[1] };
  return {
    host: segments[0],
    owner: segments.slice(1, -1).join("/"),
    name: segments[segments.length - 1],
  };
}

/** Number of trailing segments kept as the relative path of a repository outside every root. */
const FALLBACK_SEGMENTS = 3;

/**
 * Parses `ghq list --full-path` output against the ghq roots. Each repository is matched with the
 * longest root that contains it. A path outside every root keeps its last three segments as the
 * relative path, and the rest becomes its root.
 */
export function parseGhqOutput(listStdout: string, roots: readonly string[]): ParsedGhqRepo[] {
  const preparedRoots = roots
    .map((root) => trimTrailingSeparators(root))
    .filter((root) => root.length > 0)
    .map((root) => ({ root, key: comparablePath(root) }))
    .sort((a, b) => b.key.length - a.key.length);

  const seen = new Set<string>();
  const repos: ParsedGhqRepo[] = [];
  for (const line of splitLines(listStdout)) {
    const fullPath = trimTrailingSeparators(line);
    const key = comparablePath(fullPath);
    if (seen.has(key)) continue;
    seen.add(key);

    const slashPath = toSlashPath(fullPath);
    let root: string | null = null;
    let relativePath = "";
    for (const candidate of preparedRoots) {
      const prefix = candidate.key.endsWith("/") ? candidate.key : `${candidate.key}/`;
      if (key.startsWith(prefix) && key.length > prefix.length) {
        root = candidate.root;
        relativePath = slashPath.slice(prefix.length);
        break;
      }
    }

    if (root === null) {
      const segments = slashPath.split("/").filter((segment) => segment.length > 0);
      const kept = segments.slice(-FALLBACK_SEGMENTS);
      relativePath = kept.join("/");
      const rootSlash = slashPath.slice(0, Math.max(0, slashPath.length - relativePath.length)).replace(/\/$/, "");
      root = rootSlash.length > 0 ? rootSlash : "/";
      // Keep Windows roots in their native form for display.
      if (fullPath.includes("\\")) root = root.replace(/\//g, "\\");
    }

    const parts = splitRelativePath(relativePath);
    repos.push({ fullPath, relativePath, root, ...parts });
  }
  return repos;
}

// ---------------------------------------------------------------------------
// Ranking

/** Splits a query into lowercase, whitespace-separated tokens. */
export function tokenizeQuery(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

/**
 * Scores `token` as an in-order subsequence of `text`. Tighter matches score higher; a match that
 * starts at a word boundary gets a bonus. Null when the characters do not all appear in order.
 */
export function subsequenceScore(text: string, token: string): number | null {
  if (token.length === 0) return 0;
  let position = 0;
  let first = -1;
  let last = -1;
  for (const char of token) {
    const found = text.indexOf(char, position);
    if (found < 0) return null;
    if (first < 0) first = found;
    last = found;
    position = found + 1;
  }
  const span = last - first + 1;
  const gaps = span - token.length;
  const boundary = first === 0 || /[-_./ ]/.test(text[first - 1] ?? "") ? 10 : 0;
  return Math.max(1, 50 - gaps * 2) + boundary;
}

function isWordStartMatch(text: string, token: string): boolean {
  let index = text.indexOf(token);
  while (index >= 0) {
    if (index === 0 || /[-_.]/.test(text[index - 1])) return true;
    index = text.indexOf(token, index + 1);
  }
  return false;
}

interface Haystack {
  name: string;
  owner: string;
  host: string;
  relativePath: string;
  ownerName: string;
}

function haystackOf(repo: RankableRepo): Haystack {
  const name = repo.name.toLowerCase();
  const owner = repo.owner.toLowerCase();
  return {
    name,
    owner,
    host: repo.host.toLowerCase(),
    relativePath: repo.relativePath.toLowerCase(),
    ownerName: owner ? `${owner}/${name}` : name,
  };
}

/** Score of one lowercase token against one repository, or null when it does not match. */
export function scoreToken(hay: Haystack, token: string): number | null {
  if (token.includes("/")) {
    if (hay.ownerName === token || hay.relativePath === token) return 900;
    if (hay.relativePath.endsWith(`/${token}`)) return 850;
    if (hay.ownerName.startsWith(token)) return 600;
    if (hay.relativePath.startsWith(token)) return 550;
    if (hay.relativePath.includes(token)) return 400;
    const fuzzy = subsequenceScore(hay.relativePath, token);
    return fuzzy === null ? null : fuzzy;
  }

  if (hay.name === token) return 1000;
  if (hay.name.startsWith(token)) return 700 + Math.round((token.length / hay.name.length) * 50);
  if (isWordStartMatch(hay.name, token)) return 550;
  if (hay.name.includes(token)) return 450;
  if (hay.owner === token) return 380;
  if (hay.owner.startsWith(token)) return 320;
  if (hay.owner.includes(token)) return 260;
  if (hay.host === token || hay.host.startsWith(token)) return 200;
  if (hay.relativePath.includes(token)) return 180;
  const nameFuzzy = subsequenceScore(hay.name, token);
  if (nameFuzzy !== null) return 100 + nameFuzzy;
  const pathFuzzy = subsequenceScore(hay.relativePath, token);
  return pathFuzzy === null ? null : pathFuzzy;
}

/** Total score for a query, or null when any token does not match. Every repo matches an empty query. */
export function scoreRepo(repo: RankableRepo, tokens: readonly string[]): number | null {
  if (tokens.length === 0) return 0;
  const hay = haystackOf(repo);
  let total = 0;
  for (const token of tokens) {
    const score = scoreToken(hay, token);
    if (score === null) return null;
    total += score;
  }
  // The whole query typed as `owner/name` or as the exact name outranks token-by-token matches.
  const joined = tokens.join(" ");
  if (tokens.length > 1 && (hay.name === joined || hay.ownerName === tokens.join("/"))) total += 500;
  return total;
}

/** Registered first, then shorter relative paths, then alphabetical. */
export function compareRepoTieBreak(a: RankableRepo, b: RankableRepo): number {
  const registered = Number(Boolean(b.registered)) - Number(Boolean(a.registered));
  if (registered !== 0) return registered;
  const length = a.relativePath.length - b.relativePath.length;
  if (length !== 0) return length;
  const alpha = a.relativePath.toLowerCase().localeCompare(b.relativePath.toLowerCase());
  if (alpha !== 0) return alpha;
  return a.fullPath.localeCompare(b.fullPath);
}

/** Registered first, then alphabetical by relative path. Used when the query is empty. */
export function compareRepoBrowse(a: RankableRepo, b: RankableRepo): number {
  const registered = Number(Boolean(b.registered)) - Number(Boolean(a.registered));
  if (registered !== 0) return registered;
  const alpha = a.relativePath.toLowerCase().localeCompare(b.relativePath.toLowerCase());
  if (alpha !== 0) return alpha;
  return a.fullPath.localeCompare(b.fullPath);
}

/**
 * Filters repositories to those matching every whitespace-separated token of `query`
 * (case-insensitive, across name, owner, host, and relative path) and ranks them best first.
 * An empty query keeps every repository, registered ones first. `limit` caps the result.
 */
export function filterAndRankRepos<Repo extends RankableRepo>(
  repos: readonly Repo[],
  query: string,
  limit?: number,
): Repo[] {
  const tokens = tokenizeQuery(query);
  let result: Repo[];
  if (tokens.length === 0) {
    result = [...repos].sort(compareRepoBrowse);
  } else {
    const scored: { repo: Repo; score: number }[] = [];
    for (const repo of repos) {
      const score = scoreRepo(repo, tokens);
      if (score !== null) scored.push({ repo, score });
    }
    scored.sort((a, b) => b.score - a.score || compareRepoTieBreak(a.repo, b.repo));
    result = scored.map((entry) => entry.repo);
  }
  if (limit !== undefined && Number.isFinite(limit) && limit >= 0) {
    result = result.slice(0, Math.floor(limit));
  }
  return result;
}

/** `owner/name`, or just `name` when the owner is unknown. */
export function repoDisplayName(repo: Pick<ParsedGhqRepo, "owner" | "name">): string {
  return repo.owner ? `${repo.owner}/${repo.name}` : repo.name;
}

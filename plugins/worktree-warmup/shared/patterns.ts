// Pure pattern validation and glob matching for copy and exclude patterns.
// No Node, React Native, or relative imports so the daemon, client, and tests can all load it.

/** Most patterns accepted in one list, matching the settings schema. */
export const MAX_PATTERNS = 50;
/** Longest single pattern, matching the settings schema. */
export const MAX_PATTERN_CHARS = 200;

export type PatternValidation =
  | { ok: true; segments: string[]; hasWildcard: boolean }
  | { ok: false; error: string };

/**
 * Checks that `pattern` is a safe path relative to a checkout root.
 *
 * Accepted: plain relative paths such as `.env` or `apps/web/.env.local`, and `*` wildcards in the
 * last segment only, such as `.env.*` or `config/*.local.json`. A leading `./` is ignored.
 *
 * Rejected: empty patterns, absolute paths, home paths, `..` segments, any `.git` segment, null
 * bytes, backslashes, empty segments, recursive `**` wildcards, and wildcards outside the last segment.
 */
export function validatePattern(pattern: string): PatternValidation {
  if (typeof pattern !== "string" || pattern.length === 0) return { ok: false, error: "Pattern is empty" };
  if (pattern.trim() !== pattern) return { ok: false, error: "Pattern has leading or trailing spaces" };
  if (pattern.length > MAX_PATTERN_CHARS) {
    return { ok: false, error: `Pattern is longer than ${MAX_PATTERN_CHARS} characters` };
  }
  if (pattern.includes("\u0000")) return { ok: false, error: "Pattern contains a null byte" };
  if (pattern.includes("\\")) return { ok: false, error: "Backslashes are not allowed. Use forward slashes." };
  if (pattern.startsWith("/") || /^[A-Za-z]:/.test(pattern)) {
    return { ok: false, error: "Absolute paths are not allowed" };
  }
  if (pattern.startsWith("~")) return { ok: false, error: "Home directory paths are not allowed" };

  const raw = pattern.split("/");
  // A trailing slash leaves an empty segment and is rejected: a pattern names files, not directories.
  const segments: string[] = [];
  for (let index = 0; index < raw.length; index++) {
    const segment = raw[index];
    if (segment === "") return { ok: false, error: "Pattern contains an empty path segment" };
    if (segment === ".") {
      // `./.env` is the same as `.env`; a bare `.` names the root directory itself.
      continue;
    }
    if (segment === "..") return { ok: false, error: "Parent directory segments (..) are not allowed" };
    if (segment.toLowerCase() === ".git") return { ok: false, error: "Paths inside .git are not allowed" };
    if (segment.includes("**")) return { ok: false, error: "Recursive wildcards (**) are not supported" };
    segments.push(segment);
  }
  if (segments.length === 0) return { ok: false, error: "Pattern does not name a file" };

  const wildcardIndex = segments.findIndex((segment) => segment.includes("*"));
  if (wildcardIndex >= 0 && wildcardIndex !== segments.length - 1) {
    return { ok: false, error: "Only the last path segment may contain wildcards" };
  }
  return { ok: true, segments, hasWildcard: wildcardIndex >= 0 };
}

/**
 * Matches one path segment against a glob segment where `*` matches any run of characters,
 * including none. Every other character matches itself. Linear time, no regular expressions.
 */
export function matchSegment(glob: string, name: string): boolean {
  let g = 0;
  let n = 0;
  let starG = -1;
  let starN = 0;
  while (n < name.length) {
    if (g < glob.length && glob[g] === "*") {
      starG = g++;
      starN = n;
    } else if (g < glob.length && glob[g] === name[n]) {
      g++;
      n++;
    } else if (starG >= 0) {
      g = starG + 1;
      n = ++starN;
    } else {
      return false;
    }
  }
  while (g < glob.length && glob[g] === "*") g++;
  return g === glob.length;
}

/** Splits a relative path on `/`, dropping empty and `.` segments. */
export function splitRelativePath(path: string): string[] {
  return path.split("/").filter((segment) => segment !== "" && segment !== ".");
}

/** Segment-aware match: same depth, and every segment matches. `*` never crosses a `/`. */
export function matchPath(patternSegments: readonly string[], pathSegments: readonly string[]): boolean {
  if (patternSegments.length !== pathSegments.length) return false;
  for (let index = 0; index < patternSegments.length; index++) {
    if (!matchSegment(patternSegments[index], pathSegments[index])) return false;
  }
  return true;
}

/**
 * True when `relativePath` is excluded. Patterns with a `/` match the full path from the root.
 * Patterns without one match the file name at any depth, so `.env.example` also excludes
 * `apps/web/.env.example`. Invalid exclude patterns are ignored.
 */
export function isExcluded(relativePath: string, excludePatterns: readonly string[]): boolean {
  const pathSegments = splitRelativePath(relativePath);
  if (pathSegments.length === 0) return false;
  const name = pathSegments[pathSegments.length - 1];
  for (const pattern of excludePatterns) {
    const validation = validatePattern(pattern);
    if (!validation.ok) continue;
    if (validation.segments.length === 1) {
      if (matchSegment(validation.segments[0], name)) return true;
    } else if (matchPath(validation.segments, pathSegments)) {
      return true;
    }
  }
  return false;
}

/** Parses newline-separated patterns from a text field: trims lines, drops blanks, `#` comments, and duplicates. */
export function parsePatternList(text: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/** One pattern per line, for a multiline text field. */
export function serializePatternList(patterns: readonly string[]): string {
  return patterns.join("\n");
}

export interface PatternListProblem {
  pattern: string;
  error: string;
}

/** Validates a whole list, including the list length. Returns every problem found. */
export function validatePatternList(patterns: readonly string[]): PatternListProblem[] {
  const problems: PatternListProblem[] = [];
  if (patterns.length > MAX_PATTERNS) {
    problems.push({ pattern: "", error: `At most ${MAX_PATTERNS} patterns are allowed` });
  }
  for (const pattern of patterns) {
    const validation = validatePattern(pattern);
    if (!validation.ok) problems.push({ pattern, error: validation.error });
  }
  return problems;
}

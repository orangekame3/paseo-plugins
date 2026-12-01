// Branch pattern matching and base ref parsing. Pure, so tests can load it directly.

/** Splits a newline or comma separated pattern list, dropping blanks and duplicates. */
export function parseBranchPatterns(text: string): string[] {
  const seen = new Set<string>();
  for (const part of text.split(/[\n,]/)) {
    const pattern = part.trim();
    if (pattern) seen.add(pattern);
  }
  return [...seen];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

/** `*` matches within one path segment, `**` matches across segments. */
export function patternToRegExp(pattern: string): RegExp {
  let source = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        source += ".*";
        i += 1;
      } else {
        source += "[^/]*";
      }
    } else {
      source += escapeRegExp(char);
    }
  }
  return new RegExp(`^${source}$`);
}

/** True when `branch` matches any pattern. No patterns matches every branch. */
export function matchesBranchPatterns(branch: string, patterns: readonly string[]): boolean {
  if (patterns.length === 0) return true;
  return patterns.some((pattern) => patternToRegExp(pattern).test(branch));
}

export type ParsedBaseRef =
  | { kind: "local"; branch: string }
  | { kind: "remote"; remote: string; branch: string };

/**
 * Reads a worktree base ref. `refs/heads/x` and `x` are local branches; `refs/remotes/o/x` and
 * `o/x` (for a configured remote `o`) are remote-tracking refs. `localExists` breaks the tie when
 * a local branch is literally named like `origin/x`.
 */
export function parseBaseRef(
  baseRef: string,
  remotes: readonly string[],
  localExists: (name: string) => boolean = () => false,
): ParsedBaseRef {
  const ref = baseRef.trim();
  if (ref.startsWith("refs/heads/")) return { kind: "local", branch: ref.slice("refs/heads/".length) };
  const byLength = [...remotes].sort((a, b) => b.length - a.length);
  if (ref.startsWith("refs/remotes/")) {
    const rest = ref.slice("refs/remotes/".length);
    const remote = byLength.find((name) => rest.startsWith(`${name}/`));
    if (remote) return { kind: "remote", remote, branch: rest.slice(remote.length + 1) };
    const slash = rest.indexOf("/");
    if (slash > 0) return { kind: "remote", remote: rest.slice(0, slash), branch: rest.slice(slash + 1) };
  }
  if (!localExists(ref)) {
    const remote = byLength.find((name) => ref.startsWith(`${name}/`) && ref.length > name.length + 1);
    if (remote) return { kind: "remote", remote, branch: ref.slice(remote.length + 1) };
  }
  return { kind: "local", branch: ref };
}

/** Refuses names git would read as options or that carry whitespace or control characters. */
export function isSafeRefName(name: string): boolean {
  return name.length > 0 && name.length <= 255 && !name.startsWith("-") && !/[\s\x00-\x1f\x7f~^:?*[\\]/.test(name);
}

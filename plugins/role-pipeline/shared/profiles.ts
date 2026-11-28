// Maps pipeline roles to the host's Agent Profiles. Pure: no models or providers are hardcoded,
// everything comes from `daemon.agentProfiles`.
// Keep this module free of relative runtime imports: tests load it directly with Node.
import type { PaseoAgentConfig } from "@getpaseo/client";
import type { PipelineRole } from "./contracts";

/** The fields of an Agent Profile this plugin reads. Unknown extra fields are ignored. */
export interface AgentProfileLike {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly model?: string | null;
  readonly modeId?: string | null;
  readonly thinkingOptionId?: string | null;
  readonly options?: Record<string, unknown> | null;
  readonly notes?: string | null;
}

export interface RoleProfileSettings {
  readonly implementerProfileId: string | null;
  readonly reviewerProfileId: string | null;
  readonly gitOpsProfileId: string | null;
}

export const PIPELINE_ROLES: readonly PipelineRole[] = ["implementer", "reviewer", "gitOps"];

export const ROLE_LABELS: Record<PipelineRole, string> = {
  implementer: "Implementer",
  reviewer: "Reviewer & QA",
  gitOps: "Git Ops",
};

/** Keywords per role, strongest first. Matched as whole words or phrases after normalization. */
export const ROLE_KEYWORDS: Record<PipelineRole, readonly string[]> = {
  implementer: ["implementer", "implement", "coder", "builder", "dev"],
  reviewer: ["reviewer", "review", "qa", "verifier", "audit"],
  gitOps: ["git ops", "gitops", "release"],
};

const SETTINGS_KEYS: Record<PipelineRole, keyof RoleProfileSettings> = {
  implementer: "implementerProfileId",
  reviewer: "reviewerProfileId",
  gitOps: "gitOpsProfileId",
};

export type RoleResolution =
  | {
      ok: true;
      role: PipelineRole;
      profile: AgentProfileLike;
      /** "configured" when the settings named the profile, "auto" when it was matched by keywords. */
      source: "configured" | "auto";
      config: PaseoAgentConfig;
    }
  | { ok: false; role: PipelineRole; error: string };

/** Lowercases and turns every run of non-alphanumeric characters into one space. */
export function normalizeForMatch(text: string | null | undefined): string {
  if (!text) return "";
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** True when `keyword` (already normalized) appears in `normalized` as whole words. */
function containsPhrase(normalized: string, keyword: string): boolean {
  if (!normalized || !keyword) return false;
  return ` ${normalized} `.includes(` ${keyword} `);
}

/** Index of the strongest keyword of `role` found in `text`, or -1. */
function keywordRank(role: PipelineRole, text: string | null | undefined): number {
  const normalized = normalizeForMatch(text);
  const keywords = ROLE_KEYWORDS[role];
  for (let index = 0; index < keywords.length; index++) {
    if (containsPhrase(normalized, normalizeForMatch(keywords[index]))) return index;
  }
  return -1;
}

/** Best keyword rank across the profile's id and name. Lower is stronger, -1 is no match. */
function identityRank(role: PipelineRole, profile: AgentProfileLike): number {
  const ranks = [keywordRank(role, profile.id), keywordRank(role, profile.name)].filter((rank) => rank >= 0);
  return ranks.length > 0 ? Math.min(...ranks) : -1;
}

/** The role a profile's id and name point to most strongly, null when none or a tie. */
export function primaryIdentityRole(profile: AgentProfileLike): PipelineRole | null {
  let best: { role: PipelineRole; rank: number } | null = null;
  let tied = false;
  for (const role of PIPELINE_ROLES) {
    const rank = identityRank(role, profile);
    if (rank < 0) continue;
    if (!best || rank < best.rank) {
      best = { role, rank };
      tied = false;
    } else if (rank === best.rank) {
      tied = true;
    }
  }
  return best && !tied ? best.role : null;
}

export type AutoMatch =
  | { kind: "match"; profile: AgentProfileLike }
  /** Only profiles whose id or name point more strongly to another role, or equally to several. */
  | { kind: "ambiguous"; profiles: readonly AgentProfileLike[] }
  | { kind: "none" };

function strongest(candidates: readonly { profile: AgentProfileLike; rank: number }[]): AgentProfileLike | null {
  let best: { profile: AgentProfileLike; rank: number } | null = null;
  for (const candidate of candidates) if (!best || candidate.rank < best.rank) best = candidate;
  return best?.profile ?? null;
}

/**
 * Picks a profile for `role` by keywords, deterministically:
 * 1. Profiles whose id or name match only this role.
 * 2. Profiles whose id or name match several roles but this one most strongly ("Dev reviewer" is a
 *    reviewer, because "reviewer" is a stronger keyword than "dev").
 * 3. When the only id or name matches point more strongly to another role (or tie), the result is
 *    ambiguous: the same profile is never silently given to two roles.
 * 4. Notes, skipping any profile whose id or name match a role.
 * Ties keep the host's profile order.
 */
export function autoMatchRole(role: PipelineRole, profiles: readonly AgentProfileLike[]): AutoMatch {
  const exclusive: { profile: AgentProfileLike; rank: number }[] = [];
  const primary: { profile: AgentProfileLike; rank: number }[] = [];
  const contested: AgentProfileLike[] = [];
  for (const profile of profiles) {
    const rank = identityRank(role, profile);
    if (rank < 0) continue;
    const others = PIPELINE_ROLES.filter((other) => other !== role && identityRank(other, profile) >= 0);
    if (others.length === 0) exclusive.push({ profile, rank });
    else if (primaryIdentityRole(profile) === role) primary.push({ profile, rank });
    else contested.push(profile);
  }
  const picked = strongest(exclusive) ?? strongest(primary);
  if (picked) return { kind: "match", profile: picked };
  if (contested.length > 0) return { kind: "ambiguous", profiles: contested };

  const byNotes: { profile: AgentProfileLike; rank: number }[] = [];
  for (const profile of profiles) {
    if (PIPELINE_ROLES.some((any) => identityRank(any, profile) >= 0)) continue;
    const rank = keywordRank(role, profile.notes);
    if (rank >= 0) byNotes.push({ profile, rank });
  }
  const fromNotes = strongest(byNotes);
  return fromNotes ? { kind: "match", profile: fromNotes } : { kind: "none" };
}

/** The auto-detected profile for `role`, or null when none matches unambiguously. */
export function autoMatchProfile(role: PipelineRole, profiles: readonly AgentProfileLike[]): AgentProfileLike | null {
  const match = autoMatchRole(role, profiles);
  return match.kind === "match" ? match.profile : null;
}

/** Copies a profile into an agent config. Nothing is added that the profile does not hold. */
export function profileToAgentConfig(profile: AgentProfileLike): PaseoAgentConfig {
  const config: PaseoAgentConfig = {
    provider: profile.model ? `${profile.provider}/${profile.model}` : profile.provider,
  };
  if (profile.modeId) config.modeId = profile.modeId;
  if (profile.thinkingOptionId) config.thinkingOptionId = profile.thinkingOptionId;
  if (profile.options) config.options = profile.options;
  return config;
}

export function configuredProfileId(role: PipelineRole, settings: RoleProfileSettings): string | null {
  const value = settings[SETTINGS_KEYS[role]];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Resolves `role`. An explicit profile id that no longer exists is an error: the pipeline never
 * swaps in an unrelated profile behind the user's back.
 */
export function resolveRoleProfile(
  role: PipelineRole,
  profiles: readonly AgentProfileLike[] | null | undefined,
  settings: RoleProfileSettings,
): RoleResolution {
  const list = profiles ?? [];
  const label = ROLE_LABELS[role];
  const explicitId = configuredProfileId(role, settings);
  if (explicitId) {
    const profile = list.find((candidate) => candidate.id === explicitId);
    if (!profile) {
      return {
        ok: false,
        role,
        error: `The ${label} profile "${explicitId}" is not in this host's Agent Profiles. Choose another profile or Auto-detect in Role Pipeline settings.`,
      };
    }
    if (!profile.provider) {
      return { ok: false, role, error: `The ${label} profile "${profile.name}" has no provider.` };
    }
    return { ok: true, role, profile, source: "configured", config: profileToAgentConfig(profile) };
  }

  if (list.length === 0) {
    return {
      ok: false,
      role,
      error: `No Agent Profiles are configured on this host. Add one for ${label} in Settings, Agent Profiles.`,
    };
  }
  const match = autoMatchRole(role, list);
  if (match.kind === "ambiguous") {
    const names = match.profiles.map((profile) => `"${profile.name}"`).join(", ");
    return {
      ok: false,
      role,
      error: `Auto-detect cannot pick a ${label} profile: ${names} also ${match.profiles.length === 1 ? "matches" : "match"} another role. Choose the ${label} profile in Role Pipeline settings.`,
    };
  }
  const matched = match.kind === "match" ? match.profile : null;
  if (!matched) {
    const keywords = ROLE_KEYWORDS[role].join(", ");
    return {
      ok: false,
      role,
      error: `No Agent Profile matches the ${label} role. Name a profile with one of: ${keywords}, or choose one in Role Pipeline settings.`,
    };
  }
  if (!matched.provider) {
    return { ok: false, role, error: `The ${label} profile "${matched.name}" has no provider.` };
  }
  return { ok: true, role, profile: matched, source: "auto", config: profileToAgentConfig(matched) };
}

export function resolveAllRoles(
  profiles: readonly AgentProfileLike[] | null | undefined,
  settings: RoleProfileSettings,
): Record<PipelineRole, RoleResolution> {
  return {
    implementer: resolveRoleProfile("implementer", profiles, settings),
    reviewer: resolveRoleProfile("reviewer", profiles, settings),
    gitOps: resolveRoleProfile("gitOps", profiles, settings),
  };
}

/** One line such as "Implementer (Opus) · claude/opus" for settings and errors. */
export function describeProfile(profile: AgentProfileLike): string {
  const provider = profile.model ? `${profile.provider}/${profile.model}` : profile.provider;
  return `${profile.name} · ${provider}`;
}

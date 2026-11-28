// Pure helpers shared by client code and unit tests.
// Keep this module free of imports so it runs under Node's type stripping as-is.

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** Shape of one entry in the host config's `agentProfiles` list. */
export interface AgentProfileLike {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly model?: string;
  readonly modeId?: string;
  readonly thinkingOptionId?: string;
  readonly featureValues?: Readonly<Record<string, unknown>>;
  readonly options?: Readonly<Record<string, unknown>>;
  readonly notes?: string;
}

/** The subset of a composer's agent state the helpers compare against. */
export interface ComposerAgentLike {
  readonly provider: string | null;
  readonly model: string | null;
  readonly mode: string | null;
  readonly thinking: string | null;
  readonly options: Readonly<Record<string, JsonValue>>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Returns the value as JSON when it can be represented losslessly, else `undefined`. */
export function toJsonValue(value: unknown): JsonValue | undefined {
  if (value === null) return null;
  switch (typeof value) {
    case "boolean":
    case "string":
      return value;
    case "number":
      return Number.isFinite(value) ? value : undefined;
    case "object": {
      if (Array.isArray(value)) {
        const items: JsonValue[] = [];
        for (const item of value) {
          const json = toJsonValue(item);
          if (json === undefined) return undefined;
          items.push(json);
        }
        return items;
      }
      if (!isPlainObject(value)) return undefined;
      const out: { [key: string]: JsonValue } = {};
      for (const [key, item] of Object.entries(value)) {
        const json = toJsonValue(item);
        if (json !== undefined) out[key] = json;
      }
      return out;
    }
    default:
      return undefined;
  }
}

/**
 * Merges a profile's `options` and `featureValues` into one composer options patch.
 * `featureValues` wins on key conflicts. Values that are not JSON compatible are dropped.
 */
export function extractProfileOptions(profile: AgentProfileLike): Record<string, JsonValue> {
  const merged: Record<string, JsonValue> = {};
  for (const source of [profile.options, profile.featureValues]) {
    if (!source || !isPlainObject(source)) continue;
    for (const [key, value] of Object.entries(source)) {
      const json = toJsonValue(value);
      if (json !== undefined) merged[key] = json;
    }
  }
  return merged;
}

/** Structural equality for JSON values; object key order does not matter. */
export function jsonEquals(left: JsonValue | undefined, right: JsonValue | undefined): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined || left === null || right === null) return false;
  if (typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, index) => jsonEquals(item, right[index]));
  }
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every(
    (key) => Object.prototype.hasOwnProperty.call(right, key) && jsonEquals(left[key], right[key]),
  );
}

/**
 * True when the composer's options satisfy one profile option.
 * A `null` profile value asks `setOptions` to remove the agent's own value. The composer's options
 * include provider defaults, so a removed key may read back as a default instead of disappearing.
 * Removal cannot be verified from the composer, so `null` never counts as a mismatch.
 */
export function optionValueSatisfied(expected: JsonValue, actual: JsonValue | undefined): boolean {
  if (expected === null) return true;
  return jsonEquals(actual, expected);
}

/** True when every option in `expected` is satisfied by `actual`. */
export function optionsSatisfied(
  expected: Readonly<Record<string, JsonValue>>,
  actual: Readonly<Record<string, JsonValue>>,
): boolean {
  return Object.entries(expected).every(([key, value]) => optionValueSatisfied(value, actual[key]));
}

/**
 * True when sending `expected` would change something. Unlike `optionsSatisfied`, a `null`
 * removal is needed while the key is present with a non-null value.
 */
export function optionsPatchNeeded(
  expected: Readonly<Record<string, JsonValue>>,
  actual: Readonly<Record<string, JsonValue>>,
): boolean {
  return Object.entries(expected).some(([key, value]) => {
    if (value === null) return Object.prototype.hasOwnProperty.call(actual, key) && actual[key] !== null;
    return !jsonEquals(actual[key], value);
  });
}

/**
 * True when an automatic apply still has work to do. Stricter than `profileMatchesComposer`
 * (which drives the switcher's display): a configured `null` removal whose key currently holds a
 * value counts as work.
 */
export function profileNeedsApply(profile: AgentProfileLike, agent: ComposerAgentLike): boolean {
  if (!profileMatchesComposer(profile, agent)) return true;
  return optionsPatchNeeded(extractProfileOptions(profile), agent.options);
}

/** True when the composer has loaded its provider; before that Paseo is still initializing it. */
export function isHydrated(agent: ComposerAgentLike): boolean {
  return agent.provider !== null;
}

/**
 * True when the composer already runs with everything the profile configures.
 * Fields the profile leaves unset are ignored.
 */
export function profileMatchesComposer(profile: AgentProfileLike, agent: ComposerAgentLike): boolean {
  if (agent.provider !== profile.provider) return false;
  if (profile.model && agent.model !== profile.model) return false;
  if (profile.modeId && agent.mode !== profile.modeId) return false;
  if (profile.thinkingOptionId && agent.thinking !== profile.thinkingOptionId) return false;
  return optionsSatisfied(extractProfileOptions(profile), agent.options);
}

/** JSON with object keys sorted at every level, so equal values give equal strings. */
export function stableStringify(value: JsonValue | undefined): string {
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

/** Deterministic string for every composer field a profile can change, options included. */
export function snapshotAgent(agent: ComposerAgentLike): string {
  return stableStringify([
    agent.provider,
    agent.model,
    agent.mode,
    agent.thinking,
    toJsonValue(agent.options) ?? {},
  ]);
}

/** ID of the first profile the composer matches, or `""` when none does. */
export function findMatchingProfileId(
  profiles: readonly AgentProfileLike[],
  agent: ComposerAgentLike,
): string {
  return profiles.find((profile) => profileMatchesComposer(profile, agent))?.id ?? "";
}

/** The profile with the given ID, or `null` when the ID is unset or no longer exists. */
export function findProfile(
  profiles: readonly AgentProfileLike[],
  id: string | null | undefined,
): AgentProfileLike | null {
  if (!id) return null;
  return profiles.find((profile) => profile.id === id) ?? null;
}

/** Short `provider/model` label for a profile. */
export function describeProfile(profile: AgentProfileLike): string {
  return profile.model ? `${profile.provider}/${profile.model}` : profile.provider;
}

/** Select value for "no default profile". Profile values always carry a prefix, so none collide. */
export const NO_PROFILE_CHOICE = "none";
const PROFILE_CHOICE_PREFIX = "profile:";

/** Encodes a profile ID, or `null` for none, as a settings select value. */
export function encodeProfileChoice(id: string | null): string {
  return id === null ? NO_PROFILE_CHOICE : PROFILE_CHOICE_PREFIX + id;
}

/** Inverse of `encodeProfileChoice`. Unknown values decode to `null`. */
export function decodeProfileChoice(value: string): string | null {
  return value.startsWith(PROFILE_CHOICE_PREFIX) ? value.slice(PROFILE_CHOICE_PREFIX.length) : null;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "Unknown error";
}

/** The composer commands `applyProfileToComposer` uses; `PluginComposer` satisfies it. */
export interface ComposerLike {
  readonly agent: ComposerAgentLike;
  setProvider(provider: string): Promise<void>;
  setModel(modelId: string): Promise<void>;
  setMode(modeId: string): Promise<void>;
  setThinking(thinkingOptionId: string): Promise<void>;
  setOptions(patch: Record<string, JsonValue>): Promise<void>;
}

export interface ApplyProfileOptions {
  /**
   * The user picked the profile explicitly. A failed provider switch rejects so Paseo can report
   * it; automatic applies only log.
   */
  readonly explicit?: boolean;
  /** Returns the composer as it is now. Defaults to the composer passed in. */
  readonly getComposer?: () => ComposerLike;
  /**
   * Checked before every setter call. Return true once the apply is superseded, the item
   * unmounted, or the project changed, so no further setter reaches a different composer.
   */
  readonly isCancelled?: () => boolean;
  /**
   * Awaited after every setter, before the composer is checked. `settled` is true once the
   * composer shows the step's result. The client waits for a render commit that satisfies it, or a
   * short timeout, so the check reads committed state. Defaults to resolving immediately.
   */
  readonly afterStep?: (settled: () => boolean) => Promise<void>;
  /** What the target provider resets fields to on a switch, when known. */
  readonly providerDefaults?: ProviderDefaults;
  /**
   * The provider snapshot could not be read, so reset values are unknown. A provider switch may
   * then leave any model, mode or thinking value, and a model change any thinking value; the
   * provider itself must still match and every other check still applies.
   */
  readonly providerDefaultsUnavailable?: boolean;
}

/** Values a provider switch or model change may legitimately leave behind. */
export interface ProviderDefaults {
  readonly model?: string | null;
  readonly mode?: string | null;
  readonly thinking?: string | null;
  /** Default thinking option per model ID, which a model change may select. */
  readonly thinkingByModel?: Readonly<Record<string, string | null>>;
  /** Options after a switch. When omitted, options are not checked across a provider switch. */
  readonly options?: Readonly<Record<string, JsonValue>>;
}

/**
 * `completed`: every step ran (refused optional fields are in `warnings`).
 * `cancelled`: `isCancelled` stopped the apply.
 * `user-edited`: a field we already set was changed by someone else mid-apply, so we stopped.
 * `provider-failed`: the provider switch was refused on an automatic apply.
 */
export type ApplyOutcome = "completed" | "cancelled" | "user-edited" | "provider-failed";

export interface ApplyProfileResult {
  readonly outcome: ApplyOutcome;
  /** True only when `outcome` is `completed`. */
  readonly applied: boolean;
  readonly warnings: readonly string[];
}

type Field = "provider" | "model" | "mode" | "thinking" | "options";
type FieldValues = Record<Field, string | null>;

function readFields(agent: ComposerAgentLike): FieldValues {
  return {
    provider: agent.provider,
    model: agent.model,
    mode: agent.mode,
    thinking: agent.thinking,
    options: stableStringify(toJsonValue(agent.options) ?? {}),
  };
}

const FIELDS: readonly Field[] = ["provider", "model", "mode", "thinking", "options"];

/**
 * True when every field is unchanged since `before`, or changed to a value `allowed` accepts.
 * Any other change was made by someone else while the setter was awaiting.
 */
function fieldsIntact(
  before: FieldValues,
  after: FieldValues,
  allowed: Partial<Record<Field, (value: string | null) => boolean>>,
): boolean {
  return FIELDS.every((field) => after[field] === before[field] || (allowed[field]?.(after[field]) ?? false));
}

const oneOf =
  (...values: (string | null | undefined)[]) =>
  (value: string | null) =>
    values.some((candidate) => candidate !== undefined && candidate === value);

/**
 * Applies a profile to a composer one field at a time. Optional fields the provider refuses are
 * skipped with a warning so the remaining compatible fields still apply.
 *
 * Every setter is followed by `afterStep` and an integrity check of the whole composer: the field
 * just set must hold the target value and every other field must be unchanged, apart from the
 * resets a provider switch or model change is known to make. Anything else means the user changed
 * the composer mid-apply, and the apply stops with `user-edited` without calling further setters.
 */
export async function applyProfileToComposer(
  composer: ComposerLike,
  profile: AgentProfileLike,
  options: ApplyProfileOptions = {},
): Promise<ApplyProfileResult> {
  const current = options.getComposer ?? (() => composer);
  const cancelled = options.isCancelled ?? (() => false);
  const afterStep = options.afterStep ?? (async () => {});
  const defaults = options.providerDefaults ?? {};
  const anyReset = options.providerDefaultsUnavailable ? () => true : null;
  const warnings: string[] = [];
  const done = (outcome: ApplyOutcome): ApplyProfileResult => ({
    outcome,
    applied: outcome === "completed",
    warnings,
  });

  const warn = (step: string, error: unknown) => {
    const message = `[default-profile] Could not apply ${step} from profile "${profile.name}": ${errorMessage(error)}`;
    warnings.push(message);
    console.warn(message);
  };

  if (cancelled()) return done("cancelled");

  const { model, modeId, thinkingOptionId } = profile;
  const merged = extractProfileOptions(profile);

  // Switching provider resets model, mode and thinking, so every later field must be set again.
  const providerChanged = current().agent.provider !== profile.provider;
  if (providerChanged) {
    const before = readFields(current().agent);
    try {
      await current().setProvider(profile.provider);
    } catch (error) {
      if (cancelled()) return done("cancelled");
      if (options.explicit) throw error;
      warn("provider", error);
      return done("provider-failed");
    }
    await afterStep(() => current().agent.provider === profile.provider);
    if (cancelled()) return done("cancelled");
    const after = readFields(current().agent);
    const intact =
      after.provider === profile.provider &&
      fieldsIntact(before, after, {
        provider: () => true,
        model: anyReset ?? oneOf(null, model, defaults.model),
        mode: anyReset ?? oneOf(null, modeId, defaults.mode),
        thinking: anyReset ?? oneOf(null, thinkingOptionId, defaults.thinking),
        options:
          defaults.options === undefined
            ? () => true
            : oneOf("{}", stableStringify(toJsonValue(defaults.options) ?? {})),
      });
    if (!intact) return done("user-edited");
  }

  const steps: {
    name: Field;
    target?: string;
    needed: () => boolean;
    run: () => Promise<void>;
    settled: () => boolean;
    allowed: Partial<Record<Field, (value: string | null) => boolean>>;
  }[] = [];
  if (model) {
    steps.push({
      name: "model",
      target: model,
      needed: () => providerChanged || current().agent.model !== model,
      run: () => current().setModel(model),
      settled: () => current().agent.model === model,
      // A model change may select that model's default thinking option.
      allowed: { thinking: anyReset ?? oneOf(null, thinkingOptionId, defaults.thinkingByModel?.[model]) },
    });
  }
  if (modeId) {
    steps.push({
      name: "mode",
      target: modeId,
      needed: () => providerChanged || current().agent.mode !== modeId,
      run: () => current().setMode(modeId),
      settled: () => current().agent.mode === modeId,
      allowed: {},
    });
  }
  if (thinkingOptionId) {
    steps.push({
      name: "thinking",
      target: thinkingOptionId,
      needed: () => providerChanged || current().agent.thinking !== thinkingOptionId,
      run: () => current().setThinking(thinkingOptionId),
      settled: () => current().agent.thinking === thinkingOptionId,
      allowed: {},
    });
  }
  if (Object.keys(merged).length > 0) {
    steps.push({
      name: "options",
      needed: () => providerChanged || !!options.explicit || optionsPatchNeeded(merged, current().agent.options),
      run: () => current().setOptions(merged),
      settled: () => optionsSatisfied(merged, current().agent.options),
      allowed: {},
    });
  }

  for (const step of steps) {
    if (cancelled()) return done("cancelled");
    if (!step.needed()) continue;
    const before = readFields(current().agent);
    let refused = false;
    try {
      await step.run();
    } catch (error) {
      refused = true;
      warn(step.name, error);
    }
    await afterStep(() => refused || step.settled());
    if (cancelled()) return done("cancelled");
    const after = readFields(current().agent);
    const own = step.name;
    const ownOk = refused
      ? after[own] === before[own] || (step.target !== undefined && after[own] === step.target)
      : step.target !== undefined
        ? after[own] === step.target
        : optionsSatisfied(merged, current().agent.options);
    if (!ownOk || !fieldsIntact(before, after, { ...step.allowed, [own]: () => true })) {
      return done("user-edited");
    }
  }
  return done(cancelled() ? "cancelled" : "completed");
}

/** Maps an apply result onto the scope registry's outcome. A refused provider is not retried. */
export function autoApplyOutcomeFor(outcome: ApplyOutcome): "completed" | "interrupted" | "user-touched" {
  switch (outcome) {
    case "cancelled":
      return "interrupted";
    case "user-edited":
      return "user-touched";
    default:
      return "completed";
  }
}

/**
 * The `AutoApplyDriver` for `runAutoApply` in `scope-registry.ts`, built structurally so this module
 * stays import free. The composer item and the tests both use it.
 */
export function createAutoApplyDriver(
  getComposer: () => ComposerLike,
  profile: AgentProfileLike,
  extra: Pick<ApplyProfileOptions, "afterStep" | "providerDefaults" | "providerDefaultsUnavailable"> = {},
) {
  return {
    read: () => {
      const agent = getComposer().agent;
      return { snapshot: snapshotAgent(agent), hydrated: isHydrated(agent) };
    },
    isSatisfied: () => !profileNeedsApply(profile, getComposer().agent),
    apply: async (isCancelled: () => boolean) => {
      const result = await applyProfileToComposer(getComposer(), profile, { ...extra, getComposer, isCancelled });
      return autoApplyOutcomeFor(result.outcome);
    },
  };
}

/** The parts of a provider snapshot entry `providerDefaultsFromSnapshot` reads. */
export interface ProviderSnapshotEntryLike {
  readonly provider: string;
  readonly defaultModeId?: string | null;
  readonly models?: readonly {
    readonly id: string;
    readonly isDefault?: boolean;
    readonly defaultThinkingOptionId?: string;
    readonly thinkingOptions?: readonly { readonly id: string; readonly isDefault?: boolean }[];
  }[];
}

/** Builds per-provider reset values from `paseo.providers.snapshot()` entries. */
export function providerDefaultsFromSnapshot(
  entries: readonly ProviderSnapshotEntryLike[],
): Record<string, ProviderDefaults> {
  const out: Record<string, ProviderDefaults> = {};
  for (const entry of entries) {
    const thinkingByModel: Record<string, string | null> = {};
    for (const candidate of entry.models ?? []) {
      thinkingByModel[candidate.id] =
        candidate.defaultThinkingOptionId ?? candidate.thinkingOptions?.find((option) => option.isDefault)?.id ?? null;
    }
    const defaultModel = entry.models?.find((candidate) => candidate.isDefault)?.id ?? null;
    out[entry.provider] = {
      model: defaultModel,
      mode: entry.defaultModeId ?? null,
      thinking: defaultModel === null ? null : (thinkingByModel[defaultModel] ?? null),
      thinkingByModel,
    };
  }
  return out;
}

/** Load state of the provider snapshot, as `useProviderDefaults` reports it. */
export interface ProviderDefaultsState {
  readonly defaultsByProvider: Readonly<Record<string, ProviderDefaults>>;
  /** The lookup has finished, successfully or not. */
  readonly isReady: boolean;
  readonly isError: boolean;
}

export type ProviderDefaultsForApply =
  | { readonly ready: false }
  | {
      readonly ready: true;
      readonly providerDefaults?: ProviderDefaults;
      readonly providerDefaultsUnavailable: boolean;
    };

/**
 * What an apply to `provider` should use from the provider snapshot. Not ready while the lookup
 * is pending, so a reset to a provider default is never judged without the defaults. After a
 * failed lookup, the apply runs with `providerDefaultsUnavailable`.
 */
export function providerDefaultsForApply(state: ProviderDefaultsState, provider: string): ProviderDefaultsForApply {
  if (!state.isReady) return { ready: false };
  if (state.isError) return { ready: true, providerDefaultsUnavailable: true };
  return { ready: true, providerDefaults: state.defaultsByProvider[provider], providerDefaultsUnavailable: false };
}

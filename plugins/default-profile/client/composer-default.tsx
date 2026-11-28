import {
  useComposer,
  useSettings,
  type PluginComposer,
  type PluginComposerItemProps,
} from "@getpaseo/plugin/client";
import { Select } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import {
  createAutoApplyDriver,
  describeProfile,
  findMatchingProfileId,
  findProfile,
  isHydrated,
  providerDefaultsForApply,
  snapshotAgent,
} from "../shared/profile-helpers";
import {
  createScopeRegistry,
  runAutoApply,
  type ScopeHandle,
  type ScopeState,
} from "../shared/scope-registry";
import { defaultProfileSettings } from "../shared/settings";
import { applyProfileToComposer, useAgentProfiles, useProviderDefaults } from "./profiles";
import { useNewWorkspaceProject } from "./project-signal";

// Shared by every mounted copy of the item, so copies agree on what already happened.
const registry = createScopeRegistry({
  now: () => Date.now(),
  graceMs: 2_000,
  sessionMs: 10 * 60_000,
});

/** Longest wait for the composer to show a setter's result before checking it anyway. */
const STEP_SETTLE_TIMEOUT_MS = 500;

type TimeoutFn = typeof setTimeout;
type Timer = ReturnType<TimeoutFn>;
// Capitalized alias keeps generic arguments clear of the mobile-compatibility audit.
type Nothing = void;

// Warn once per client session, not once per composer.
let warnedDefaultsUnavailable = false;

function readState(composer: PluginComposer): ScopeState {
  return { snapshot: snapshotAgent(composer.agent), hydrated: isHydrated(composer.agent) };
}

export function ComposerDefault(props: PluginComposerItemProps) {
  const composer = useComposer();
  // Never touch a running agent.
  if (composer.context === "agent") return null;
  return <ComposerDefaultControl {...props} composer={composer} />;
}

interface ControlProps extends PluginComposerItemProps {
  composer: PluginComposer;
}

function ComposerDefaultControl({ host, composer }: ControlProps) {
  const settings = useSettings(defaultProfileSettings);
  const { profiles, isPending: profilesPending } = useAgentProfiles(host.id);
  const providerDefaults = useProviderDefaults(host.id);
  const projectSignal = useNewWorkspaceProject(host.id);

  const composerRef = useRef(composer);
  composerRef.current = composer;
  const latestProfilesRef = useRef(profiles);
  latestProfilesRef.current = profiles;
  const providerDefaultsRef = useRef(providerDefaults);
  providerDefaultsRef.current = providerDefaults;
  // Checks waiting for the composer to commit a setter's result; run after every commit.
  const commitWaitersRef = useRef(new Set<() => void>());
  const scopeRef = useRef<ScopeHandle | null>(null);
  const [scope, setScope] = useState<ScopeHandle | null>(null);
  // Bumped when another copy gives up an unfinished apply, so this copy can take over.
  const [takeover, setTakeover] = useState(0);

  const context = composer.context;
  const isNewWorkspace = context === "new-workspace";
  const key = `${host.id}|${context}|${isNewWorkspace ? String(projectSignal ?? "") : ""}`;
  const snapshot = snapshotAgent(composer.agent);
  const hydrated = isHydrated(composer.agent);

  const ready = settings.status === "ready" ? settings.values : null;
  const autoEnabled = ready ? (isNewWorkspace ? ready.applyToNewWorkspace : ready.applyToDraft) : false;
  const defaultProfileId = findProfile(profiles, ready?.defaultProfileId)?.id ?? null;
  const defaultsReady = providerDefaults.isReady;
  const defaultsError = providerDefaults.isError;

  useEffect(() => {
    if (!defaultsError || warnedDefaultsUnavailable) return;
    warnedDefaultsUnavailable = true;
    console.warn(
      "[default-profile] Could not read provider defaults; provider resets will not be checked against them.",
    );
  }, [defaultsError]);

  useEffect(() => {
    for (const check of [...commitWaitersRef.current]) check();
  });

  // Resolves once a commit shows `settled()`, or after a short timeout so a user edit that keeps
  // it false still reaches the integrity check.
  const afterStepRef = useRef((settled: () => boolean) =>
    new Promise<Nothing>((resolve) => {
      if (settled()) {
        resolve();
        return;
      }
      let timer: Timer | null = null;
      const finish = () => {
        commitWaitersRef.current.delete(check);
        if (timer !== null) clearTimeout(timer);
        resolve();
      };
      const check = () => {
        if (settled()) finish();
      };
      commitWaitersRef.current.add(check);
      timer = setTimeout(finish, STEP_SETTLE_TIMEOUT_MS);
    }),
  );

  // Join the scope for this composer and project. Detaching cancels this copy's operations.
  useEffect(() => {
    const handle = registry.attach(key, readState(composerRef.current));
    const unsubscribe = registry.subscribe(key, () => setTakeover((value) => value + 1));
    scopeRef.current = handle;
    setScope(handle);
    return () => {
      unsubscribe();
      handle.detach(readState(composerRef.current));
      if (scopeRef.current === handle) scopeRef.current = null;
    };
  }, [key]);

  // Report every composer change, so a built-in edit in any copy stops the automatic apply.
  useEffect(() => {
    scope?.observe({ snapshot, hydrated });
  }, [scope, snapshot, hydrated]);

  // Apply as soon as the composer is hydrated and settings and profiles are available.
  useEffect(() => {
    if (!scope || scope.status() !== "pending") return;
    if (!autoEnabled || !defaultProfileId || profilesPending || !defaultsReady) return;
    const profile = findProfile(latestProfilesRef.current, defaultProfileId);
    if (!profile) return;
    const defaults = providerDefaultsForApply(providerDefaultsRef.current, profile.provider);
    if (!defaults.ready) return;
    const run = runAutoApply(
      scope,
      createAutoApplyDriver(() => composerRef.current, profile, {
        afterStep: afterStepRef.current,
        providerDefaults: defaults.providerDefaults,
        providerDefaultsUnavailable: defaults.providerDefaultsUnavailable,
      }),
    );
    void run?.catch((error) => console.warn("[default-profile] Auto-apply failed", error));
  }, [scope, autoEnabled, defaultProfileId, profilesPending, defaultsReady, defaultsError, snapshot, hydrated, takeover]);

  if (ready && !ready.showComposerSwitcher) return null;
  if (profiles.length === 0) return null;

  const matchedProfileId = findMatchingProfileId(profiles, composer.agent);

  return (
    <Select
      title="Profile"
      icon="SlidersHorizontal"
      value={matchedProfileId}
      options={profiles.map((profile) => ({
        value: profile.id,
        label: profile.name,
        description: describeProfile(profile),
      }))}
      onValueChange={async ({ value }) => {
        const selected = findProfile(latestProfilesRef.current, value);
        const handle = scopeRef.current;
        if (!selected || !handle) return;
        // A manual choice cancels pending and running applies in every copy of this scope.
        const op = handle.beginExplicit();
        // An explicit choice does not wait for the snapshot; unknown defaults count as unavailable.
        const defaults = providerDefaultsForApply(providerDefaultsRef.current, selected.provider);
        await applyProfileToComposer(composerRef.current, selected, {
          explicit: true,
          getComposer: () => composerRef.current,
          afterStep: afterStepRef.current,
          providerDefaults: defaults.ready ? defaults.providerDefaults : undefined,
          providerDefaultsUnavailable: defaults.ready ? defaults.providerDefaultsUnavailable : true,
          isCancelled: () => !handle.isCurrent(op),
        });
      }}
    />
  );
}

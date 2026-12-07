import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { Text, View } from "react-native";
import { agentBrowserStatusRpc } from "../shared/contracts";
import { agentBrowserSettings, type AgentBrowserSettingsValues } from "../shared/settings";

const STATUS_QUERY_KEY = ["agent-browser", "status"] as const;

function CliStatusCard() {
  const getStatus = useRpc(agentBrowserStatusRpc);
  const query = useQuery({ queryKey: STATUS_QUERY_KEY, queryFn: () => getStatus({}) });

  let label = "Checking agent-browser...";
  let hint: string | undefined;
  let error: string | null = null;
  if (query.isError) {
    label = "Could not check agent-browser";
    error = query.error instanceof Error ? query.error.message : String(query.error);
  } else if (query.data?.available) {
    label = `Installed: ${query.data.version ?? "unknown version"}`;
    hint = query.data.binaryPath ?? undefined;
  } else if (query.data) {
    label = "agent-browser was not found";
    error = query.data.binaryPath
      ? `${query.data.binaryPath} did not answer --version.`
      : "Install agent-browser on this host, then press Recheck. Searched PATH, /opt/homebrew/bin, /usr/local/bin and ~/.local/bin.";
  }

  return (
    <SettingsSection title="CLI">
      <SettingsCard>
        <SettingsRow label={label} hint={hint} error={error} />
        <SettingsAction
          label="Check again"
          actionLabel={query.isFetching ? "Checking..." : "Recheck"}
          disabled={query.isFetching}
          onPress={() => void query.refetch()}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

export function AgentBrowserSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(agentBrowserSettings);
  const styles = useMemo(
    () => ({
      container: { gap: layout.compact ? 12 : 16 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 13 },
    }),
    [theme, layout.compact],
  );

  if (settings.status === "loading") {
    return (
      <View style={styles.container}>
        <CliStatusCard />
        <Text style={styles.muted}>Loading settings...</Text>
      </View>
    );
  }

  if (settings.status === "error" || settings.status === "invalid") {
    const invalid = settings.status === "invalid";
    return (
      <View style={styles.container}>
        <CliStatusCard />
        <SettingsSection title="Agent Browser">
          <SettingsCard>
            <SettingsRow label={invalid ? "Stored settings are invalid" : "Could not load settings"} error={settings.error} />
            {invalid ? (
              <SettingsAction
                label="Restore defaults"
                actionLabel="Reset"
                error={settings.saveError}
                disabled={settings.saving}
                onPress={() => void settings.reset()}
              />
            ) : (
              <SettingsAction label="Try again" actionLabel="Reload" onPress={() => void settings.reload()} />
            )}
          </SettingsCard>
        </SettingsSection>
      </View>
    );
  }

  const { values, revision, saving } = settings;
  const update = (patch: Partial<AgentBrowserSettingsValues>) => {
    void settings.save({ ...values, ...patch }, revision);
  };

  return (
    <View style={styles.container}>
      <CliStatusCard />
      <SettingsSection title="Agents">
        <SettingsCard>
          <SettingsSwitch
            label="Isolate a browser session per agent"
            hint="Sets AGENT_BROWSER_SESSION to paseo- followed by the agent ID when an agent starts. Turn it off for one agent with the Browser toggle in its composer."
            value={values.enabled}
            disabled={saving}
            onValueChange={(value) => update({ enabled: value })}
          />
          <SettingsSwitch
            label="Add usage instructions to the system prompt"
            hint="Tells the agent the CLI is available, which session it uses, and the open, snapshot, interact, close workflow."
            value={values.injectPrompt}
            disabled={saving || !values.enabled}
            onValueChange={(value) => update({ injectPrompt: value })}
          />
          <SettingsSwitch
            label="Close the session when the agent is archived"
            hint="Runs agent-browser close for the agent's session. Errors are ignored."
            value={values.cleanupOnArchive}
            disabled={saving}
            onValueChange={(value) => update({ cleanupOnArchive: value })}
            error={settings.saveError}
          />
        </SettingsCard>
      </SettingsSection>
      <Text style={styles.muted}>
        agent-browser runs on this host. Settings are stored on this host and shared by its clients. Changes apply the next time an agent starts or resumes.
      </Text>
    </View>
  );
}

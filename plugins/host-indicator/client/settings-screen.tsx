import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Icon,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  type SettingsInputHandle,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { getHostIdentityRpc } from "../shared/contracts";
import {
  HOST_ICONS,
  HOST_TONES,
  hostIndicatorSettings,
  MAX_LABEL_CHARS,
  resolveHostLabel,
  type HostIcon,
  type HostIndicatorSettingsValues,
  type HostTone,
} from "../shared/settings";
import { formatPlatform, HOST_IDENTITY_QUERY_KEY, toneColor } from "./host-display";

const TONE_LABELS: Record<HostTone, string> = {
  info: "Info",
  success: "Success",
  warning: "Warning",
  danger: "Danger",
  muted: "Muted",
};

export function HostIndicatorSettingsScreen({ theme, host }: PluginSurfaceProps) {
  const settings = useSettings(hostIndicatorSettings);
  const getIdentity = useRpc(getHostIdentityRpc);
  const identityQuery = useQuery({
    queryKey: HOST_IDENTITY_QUERY_KEY,
    queryFn: () => getIdentity({}),
    staleTime: 5 * 60_000,
  });
  // Unsaved label text, or null when the field shows the stored value.
  const [labelDraft, setLabelDraft] = useState(null as string | null);
  // SettingsInput reads initialValue only on mount; push later stored values through its handle.
  const labelInput = useRef<SettingsInputHandle>(null);
  const storedLabel = settings.status === "ready" ? settings.values.label : null;
  useEffect(() => {
    // Another client or a save changed the label: show it unless the user has an unsaved draft.
    if (storedLabel !== null && labelDraft === null) labelInput.current?.replaceText(storedLabel);
    // Only stored changes should sync; draft changes must not reset the field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedLabel]);

  const styles = useMemo(
    () => ({
      container: { gap: 16 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 13 },
      chips: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8, paddingVertical: 4 },
      chip: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        paddingVertical: 6,
        paddingHorizontal: 10,
        borderRadius: 999,
        borderWidth: 1,
      },
      chipText: { fontSize: 12 },
      preview: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        alignSelf: "flex-start" as const,
        paddingVertical: 4,
        paddingHorizontal: 10,
        borderRadius: 999,
        borderWidth: 1,
        backgroundColor: theme.colors.surface1,
      },
    }),
    [theme],
  );

  if (settings.status === "loading") {
    return (
      <View style={styles.container}>
        <Text style={styles.muted}>Loading settings...</Text>
      </View>
    );
  }

  if (settings.status === "error") {
    return (
      <View style={styles.container}>
        <SettingsSection title="Host Indicator">
          <SettingsCard>
            <SettingsRow label="Could not load settings" error={settings.error} />
            <SettingsAction label="Try again" actionLabel="Reload" onPress={() => void settings.reload()} />
          </SettingsCard>
        </SettingsSection>
      </View>
    );
  }

  if (settings.status === "invalid") {
    return (
      <View style={styles.container}>
        <SettingsSection title="Host Indicator">
          <SettingsCard>
            <SettingsRow label="Stored settings are invalid" error={settings.error} />
            <SettingsAction
              label="Restore defaults"
              hint="Replaces the stored settings with the defaults."
              error={settings.saveError}
              actionLabel="Reset"
              disabled={settings.saving}
              onPress={() => {
                void settings.reset().then((reset) => {
                  // Drop any draft from before the reset so it cannot outlive the stored values.
                  if (reset) setLabelDraft(null);
                });
              }}
            />
          </SettingsCard>
        </SettingsSection>
      </View>
    );
  }

  const values = settings.values;
  const revision = settings.revision;
  const update = (patch: Partial<HostIndicatorSettingsValues>) => {
    void settings.save({ ...values, ...patch }, revision);
  };

  const identity = identityQuery.data ?? null;
  const hostname = identity?.hostname ?? "";
  const labelText = labelDraft ?? values.label;
  const labelTooLong = labelText.trim().length > MAX_LABEL_CHARS;
  // Untrimmed comparison so saving also normalizes stray spaces around an otherwise unchanged label.
  const dirty = labelText !== values.label;
  const canSave = dirty && !labelTooLong && !settings.saving;
  const previewLabel = resolveHostLabel(labelText, hostname || host.label);
  const previewColor = toneColor(values.tone, theme.colors);

  const saveLabel = async () => {
    if (labelTooLong) return;
    const trimmed = labelText.trim();
    const saved = await settings.save({ ...values, label: trimmed }, revision);
    if (saved) {
      // Show the trimmed text that was stored, even when trimming left the stored value unchanged.
      labelInput.current?.replaceText(trimmed);
      setLabelDraft(null);
    }
  };

  const chip = (selected: boolean, color: string) => ({
    ...styles.chip,
    borderColor: selected ? color : theme.colors.border,
    backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface1,
  });

  return (
    <View style={styles.container}>
      <SettingsSection title="Preview">
        <SettingsCard>
          <SettingsRow
            label="Badge"
            hint="Shown under each workspace in the sidebar, in the workspace header, and above the composer."
          >
            <View style={[styles.preview, { borderColor: previewColor }]}>
              <Icon name={values.icon} size={14} color={previewColor} />
              <Text style={{ color: previewColor, fontSize: 12 }} numberOfLines={1}>
                {previewLabel}
              </Text>
            </View>
          </SettingsRow>
          <SettingsRow
            label="Detected host"
            hint={
              identity
                ? [identity.hostname, formatPlatform(identity), identity.username].filter(Boolean).join(" · ")
                : identityQuery.isError
                  ? "Could not read host details from the daemon."
                  : "Reading host details..."
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Label">
        <SettingsCard>
          <SettingsInput
            label="Display label"
            hint={`Up to ${MAX_LABEL_CHARS} characters. Leave empty to use the hostname.`}
            error={labelTooLong ? `Use at most ${MAX_LABEL_CHARS} characters.` : null}
            placeholder={hostname || "hostname"}
            ref={labelInput}
            initialValue={values.label}
            disabled={settings.saving}
            onChangeText={(text) => setLabelDraft(text === values.label ? null : text)}
          />
          <SettingsAction
            label="Save label"
            hint={dirty ? "You have unsaved changes." : "No unsaved changes."}
            error={settings.saveError}
            actionLabel={settings.saving ? "Saving..." : "Save"}
            disabled={!canSave}
            onPress={() => void saveLabel()}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Appearance">
        <SettingsCard>
          <SettingsRow label="Icon">
            <View style={styles.chips}>
              {HOST_ICONS.map((icon: HostIcon) => {
                const selected = values.icon === icon;
                return (
                  <Pressable
                    key={icon}
                    accessibilityRole="button"
                    accessibilityState={{ selected, disabled: settings.saving }}
                    accessibilityLabel={`Icon ${icon}`}
                    disabled={settings.saving}
                    style={chip(selected, theme.colors.accent)}
                    onPress={() => update({ icon })}
                  >
                    <Icon
                      name={icon}
                      size={14}
                      color={selected ? theme.colors.foreground : theme.colors.foregroundMuted}
                    />
                    <Text
                      style={[
                        styles.chipText,
                        { color: selected ? theme.colors.foreground : theme.colors.foregroundMuted },
                      ]}
                    >
                      {icon}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </SettingsRow>
          <SettingsRow label="Sidebar badge tone">
            <View style={styles.chips}>
              {HOST_TONES.map((tone: HostTone) => {
                const selected = values.tone === tone;
                const color = toneColor(tone, theme.colors);
                return (
                  <Pressable
                    key={tone}
                    accessibilityRole="button"
                    accessibilityState={{ selected, disabled: settings.saving }}
                    accessibilityLabel={`Tone ${TONE_LABELS[tone]}`}
                    disabled={settings.saving}
                    style={chip(selected, color)}
                    onPress={() => update({ tone })}
                  >
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
                    <Text
                      style={[
                        styles.chipText,
                        { color: selected ? theme.colors.foreground : theme.colors.foregroundMuted },
                      ]}
                    >
                      {TONE_LABELS[tone]}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Display">
        <SettingsCard>
          <SettingsSwitch
            label="Show in workspace header"
            hint="Adds a host button to the top right of every workspace. Press it for host and workspace details."
            value={values.showHeaderButton}
            disabled={settings.saving}
            onValueChange={(value) => update({ showHeaderButton: value })}
          />
          <SettingsSwitch
            label="Show in sidebar workspace rows"
            hint="Adds the host badge under each workspace title in the sidebar."
            value={values.showSidebarBadge}
            disabled={settings.saving}
            onValueChange={(value) => update({ showSidebarBadge: value })}
          />
          <SettingsSwitch
            label="Show above composer"
            hint="Shows the host badge above each agent's prompt input, beside Tasks and Subagents."
            value={values.showComposerPill}
            disabled={settings.saving}
            onValueChange={(value) => update({ showComposerPill: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <Text style={styles.muted}>
        Settings are stored on this host and shared by every client connected to it. Each host keeps its own label.
      </Text>
    </View>
  );
}

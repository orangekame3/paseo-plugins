import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  describeLocation,
  describeModel,
  filterFleetBots,
  type BadgeTone,
  type FleetBot,
  type FleetCounts,
  type FleetFilter,
} from "../shared/fleet-model";
import {
  ActionButton,
  BotAvatar,
  PermissionBox,
  Pill,
  SafeBoundary,
  StatePill,
  usePermissionResponder,
  type PermissionResponder,
} from "./components";
import { useBotFleet } from "./fleet-store";
import { stateColor, tint, toneColor } from "./theme";

const FILTERS: readonly { id: FleetFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "needs_attention", label: "Needs you" },
  { id: "working", label: "Working" },
  { id: "idle", label: "Idle" },
];

const EMPTY_MESSAGES: Readonly<Record<FleetFilter, string>> = {
  all: "No active agents on this host.",
  needs_attention: "Nothing needs you right now.",
  working: "No agents are working.",
  idle: "No idle agents.",
};

function relativeTime(value: string | null): string | null {
  if (!value) return null;
  const then = Date.parse(value);
  if (Number.isNaN(then)) return null;
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function SummaryTile({
  label,
  value,
  tone,
  theme,
  compact,
}: {
  label: string;
  value: number;
  tone: BadgeTone;
  theme: PluginTheme;
  compact: boolean;
}) {
  const colors = theme.colors;
  const color = value > 0 ? toneColor(tone, theme) : colors.foregroundMuted;
  return (
    <View
      style={{
        flexGrow: 1,
        flexBasis: compact ? "45%" : 0,
        minWidth: compact ? 120 : 100,
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: value > 0 ? (tint(color, 0.45) ?? colors.border) : colors.border,
        backgroundColor: colors.surface1,
        gap: 2,
      }}
    >
      <Text style={{ color, fontSize: 22, fontWeight: "700" }}>{value}</Text>
      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
        {label}
      </Text>
    </View>
  );
}

function SummaryBar({ counts, theme, compact }: { counts: FleetCounts; theme: PluginTheme; compact: boolean }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      <SummaryTile label="Needs you" value={counts.needsAttention} tone="warning" theme={theme} compact={compact} />
      <SummaryTile label="Errors" value={counts.error} tone="danger" theme={theme} compact={compact} />
      <SummaryTile label="Working" value={counts.working} tone="info" theme={theme} compact={compact} />
      <SummaryTile label="Idle" value={counts.idle} tone="muted" theme={theme} compact={compact} />
    </View>
  );
}

function FilterChips({
  value,
  onChange,
  counts,
  theme,
}: {
  value: FleetFilter;
  onChange(filter: FleetFilter): void;
  counts: FleetCounts;
  theme: PluginTheme;
}) {
  const colors = theme.colors;
  const countFor = (filter: FleetFilter) =>
    filter === "all"
      ? counts.total
      : filter === "needs_attention"
        ? counts.needsAttention + counts.error
        : filter === "working"
          ? counts.working
          : counts.idle;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {FILTERS.map((filter) => {
        const selected = filter.id === value;
        return (
          <Pressable
            key={filter.id}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={`${filter.label}, ${countFor(filter.id)}`}
            onPress={() => onChange(filter.id)}
            style={({ pressed }) => ({
              paddingHorizontal: 12,
              minHeight: 30,
              justifyContent: "center",
              borderRadius: 999,
              borderWidth: 1,
              borderColor: selected ? colors.accent : colors.border,
              backgroundColor: selected ? colors.accent : colors.surface1,
              opacity: pressed ? 0.8 : 1,
            })}
          >
            <Text style={{ color: selected ? colors.accentForeground : colors.foreground, fontSize: 13, fontWeight: "600" }}>
              {`${filter.label} ${countFor(filter.id)}`}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function BotCard({
  bot,
  focused,
  props,
  responder,
}: {
  bot: FleetBot;
  focused: boolean;
  props: PluginScreenProps;
  responder: PermissionResponder;
}) {
  const { theme, layout, navigation, host } = props;
  const colors = theme.colors;
  const accent = stateColor(bot.state, theme);
  const location = describeLocation(bot);
  const updated = relativeTime(bot.updatedAt);
  const openAgent = navigation?.openAgent;
  const onOpen = openAgent
    ? () =>
        openAgent({
          agentId: bot.id,
          serverId: host.id,
          ...(navigation?.supportsFocusHost ? { focusHost: true } : {}),
        })
    : null;

  return (
    <View
      style={{
        padding: layout.compact ? 12 : 14,
        gap: 10,
        borderRadius: 12,
        borderWidth: focused ? 2 : 1,
        borderColor: focused ? colors.accent : colors.border,
        borderLeftWidth: 4,
        borderLeftColor: accent,
        backgroundColor: colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
        <View
          style={{
            width: 36,
            height: 36,
            borderRadius: 10,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: tint(accent, 0.14) ?? colors.surface2,
          }}
        >
          <BotAvatar state={bot.state} theme={theme} size={22} />
        </View>
        <View style={{ flex: 1, gap: 4, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Text numberOfLines={2} style={{ flexShrink: 1, color: colors.foreground, fontSize: 15, fontWeight: "600" }}>
              {bot.title}
            </Text>
            <Pill label={bot.profileName} tone={bot.profileMatched ? "info" : "muted"} theme={theme} />
            {bot.background ? <Pill label="Background" tone="muted" theme={theme} /> : null}
          </View>
          <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {updated ? `${describeModel(bot)} · ${updated}` : describeModel(bot)}
          </Text>
          {location ? (
            <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {location}
            </Text>
          ) : null}
        </View>
        {layout.compact ? null : <StatePill state={bot.state} theme={theme} />}
      </View>

      {bot.state === "error" && bot.lastError ? (
        <Text numberOfLines={6} selectable style={{ color: colors.statusDanger, fontSize: 12 }}>
          {bot.lastError}
        </Text>
      ) : null}

      {bot.pendingPermissions.map((request) => (
        <PermissionBox
          key={request.id}
          bot={bot}
          request={request}
          theme={theme}
          responder={responder}
          compact={layout.compact}
        />
      ))}

      {bot.state === "needs_attention" && bot.pendingPermissions.length === 0 ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {bot.attentionReason === "finished"
            ? "Finished and waiting for your review."
            : bot.attentionReason === "error"
              ? "Stopped with an error and is waiting for you."
              : "Waiting for your input."}
        </Text>
      ) : null}

      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {layout.compact ? <StatePill state={bot.state} theme={theme} /> : null}
        <View style={{ flex: 1 }} />
        {onOpen ? <ActionButton label="Open agent" theme={theme} compact={layout.compact} onPress={onOpen} /> : null}
      </View>
    </View>
  );
}

function BotFleetScreenContent(props: PluginScreenProps) {
  const { theme, host, layout, params } = props;
  const colors = theme.colors;
  const fleet = useBotFleet(host.id);
  const responder = usePermissionResponder();
  const [filter, setFilter] = useState<FleetFilter>("all");
  const focusAgentId = params.focusAgentId ?? null;

  const visible = filterFleetBots(fleet.bots, filter);
  const padding = layout.compact ? 12 : 24;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding, gap: 16, maxWidth: 960, width: "100%", alignSelf: "center" }}
    >
      <View style={{ gap: 4 }}>
        <Text style={{ color: colors.foreground, fontSize: layout.compact ? 18 : 20, fontWeight: "700" }}>Bot Fleet</Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>
          {`Agents on ${host.label}, ordered by what needs you first.`}
        </Text>
      </View>

      <SummaryBar counts={fleet.counts} theme={theme} compact={layout.compact} />
      <FilterChips value={filter} onChange={setFilter} counts={fleet.counts} theme={theme} />

      {fleet.status === "error" ? (
        <View
          style={{
            gap: 8,
            padding: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: colors.statusDanger,
            backgroundColor: colors.surface1,
          }}
        >
          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>Live updates stopped</Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{fleet.error ?? "Could not load agents."}</Text>
          <View style={{ flexDirection: "row" }}>
            <ActionButton label="Retry" theme={theme} compact onPress={fleet.retry} />
          </View>
        </View>
      ) : null}

      {fleet.profilesError ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {`Agent Profiles could not be read, so roles show provider names. ${fleet.profilesError}`}
        </Text>
      ) : null}

      {(fleet.status === "loading" || fleet.status === "idle") && fleet.bots.length === 0 ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>Loading agents...</Text>
      ) : visible.length === 0 ? (
        <View
          style={{
            alignItems: "center",
            gap: 8,
            paddingVertical: 32,
            borderRadius: 12,
            borderWidth: 1,
            borderStyle: "dashed",
            borderColor: colors.border,
          }}
        >
          <BotAvatar state="idle" theme={theme} size={32} />
          <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>{EMPTY_MESSAGES[filter]}</Text>
        </View>
      ) : (
        <View style={{ gap: 10 }}>
          {visible.map((bot) => (
            <BotCard key={bot.id} bot={bot} focused={bot.id === focusAgentId} props={props} responder={responder} />
          ))}
        </View>
      )}
    </ScrollView>
  );
}

export function BotFleetScreen(props: PluginScreenProps) {
  return (
    <SafeBoundary
      fallback={
        <View style={{ padding: 24 }}>
          <Text style={{ color: props.theme.colors.foreground }}>Bot Fleet could not render. Reload the plugin to try again.</Text>
        </View>
      }
    >
      <BotFleetScreenContent {...props} />
    </SafeBoundary>
  );
}

import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { InboxItem } from "../shared/contracts";
import {
  describeLocation,
  FILTER_LABELS,
  filterCount,
  filterInboxItems,
  formatRelativeTime,
  INBOX_FILTERS,
  KIND_TONES,
  type InboxCounts,
  type InboxFilter,
} from "../shared/inbox-model";
import {
  ActionButton,
  KindIcon,
  KindPill,
  PermissionBox,
  Pill,
  SafeBoundary,
  tint,
  toneColor,
  usePermissionResponder,
  type PermissionResponder,
} from "./components";
import { useInbox, useInboxActions, type InboxActions } from "./inbox-store";

type Flag = boolean;

const SUMMARY: readonly { key: keyof InboxCounts; label: string; kind: "approval" | "question" | "error" | "completed" }[] = [
  { key: "approval", label: "Approvals", kind: "approval" },
  { key: "question", label: "Questions", kind: "question" },
  { key: "error", label: "Errors", kind: "error" },
  { key: "completed", label: "Completed", kind: "completed" },
];

function FilterChip({
  label,
  count,
  active,
  theme,
  onPress,
}: {
  label: string;
  count: number;
  active: boolean;
  theme: PluginTheme;
  onPress(): void;
}) {
  const colors = theme.colors;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      accessibilityLabel={`${label}, ${count}`}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: active ? colors.accent : colors.border,
        backgroundColor: active ? (tint(colors.accent, 0.16) ?? colors.surface2) : colors.surface1,
        opacity: pressed ? 0.8 : 1,
      })}
    >
      <Text style={{ color: active ? colors.accent : colors.foreground, fontSize: 12, fontWeight: "600" }}>{label}</Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{String(count)}</Text>
    </Pressable>
  );
}

function InboxCard({
  item,
  theme,
  compact,
  focused,
  responder,
  actions,
  openAgent,
}: {
  item: InboxItem;
  theme: PluginTheme;
  compact: Flag;
  focused: Flag;
  responder: PermissionResponder;
  actions: InboxActions;
  openAgent: ((item: InboxItem) => void) | null;
}) {
  const colors = theme.colors;
  const [expanded, setExpanded] = useState(focused);
  const location = describeLocation(item);
  const tone = toneColor(KIND_TONES[item.kind], theme);
  const body = item.body && item.body !== item.preview ? item.body : null;
  const lead = item.kind === "completed" && body ? null : item.preview;
  return (
    <View
      style={{
        gap: 10,
        padding: compact ? 12 : 14,
        borderRadius: 12,
        borderWidth: focused ? 2 : 1,
        borderColor: focused ? colors.accent : item.read ? colors.border : (tint(tone, 0.55) ?? tone),
        backgroundColor: item.read ? colors.surface0 : colors.surface1,
        opacity: item.read ? 0.85 : 1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <KindIcon kind={item.kind} theme={theme} size={20} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>
            {item.agentTitle}
          </Text>
          {location ? (
            <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {location}
            </Text>
          ) : null}
        </View>
        <View style={{ alignItems: "flex-end", gap: 4 }}>
          <KindPill kind={item.kind} theme={theme} />
          <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{formatRelativeTime(item.updatedAt)}</Text>
        </View>
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>{item.title}</Text>
        {item.read ? <Pill label="Read" tone="muted" theme={theme} /> : <Pill label="Unread" tone="info" theme={theme} />}
        {item.background ? <Pill label="Background" tone="muted" theme={theme} /> : null}
      </View>

      {item.permission ? (
        <PermissionBox item={item} permission={item.permission} theme={theme} responder={responder} compact={compact} />
      ) : (
        <View style={{ gap: 6 }}>
          {lead ? (
            <Text
              selectable
              numberOfLines={expanded ? undefined : 4}
              style={{ color: item.kind === "error" ? colors.statusDanger : colors.foreground, fontSize: 13, lineHeight: 19 }}
            >
              {lead}
            </Text>
          ) : null}
          {body ? (
            <Text
              selectable
              numberOfLines={expanded ? undefined : lead ? 2 : 5}
              style={{ color: lead ? colors.foregroundMuted : colors.foreground, fontSize: 13, lineHeight: 19 }}
            >
              {body}
            </Text>
          ) : null}
          {body ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              hitSlop={6}
              onPress={() => setExpanded((value) => !value)}
              style={{ alignSelf: "flex-start", paddingVertical: 2 }}
            >
              <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>
                {expanded ? "Show less" : "Show full message"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      )}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {openAgent ? (
          <ActionButton label="Open Agent" variant="primary" theme={theme} compact onPress={() => openAgent(item)} />
        ) : null}
        {!item.read ? <ActionButton label="Mark read" theme={theme} compact onPress={() => actions.markRead(item.id)} /> : null}
        <ActionButton label="Dismiss" theme={theme} compact onPress={() => actions.dismiss(item.id)} />
      </View>
    </View>
  );
}

function InboxScreenContent({ theme, host, layout, params, navigation }: PluginScreenProps) {
  const inbox = useInbox(host.id);
  const actions = useInboxActions();
  const responder = usePermissionResponder();
  const [filter, setFilter] = useState<InboxFilter>("unread");
  const colors = theme.colors;
  const compact = layout.compact;
  const focusItemId = params.focusItemId ?? null;

  const focused = focusItemId ? (inbox.items.find((item) => item.id === focusItemId) ?? null) : null;
  const visible = useMemo(
    () => filterInboxItems(inbox.items, filter).filter((item) => item.id !== focused?.id),
    [inbox.items, filter, focused?.id],
  );

  const openAgent = navigation
    ? (item: InboxItem) => {
        if (!item.read && !item.permission) actions.markRead(item.id);
        navigation.openAgent({ agentId: item.agentId, serverId: host.id });
      }
    : null;

  const cardProps = { theme, compact, responder, actions, openAgent };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: compact ? 16 : 24, gap: 16, maxWidth: 920, width: "100%", alignSelf: "center" }}
    >
      <View style={{ gap: 4 }}>
        <Text style={{ color: colors.foreground, fontSize: compact ? 20 : 24, fontWeight: "700" }}>Inbox</Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>
          {inbox.counts.unread > 0
            ? `${inbox.counts.unread} item${inbox.counts.unread === 1 ? "" : "s"} need your attention on ${host.label}.`
            : `Nothing needs your attention on ${host.label}.`}
        </Text>
      </View>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {SUMMARY.map((entry) => {
          const count = inbox.counts[entry.key];
          const tone = toneColor(KIND_TONES[entry.kind], theme);
          return (
            <View
              key={entry.key}
              style={{
                flexGrow: 1,
                flexBasis: compact ? 130 : 160,
                padding: 12,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: count > 0 ? (tint(tone, 0.5) ?? tone) : colors.border,
                backgroundColor: count > 0 ? (tint(tone, 0.08) ?? colors.surface1) : colors.surface1,
                gap: 4,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <KindIcon kind={entry.kind} theme={theme} size={16} />
                <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>{entry.label}</Text>
              </View>
              <Text style={{ color: count > 0 ? tone : colors.foreground, fontSize: 22, fontWeight: "700" }}>{String(count)}</Text>
            </View>
          );
        })}
      </View>

      <View style={{ gap: 10 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {INBOX_FILTERS.map((key) => (
            <FilterChip
              key={key}
              label={FILTER_LABELS[key]}
              count={filterCount(inbox.counts, key)}
              active={filter === key}
              theme={theme}
              onPress={() => setFilter(key)}
            />
          ))}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <ActionButton label="Mark all read" theme={theme} compact disabled={inbox.counts.unread === 0} onPress={actions.markAllRead} />
          <ActionButton label="Clear read" theme={theme} compact disabled={inbox.counts.read === 0} onPress={actions.clearRead} />
          <ActionButton label="Refresh" theme={theme} compact busy={actions.busy} onPress={actions.refresh} />
        </View>
      </View>

      {inbox.status === "error" ? (
        <Text style={{ color: colors.statusDanger, fontSize: 13 }}>{`Inbox stream failed: ${inbox.error ?? "unknown error"}`}</Text>
      ) : null}
      {inbox.syncError ? (
        <Text style={{ color: colors.statusWarning, fontSize: 13 }}>{`Sync with agents: ${inbox.syncError}`}</Text>
      ) : null}

      {focused ? <InboxCard key={`focus-${focused.id}`} item={focused} focused {...cardProps} /> : null}

      {!inbox.loaded ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>Loading inbox...</Text>
      ) : visible.length === 0 && !focused ? (
        <View style={{ padding: 24, alignItems: "center", gap: 6 }}>
          <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: "600" }}>
            {filter === "unread" ? "All caught up" : `No ${FILTER_LABELS[filter].toLowerCase()} items`}
          </Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 13, textAlign: "center" }}>
            Approvals, questions, errors, and finished turns from your agents appear here.
          </Text>
        </View>
      ) : (
        <View style={{ gap: 10 }}>
          {visible.map((item) => (
            <InboxCard key={item.id} item={item} focused={false} {...cardProps} />
          ))}
        </View>
      )}
    </ScrollView>
  );
}

export function InboxScreen(props: PluginScreenProps) {
  return (
    <SafeBoundary
      fallback={
        <View style={{ flex: 1, padding: 24, backgroundColor: props.theme.colors.surface0 }}>
          <Text style={{ color: props.theme.colors.foreground }}>The inbox could not be shown.</Text>
        </View>
      }
    >
      <InboxScreenContent {...props} />
    </SafeBoundary>
  );
}

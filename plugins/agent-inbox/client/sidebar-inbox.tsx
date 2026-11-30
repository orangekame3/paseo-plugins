import type { PluginPopoverProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow, SidebarSeparator } from "@getpaseo/plugin/client/ui";
import type { ComponentType } from "react";
import { ScrollView, Text, View } from "react-native";
import { describeLocation, formatRelativeTime, KIND_PILL_LABELS, sidebarLabel } from "../shared/inbox-model";
import {
  ActionButton,
  KindIcon,
  KindPill,
  kindSidebarIcon,
  PermissionBox,
  Pill,
  SafeBoundary,
  sidebarIcon,
  toneColor,
  usePermissionResponder,
} from "./components";
import { useInbox, useInboxActions } from "./inbox-store";

export const INBOX_SCREEN_ID = "inbox";

type Text_ = string;

// ---------------------------------------------------------------------------
// Quick triage popover

const popovers = new Map<Text_, ComponentType<PluginPopoverProps>>();

/** One stable popover component per item so reopening does not remount a new type each press. */
function itemPopover(itemId: string): ComponentType<PluginPopoverProps> {
  let popover = popovers.get(itemId);
  if (!popover) {
    const ItemPopover = (props: PluginPopoverProps) => (
      <SafeBoundary>
        <ItemPopoverContent {...props} itemId={itemId} />
      </SafeBoundary>
    );
    ItemPopover.displayName = "AgentInboxPopover";
    popover = ItemPopover;
    popovers.set(itemId, popover);
    // Popover types for old items are not needed once the cache grows; keep it bounded.
    if (popovers.size > 200) {
      const oldest = popovers.keys().next().value;
      if (oldest !== undefined) popovers.delete(oldest);
    }
  }
  return popover;
}

function ItemPopoverContent({ itemId, theme, host, layout, close, openScreen }: PluginPopoverProps & { itemId: string }) {
  const inbox = useInbox(host.id);
  const actions = useInboxActions();
  const responder = usePermissionResponder();
  const colors = theme.colors;
  const item = inbox.items.find((candidate) => candidate.id === itemId) ?? null;
  const openInbox = () => {
    close();
    openScreen({ screenId: INBOX_SCREEN_ID, params: { focusItemId: itemId } });
  };

  if (!item) {
    return (
      <View style={{ padding: 16, gap: 12, minWidth: 260 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>
          {inbox.loaded ? "This item is no longer in the inbox." : "Loading inbox..."}
        </Text>
        <ActionButton
          label="Open Inbox"
          theme={theme}
          onPress={() => {
            close();
            openScreen({ screenId: INBOX_SCREEN_ID });
          }}
        />
      </View>
    );
  }

  const location = describeLocation(item);
  const isErrorText = item.kind === "error";
  return (
    <View style={{ padding: layout.compact ? 16 : 14, gap: 10, minWidth: 280, maxWidth: layout.compact ? undefined : 380 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <KindIcon kind={item.kind} theme={theme} size={22} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>
            {item.agentTitle}
          </Text>
          <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {`${item.title} · ${formatRelativeTime(item.updatedAt)}`}
          </Text>
        </View>
        <KindPill kind={item.kind} theme={theme} />
      </View>
      {location ? (
        <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {location}
        </Text>
      ) : null}
      {item.permission ? (
        <PermissionBox item={item} permission={item.permission} theme={theme} responder={responder} compact />
      ) : item.body || item.preview ? (
        <ScrollView style={{ maxHeight: layout.compact ? 260 : 220 }} nestedScrollEnabled>
          <Text selectable style={{ color: isErrorText ? toneColor("danger", theme) : colors.foreground, fontSize: 13, lineHeight: 19 }}>
            {item.kind === "question" && item.preview ? item.preview : item.body || item.preview}
          </Text>
          {item.kind === "question" && item.body && item.body !== item.preview ? (
            <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18, marginTop: 8 }}>
              {item.body}
            </Text>
          ) : null}
        </ScrollView>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {!item.read ? (
          <ActionButton
            label="Mark read"
            theme={theme}
            compact
            onPress={() => {
              actions.markRead(item.id);
              close();
            }}
          />
        ) : null}
        <ActionButton label="Open in Inbox" theme={theme} compact variant="primary" onPress={openInbox} />
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Sidebar header item

function SidebarInboxContent({ theme, host, currentScreen, openScreen, openPopover }: PluginSidebarItemProps) {
  const inbox = useInbox(host.id);
  const onInbox = currentScreen?.screenId === INBOX_SCREEN_ID;
  const focusedId = onInbox ? currentScreen?.params?.focusItemId : undefined;
  const unread = inbox.counts.unread;

  const trailing =
    unread > 0 ? (
      <Pill label={unread > 99 ? "99+" : String(unread)} tone={inbox.badgeTone} theme={theme} strong />
    ) : inbox.status === "error" ? (
      <Pill label="Offline" tone="muted" theme={theme} />
    ) : undefined;

  const inboxIcon = sidebarIcon("Inbox", inbox.topKind && inbox.topKind !== "completed" ? toneColor(inbox.badgeTone, theme) : null);
  const rows = inbox.sidebarItems;

  return (
    <>
      <SidebarRow
        id="inbox"
        label="Inbox"
        icon={inboxIcon}
        active={onInbox && !focusedId}
        onPress={() => openScreen({ screenId: INBOX_SCREEN_ID })}
        trailing={trailing}
      />
      {rows.map((item) => (
        <SidebarRow
          key={item.id}
          id={`item-${item.id}`}
          label={sidebarLabel(item)}
          icon={kindSidebarIcon(item.kind, theme)}
          active={focusedId === item.id}
          onPress={() => openPopover(itemPopover(item.id))}
          trailing={<KindPill kind={item.kind} theme={theme} label={KIND_PILL_LABELS[item.kind]} />}
        />
      ))}
      {rows.length > 0 ? <SidebarSeparator /> : null}
    </>
  );
}

export function SidebarInbox(props: PluginSidebarItemProps) {
  return (
    <SafeBoundary
      fallback={<SidebarRow id="inbox" label="Inbox" onPress={() => props.openScreen({ screenId: INBOX_SCREEN_ID })} />}
    >
      <SidebarInboxContent {...props} />
    </SafeBoundary>
  );
}

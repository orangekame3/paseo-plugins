import type { PluginPopoverProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow, SidebarSeparator } from "@getpaseo/plugin/client/ui";
import type { ComponentType } from "react";
import { Text, View } from "react-native";
import { describeLocation, describeModel, selectSidebarBots, type FleetBot } from "../shared/fleet-model";
import {
  ActionButton,
  BotAvatar,
  PermissionBox,
  Pill,
  SafeBoundary,
  sidebarIconFor,
  StatePill,
  usePermissionResponder,
} from "./components";
import { useBotFleet } from "./fleet-store";

export const FLEET_SCREEN_ID = "fleet";

type Text_ = string;

function shorten(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function sidebarLabel(bot: FleetBot): string {
  return shorten(bot.profileMatched ? `${bot.profileName}: ${bot.title}` : bot.title, 42);
}

function trailingLabel(bot: FleetBot): string {
  if (bot.pendingPermissions.length > 0) return "Approve";
  if (bot.state === "needs_attention") return bot.attentionReason === "finished" ? "Done" : "Check";
  if (bot.state === "error") return "Error";
  if (bot.state === "working") return "Working";
  return "Idle";
}

// ---------------------------------------------------------------------------
// Quick triage popover

const popovers = new Map<Text_, ComponentType<PluginPopoverProps>>();

/** One stable popover component per agent so reopening does not remount a new type each press. */
function botPopover(agentId: string): ComponentType<PluginPopoverProps> {
  let popover = popovers.get(agentId);
  if (!popover) {
    const BotPopover = (props: PluginPopoverProps) => (
      <SafeBoundary>
        <BotPopoverContent {...props} agentId={agentId} />
      </SafeBoundary>
    );
    BotPopover.displayName = "BotFleetPopover";
    popover = BotPopover;
    popovers.set(agentId, popover);
  }
  return popover;
}

function BotPopoverContent({ agentId, theme, host, layout, close, openScreen }: PluginPopoverProps & { agentId: string }) {
  const fleet = useBotFleet(host.id);
  const responder = usePermissionResponder();
  const colors = theme.colors;
  const bot = fleet.bots.find((candidate) => candidate.id === agentId) ?? null;
  const openFleet = () => {
    close();
    openScreen({ screenId: FLEET_SCREEN_ID, params: { focusAgentId: agentId } });
  };

  if (!bot) {
    return (
      <View style={{ padding: 16, gap: 12, minWidth: 260 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>
          {fleet.status === "loading" ? "Loading agent..." : "This agent is no longer active."}
        </Text>
        <ActionButton label="Open Bot Fleet" theme={theme} onPress={() => {
          close();
          openScreen({ screenId: FLEET_SCREEN_ID });
        }} />
      </View>
    );
  }

  const location = describeLocation(bot);
  return (
    <View style={{ padding: layout.compact ? 16 : 14, gap: 10, minWidth: 280, maxWidth: layout.compact ? undefined : 360 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <BotAvatar state={bot.state} theme={theme} size={26} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>
            {bot.title}
          </Text>
          <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {describeModel(bot)}
          </Text>
        </View>
        <StatePill state={bot.state} theme={theme} />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <Pill label={bot.profileName} tone={bot.profileMatched ? "info" : "muted"} theme={theme} />
        {bot.background ? <Pill label="Background" tone="muted" theme={theme} /> : null}
      </View>
      {location ? (
        <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {location}
        </Text>
      ) : null}
      {bot.state === "error" && bot.lastError ? (
        <Text numberOfLines={4} style={{ color: colors.statusDanger, fontSize: 12 }}>
          {bot.lastError}
        </Text>
      ) : null}
      {bot.pendingPermissions.slice(0, 1).map((request) => (
        <PermissionBox key={request.id} bot={bot} request={request} theme={theme} responder={responder} compact />
      ))}
      {bot.pendingPermissions.length > 1 ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {`${bot.pendingPermissions.length - 1} more request${bot.pendingPermissions.length > 2 ? "s" : ""} in Bot Fleet.`}
        </Text>
      ) : null}
      <ActionButton label="Open in Bot Fleet" theme={theme} onPress={openFleet} />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Sidebar header item

function SidebarBotsContent({ theme, host, currentScreen, openScreen, openPopover }: PluginSidebarItemProps) {
  const fleet = useBotFleet(host.id);
  const { counts, settings } = fleet;
  const onFleet = currentScreen?.screenId === FLEET_SCREEN_ID;
  const focusedId = onFleet ? currentScreen?.params?.focusAgentId : undefined;

  const trailing =
    counts.needsAttention > 0 ? (
      <Pill label={String(counts.needsAttention)} tone="warning" theme={theme} strong />
    ) : counts.error > 0 ? (
      <Pill label={String(counts.error)} tone="danger" theme={theme} strong />
    ) : counts.working > 0 ? (
      <Pill label={String(counts.working)} tone="info" theme={theme} />
    ) : fleet.status === "error" ? (
      <Pill label="Offline" tone="muted" theme={theme} />
    ) : undefined;

  const bots = settings.showSidebarBots
    ? selectSidebarBots(fleet.bots, { max: settings.maxSidebarBots, hideIdle: settings.hideIdleInSidebar })
    : [];

  return (
    <>
      <SidebarRow
        id="overview"
        label="Bot Fleet"
        icon={sidebarIconFor(fleet.top, theme)}
        active={onFleet && !focusedId}
        onPress={() => openScreen({ screenId: FLEET_SCREEN_ID })}
        trailing={trailing}
      />
      {bots.map((bot) => (
        <SidebarRow
          key={bot.id}
          id={`bot-${bot.id}`}
          label={sidebarLabel(bot)}
          icon={sidebarIconFor(bot.state, theme)}
          active={focusedId === bot.id}
          onPress={() => openPopover(botPopover(bot.id))}
          trailing={<StatePill state={bot.state} theme={theme} label={trailingLabel(bot)} />}
        />
      ))}
      {bots.length > 0 ? <SidebarSeparator /> : null}
    </>
  );
}

export function SidebarBots(props: PluginSidebarItemProps) {
  return (
    <SafeBoundary
      fallback={<SidebarRow id="overview" label="Bot Fleet" icon="Bot" onPress={() => props.openScreen({ screenId: FLEET_SCREEN_ID })} />}
    >
      <SidebarBotsContent {...props} />
    </SafeBoundary>
  );
}

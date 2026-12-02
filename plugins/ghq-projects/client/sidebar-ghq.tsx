import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { GHQ_SCREEN_ID } from "./repo-actions";

export function SidebarGhq({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="FolderGit2"
      label="GHQ Projects"
      active={currentScreen?.screenId === GHQ_SCREEN_ID}
      onPress={() => openScreen({ screenId: GHQ_SCREEN_ID })}
    />
  );
}

import type { PluginClientContext } from "@getpaseo/plugin/client";
import { messages } from "./client/messages";
import { RosterPanel } from "./client/roster-panel";
import { ROSTER_SCREEN, RosterScreen, RosterSidebarItem } from "./client/roster-screen";

export default function contribute(client: PluginClientContext) {
  client.addWorkspacePanel({
    id: "roster",
    title: messages.message("panel.title"),
    icon: "Users",
    Component: RosterPanel,
  });
  // The same roster as a full screen, one press away in the sidebar, for any project on the host.
  client.addScreen({ id: ROSTER_SCREEN, title: messages.message("panel.title"), Component: RosterScreen });
  client.addSidebarHeaderItem({ id: "roster", title: messages.message("panel.title"), Component: RosterSidebarItem });
  client.addCommandCenterItem({
    id: "open-roster",
    title: messages.message("panel.open"),
    // Found by these words in any app language, not only the translated title.
    keywords: [
      "roster",
      "agent",
      "profile",
      "workflow",
      "ensemble",
      "로스터",
      "프로필",
      "에이전트",
      "앙상블",
      "ロスター",
      "プロファイル",
      "アンサンブル",
      "名册",
      "配置",
      "合奏",
    ],
    icon: "Users",
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("roster");
    },
  });
  return () => {};
}

import type { PluginClientContext } from "@getpaseo/plugin/client";
import { messages } from "./client/messages";
import { RosterPanel } from "./client/roster-panel";

export default function contribute(client: PluginClientContext) {
  client.addWorkspacePanel({
    id: "roster",
    title: messages.message("panel.title"),
    icon: "Users",
    Component: RosterPanel,
  });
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

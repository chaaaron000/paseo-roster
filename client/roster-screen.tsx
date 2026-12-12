import {
  useProjects,
  useTranslation,
  useWorkspaces,
  type PluginScreenProps,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, SettingsSelect, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { messages } from "./messages";
import { RosterView } from "./roster-panel";

type T = (key: string, options?: Record<string, unknown>) => string;

export const ROSTER_SCREEN = "roster";

/** The project last picked on the screen, kept while the app runs so reopening the screen returns to it. */
let lastPicked: string | null = null;

/**
 * The roster as a full screen, opened from the sidebar. A screen belongs to no workspace, so a
 * dropdown between the global and project profiles picks the project: the last one picked, else
 * the one worked in most recently.
 */
export function RosterScreen({ theme, layout, host }: PluginScreenProps) {
  const { t: typedT } = useTranslation(messages);
  const t = typedT as unknown as T;
  // Grouping by root path is how a query returns each project's path and name, not only its ref.
  const byRoot = { orderBy: "displayName", groupBy: (p: { rootPath: string; displayName: string }) => ({ key: p.rootPath, title: p.displayName }) } as const;
  const onHost = useProjects({ ...byRoot, hosts: [host.id] });
  const everywhere = useProjects(byRoot);
  // Fall back to every project if this host's id does not match the ids the projects carry.
  const projects = onHost.length > 0 ? onHost : everywhere;

  const recentQuery = {
    where: (w: { background: boolean }) => !w.background,
    orderBy: ["lastPromptAt", "desc"],
    groupBy: (w: { projectRootPath: string }) => w.projectRootPath,
  } as const;
  const recentOnHost = useWorkspaces({ ...recentQuery, hosts: [host.id] });
  const recentEverywhere = useWorkspaces(recentQuery);
  const recent = recentOnHost.length > 0 ? recentOnHost : recentEverywhere;

  const [picked, setPicked] = useState<string | null>(lastPicked);
  const pick = (root: string) => {
    lastPicked = root;
    setPicked(root);
  };

  const roots = new Set(projects.map((p) => p.key));
  const cwd =
    (picked && roots.has(picked) ? picked : null) ??
    recent.map((g) => g.key).find((root) => roots.has(root)) ??
    projects[0]?.key ??
    null;

  const header =
    projects.length > 0 && cwd ? (
      <SettingsSection title={t("screen.project")}>
        <SettingsCard>
          <SettingsSelect
            label={t("screen.pick")}
            hint={cwd}
            value={cwd}
            options={projects.map((p) => ({ label: p.title ?? p.key, value: p.key }))}
            onValueChange={pick}
          />
        </SettingsCard>
      </SettingsSection>
    ) : null;

  return <RosterView theme={theme} layout={layout} cwd={cwd} header={header} />;
}

export function RosterSidebarItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="Users"
      active={currentScreen?.screenId === ROSTER_SCREEN}
      onPress={() => openScreen({ screenId: ROSTER_SCREEN })}
    />
  );
}

import { useRpc, useTranslation, useWorkspace, type PluginHostProps, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import {
  Markdown,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  useToast,
  type SettingsInputHandle,
} from "@getpaseo/plugin/client/ui";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { addWorkflowRule, loadRoster, type AgentSetupData, type RosterEnsemble, type RosterProfile } from "../shared/rpc";
import { EnsembleEditor } from "./ensemble-editor";
import { messages, wordEnsembleProblem, wordWarning } from "./messages";
import { ProfileEditor } from "./profile-editor";

type T = (key: string, options?: Record<string, unknown>) => string;

function summary(t: T, profile: RosterProfile): string {
  const none = t("summary.none");
  const parts = [
    profile.model ? `${profile.provider}/${profile.model}` : profile.provider,
    t("summary.mode", { value: profile.modeId ?? none }),
    t("summary.thinking", { value: profile.thinkingOptionId ?? none }),
  ];
  if (profile.scope === "override") {
    parts.push(t("summary.changed", { fields: profile.differs.map((d) => t(`field.${d.field}`)).join(", ") }));
  }
  if (profile.notes) parts.push(profile.notes.replace(/\s+/g, " ").trim());
  return parts.join(" · ");
}

/** A setup in a few words: the model (or harness), its thinking level, and a member's lens. */
function setupText(setup: AgentSetupData & { lens?: string; label?: string }): string {
  let text = setup.label ?? setup.model ?? setup.provider;
  if (setup.thinkingOptionId) text += ` ${setup.thinkingOptionId}`;
  if (setup.lens) text += ` (${setup.lens})`;
  return text;
}

function ensembleSummary(t: T, ensemble: RosterEnsemble): string {
  const parts = [t(`mode.${ensemble.mode}`), ensemble.members.map(setupText).join(", ") || t("ensembles.noMembers")];
  if (ensemble.mode !== "compare") {
    parts.push(ensemble.synthesizer ? t("ensembles.synthBy", { name: setupText(ensemble.synthesizer) }) : t("ensembles.synthSelf"));
  }
  if (ensemble.notes) parts.push(ensemble.notes.replace(/\s+/g, " ").trim());
  if (ensemble.problems.length > 0) {
    parts.push(t("ensembles.cannotRun", { reason: ensemble.problems.map((p) => wordEnsembleProblem(t, p)).join(" ") }));
  }
  return parts.join(" · ");
}

export function RosterPanel({ theme, layout, workspaceId }: PluginWorkspacePanelProps) {
  const cwd = useWorkspace(workspaceId, (workspace) => workspace.directory);
  return <RosterView theme={theme} layout={layout} cwd={cwd} />;
}

/**
 * The roster of the project at `cwd`: profiles, ensembles and workflow rules, with their editors.
 * Shown in a workspace panel and in the sidebar screen, which puts its project picker in `header`.
 */
export function RosterView({
  theme,
  layout,
  cwd,
  header,
}: Pick<PluginHostProps, "theme" | "layout"> & { cwd: string | null | undefined; header?: ReactNode }) {
  const { t: typedT } = useTranslation(messages);
  const t = typedT as unknown as T;
  const load = useRpc(loadRoster);
  const addRule = useRpc(addWorkflowRule);
  const queryClient = useQueryClient();
  const toast = useToast();
  const roster = useQuery({
    queryKey: ["roster", cwd],
    queryFn: () => load({ cwd: cwd! }),
    enabled: Boolean(cwd),
    // Keep showing the last project's roster while another loads, so the page does not jump.
    placeholderData: keepPreviousData,
  });

  // `editing.profile` is the profile being edited; null means a new project profile.
  const [editing, setEditing] = useState<{ profile: RosterProfile | null; key: number } | null>(null);
  // `editingEnsemble.ensemble` null means a new ensemble.
  const [editingEnsemble, setEditingEnsemble] = useState<{ ensemble: RosterEnsemble | null; key: number } | null>(null);
  const [rule, setRule] = useState("");
  const ruleInput = useRef<SettingsInputHandle>(null);

  const styles = useMemo(
    () => ({
      scroll: { flex: 1, backgroundColor: theme.colors.surface0 },
      content: { padding: layout.compact ? 16 : 24, gap: 24 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 13, marginBottom: 8 },
    }),
    [theme, layout.compact],
  );

  async function submitRule() {
    const text = rule.trim();
    if (!text || !cwd) return;
    try {
      await addRule({ cwd, rule: text });
      ruleInput.current?.replaceText("");
      setRule("");
      toast.show(t("workflow.added"), { variant: "success" });
      await queryClient.invalidateQueries({ queryKey: ["roster", cwd] });
    } catch (error) {
      toast.show((error as Error).message, { variant: "error" });
    }
  }

  if (!cwd) {
    return (
      <View style={[styles.scroll, styles.content]}>
        {header}
        <Text style={styles.muted}>{t(header ? "screen.noProject" : "panel.unavailable")}</Text>
      </View>
    );
  }

  const data = roster.data;
  const globalProfiles = data?.profiles.filter((p) => p.scope !== "project") ?? [];
  const projectProfiles = data?.profiles.filter((p) => p.scope === "project") ?? [];
  const edit = (profile: RosterProfile | null) => setEditing({ profile, key: Date.now() });
  const editEnsemble = (ensemble: RosterEnsemble | null) => setEditingEnsemble({ ensemble, key: Date.now() });

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      {data ? null : header}
      {roster.isPending ? <Text style={styles.muted}>{t("panel.loading")}</Text> : null}
      {roster.error ? (
        <SettingsCard>
          <SettingsRow label={t("panel.loadError")} error={(roster.error as Error).message} />
        </SettingsCard>
      ) : null}
      {data ? (
        <>
          <SettingsSection title={t("global.title")}>
            <Text style={styles.muted}>{t("global.description")}</Text>
            <SettingsCard>
              {globalProfiles.length === 0 ? (
                <SettingsRow label={t("global.empty")} hint={t("global.emptyHint")} />
              ) : (
                globalProfiles.map((profile) => (
                  <SettingsAction
                    key={profile.name}
                    label={profile.name}
                    hint={summary(t, profile)}
                    actionLabel={t("action.edit")}
                    onPress={() => edit(profile)}
                  />
                ))
              )}
            </SettingsCard>
          </SettingsSection>

          {header}

          <SettingsSection title={t("project.title")}>
            <Text style={styles.muted}>{t("project.description", { file: data.profilesFile })}</Text>
            <SettingsCard>
              {projectProfiles.map((profile) => (
                <SettingsAction
                  key={profile.name}
                  label={profile.name}
                  hint={summary(t, profile)}
                  actionLabel={t("action.edit")}
                  onPress={() => edit(profile)}
                />
              ))}
              <SettingsAction
                label={t("project.add")}
                hint={projectProfiles.length === 0 ? `${t("project.empty")} · ${t("project.addHint")}` : t("project.addHint")}
                actionLabel={t("action.add")}
                onPress={() => edit(null)}
              />
            </SettingsCard>
          </SettingsSection>

          <SettingsSection title={t("ensembles.title")}>
            <Text style={styles.muted}>{t("ensembles.description", { file: data.ensemblesFile })}</Text>
            <SettingsCard>
              {data.ensembles.map((ensemble) => (
                <SettingsAction
                  key={ensemble.name}
                  label={ensemble.name}
                  hint={ensembleSummary(t, ensemble)}
                  actionLabel={t("action.edit")}
                  onPress={() => editEnsemble(ensemble)}
                />
              ))}
              <SettingsAction
                label={t("ensembles.add")}
                hint={data.ensembles.length === 0 ? `${t("ensembles.empty")} · ${t("ensembles.addHint")}` : t("ensembles.addHint")}
                actionLabel={t("action.add")}
                onPress={() => editEnsemble(null)}
              />
            </SettingsCard>
          </SettingsSection>

          {data.warnings.length > 0 ? (
            <SettingsSection title={t("warnings.title")}>
              <SettingsCard>
                {data.warnings.map((warning, i) => (
                  <SettingsRow key={i} label={t("warnings.label")} error={wordWarning(t, warning)} />
                ))}
              </SettingsCard>
            </SettingsSection>
          ) : null}

          <SettingsSection title={t("workflow.title")}>
            <Text style={styles.muted}>{t("workflow.description", { file: data.workflowFile })}</Text>
            {data.workflow === "" ? <Text style={styles.muted}>{t("workflow.empty")}</Text> : <Markdown>{data.workflow}</Markdown>}
            <SettingsCard>
              <SettingsInput ref={ruleInput} label={t("workflow.newRule")} placeholder={t("workflow.placeholder")} onChangeText={setRule} />
              <SettingsAction
                label={t("workflow.append")}
                actionLabel={t("workflow.addRule")}
                disabled={rule.trim() === ""}
                onPress={submitRule}
              />
            </SettingsCard>
          </SettingsSection>
        </>
      ) : null}

      {editing ? (
        <ProfileEditor key={editing.key} open onClose={() => setEditing(null)} cwd={cwd} profile={editing.profile} theme={theme} />
      ) : null}
      {editingEnsemble && data ? (
        <EnsembleEditor
          key={editingEnsemble.key}
          open
          onClose={() => setEditingEnsemble(null)}
          cwd={cwd}
          ensemble={editingEnsemble.ensemble}
          theme={theme}
        />
      ) : null}
    </ScrollView>
  );
}

import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import {
  Modal,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  EDITABLE_FIELDS,
  loadCatalog,
  moveToGlobal,
  moveToProject,
  removeRosterProfile,
  setRosterProfile,
  type EditableField,
  type RosterProfile,
} from "../shared/rpc";
import { messages, wordProblem } from "./messages";

const FOLLOW_HOST = "__host__";
const NONE = "";

type Draft = Partial<Record<EditableField, string>>;
type Option = { label: string; value: string };
type CatalogItem = { id: string; label?: string };
type T = (key: string, options?: Record<string, unknown>) => string;

function initialDraft(profile: RosterProfile | null): Draft {
  if (!profile) return {};
  const draft: Draft = {};
  for (const field of EDITABLE_FIELDS) {
    const own = profile.scope === "project" || profile.differs.some((d) => d.field === field);
    const value = profile[field];
    if (own && typeof value === "string") draft[field] = value;
  }
  return draft;
}

function hostValueOf(profile: RosterProfile | null, field: EditableField): string | undefined {
  if (!profile || profile.scope === "project") return undefined;
  const differ = profile.differs.find((d) => d.field === field);
  const value = differ ? differ.host : profile[field];
  return typeof value === "string" ? value : undefined;
}

export interface ProfileEditorProps {
  open: boolean;
  onClose(): void;
  cwd: string;
  /** The profile to edit, or null to create a project profile. */
  profile: RosterProfile | null;
  theme: PluginTheme;
}

export function ProfileEditor({ open, onClose, cwd, profile, theme }: ProfileEditorProps) {
  const { t: typedT, locale } = useTranslation(messages);
  const t = typedT as unknown as T;
  const hostBased = profile !== null && profile.scope !== "project";
  const [draft, setDraft] = useState<Draft>(() => initialDraft(profile));
  const [newName, setNewName] = useState("");
  const [notes, setNotes] = useState(() => draftOrHost(initialDraft(profile), profile, "notes") ?? "");
  const [problems, setProblems] = useState<string[]>([]);
  const [canForce, setCanForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const queryClient = useQueryClient();
  const fetchCatalog = useRpc(loadCatalog);
  const save = useRpc(setRosterProfile);
  const remove = useRpc(removeRosterProfile);
  const toGlobal = useRpc(moveToGlobal);
  const toProject = useRpc(moveToProject);
  const [confirmMove, setConfirmMove] = useState(false);

  const effective = (field: EditableField) => draftOrHost(draft, profile, field);
  const provider = effective("provider");
  const catalog = useQuery({
    queryKey: ["roster-catalog", cwd, provider ?? ""],
    queryFn: () => fetchCatalog({ cwd, provider }),
    enabled: open,
    staleTime: 60_000,
  });
  const model = catalog.data?.models?.find((m) => m.id === effective("model"));
  const unavailable = new Set(catalog.data?.unavailable ?? []);

  const styles = useMemo(
    () => ({
      body: { gap: 16 },
      hint: { color: theme.colors.foregroundMuted, fontSize: 13 },
      notesBox: { gap: 8 },
      notesHeader: { flexDirection: "row" as const, justifyContent: "space-between" as const, alignItems: "center" as const },
      notesLabel: { color: theme.colors.foreground, fontSize: 14 },
      link: { color: theme.colors.foreground, fontSize: 13, textDecorationLine: "underline" as const },
      notes: {
        minHeight: 140,
        padding: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        color: theme.colors.foreground,
        fontSize: 14,
        lineHeight: 20,
        textAlignVertical: "top" as const,
      },
    }),
    [theme],
  );

  function clearResult() {
    setProblems([]);
    setCanForce(false);
    setConfirmMove(false);
  }

  function update(field: EditableField, value: string) {
    clearResult();
    setDraft((prev) => {
      const next = { ...prev };
      if (value === FOLLOW_HOST || value === NONE) delete next[field];
      else next[field] = value;
      return next;
    });
  }

  function changeNotes(text: string) {
    setNotes(text);
    const host = hostValueOf(profile, "notes");
    // A host profile's notes typed back to the host text, or cleared, follow the host again.
    update("notes", hostBased && (text === "" || text === host) ? FOLLOW_HOST : text);
  }

  function selectOptions(field: EditableField, ids: CatalogItem[] | null | undefined, noneLabel: string): Option[] {
    const current = draft[field];
    const options: Option[] = [
      hostBased
        ? { label: t("editor.followHost", { value: hostValueOf(profile, field) ?? t("editor.unset") }), value: FOLLOW_HOST }
        : { label: noneLabel, value: NONE },
    ];
    for (const item of ids ?? []) {
      let label = !item.label || item.label === item.id ? item.id : `${item.label} (${item.id})`;
      if (field === "provider" && unavailable.has(item.id)) label = t("editor.unavailable", { value: item.id });
      options.push({ label, value: item.id });
    }
    if (current && !options.some((o) => o.value === current)) options.push({ label: t("editor.notInCatalog", { value: current }), value: current });
    return options;
  }

  function selectFor(field: EditableField, ids: CatalogItem[] | null | undefined, noneLabel: string) {
    const host = hostValueOf(profile, field);
    const changed = hostBased && draft[field] !== undefined && draft[field] !== host;
    return (
      <SettingsSelect
        label={t(`field.${field}`)}
        hint={changed ? t("editor.hostValue", { value: host ?? t("editor.unset") }) : undefined}
        value={draft[field] ?? (hostBased ? FOLLOW_HOST : NONE)}
        options={selectOptions(field, ids, noneLabel)}
        onValueChange={(v) => update(field, v)}
      />
    );
  }

  async function submit(force: boolean) {
    const name = profile?.name ?? newName.trim();
    if (!name) {
      setProblems([t("error.emptyName")]);
      return;
    }
    const set: Draft = {};
    const unset: EditableField[] = [];
    for (const field of EDITABLE_FIELDS) {
      const value = draft[field];
      if (value === undefined || value === "") unset.push(field);
      else set[field] = value;
    }
    setBusy(true);
    try {
      const result = await save({ cwd, name, set, unset, force });
      if (!result.ok) {
        if (result.error) {
          setProblems([t(result.error.code === "empty-name" ? "error.emptyName" : "error.needsProvider", { name: result.error.name })]);
        } else {
          setProblems(result.problems.map((p) => wordProblem(t, p)));
          setCanForce(result.problems.length > 0);
        }
        return;
      }
      const done = t(`result.${result.scope ?? "override"}`, { name });
      toast.show(result.preserved === false ? `${done} ${t("result.rewritten")}` : done, { variant: "success" });
      await queryClient.invalidateQueries({ queryKey: ["roster", cwd] });
      onClose();
    } catch (error) {
      setProblems([(error as Error).message]);
    } finally {
      setBusy(false);
    }
  }

  async function removeEntry() {
    if (!profile) return;
    setBusy(true);
    try {
      const result = await remove({ cwd, name: profile.name });
      if (result.kind) {
        const done = t(result.kind === "override" ? "result.removedOverride" : "result.removedProject", { name: profile.name });
        toast.show(result.preserved ? done : `${done} ${t("result.rewritten")}`, { variant: "success" });
      }
      await queryClient.invalidateQueries({ queryKey: ["roster", cwd] });
      onClose();
    } catch (error) {
      setProblems([(error as Error).message]);
    } finally {
      setBusy(false);
    }
  }

  async function moveProfile() {
    if (!profile) return;
    const toHost = profile.scope === "project";
    setBusy(true);
    try {
      const result = await (toHost ? toGlobal : toProject)({ cwd, name: profile.name });
      if (!result.ok) {
        const key = { "not-project": "error.notProject", "not-host": "error.notHost", "name-taken": "error.nameTaken" }[
          result.error?.code as "not-project" | "not-host" | "name-taken"
        ];
        setProblems([key ? t(key, { name: profile.name }) : t("editor.notSaved")]);
        setConfirmMove(false);
        return;
      }
      const done = t(toHost ? "result.movedToGlobal" : "result.movedToProject", { name: profile.name });
      toast.show(result.preserved === false ? `${done} ${t("result.rewritten")}` : done, { variant: "success" });
      await queryClient.invalidateQueries({ queryKey: ["roster", cwd] });
      onClose();
    } catch (error) {
      setProblems([(error as Error).message]);
    } finally {
      setBusy(false);
    }
  }

  const initial = initialDraft(profile);
  const dirty = EDITABLE_FIELDS.some((field) => draft[field] !== initial[field]);
  const providerIds = catalog.data?.providers?.map((id) => ({ id })) ?? null;
  const notesHost = hostValueOf(profile, "notes");
  const notesChanged = hostBased && draft.notes !== undefined;

  return (
    <Modal
      title={profile ? t("editor.titleEdit", { name: profile.name }) : t("editor.titleNew")}
      open={open}
      onOpenChange={(next) => !next && onClose()}
    >
      <Modal.Content>
        <View style={styles.body}>
          <Text style={styles.hint}>{hostBased ? t("editor.hintHost") : t("editor.hintProject")}</Text>
          <SettingsSection title={t("editor.section")}>
            <SettingsCard>
              {profile ? null : (
                <SettingsInput label={t("editor.name")} placeholder={t("editor.namePlaceholder")} onChangeText={setNewName} />
              )}
              {selectFor("provider", providerIds, t("editor.chooseProvider"))}
              {selectFor("model", catalog.data?.models, t("editor.providerDefault"))}
              {selectFor("modeId", catalog.data?.modes, t("editor.providerDefault"))}
              {selectFor("thinkingOptionId", model?.thinkingOptions, t("editor.modelDefault"))}
            </SettingsCard>
          </SettingsSection>

          <View style={styles.notesBox}>
            <View style={styles.notesHeader}>
              <Text style={styles.notesLabel}>{t("field.notes")}</Text>
              {notesChanged ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setNotes(notesHost ?? "");
                    update("notes", FOLLOW_HOST);
                  }}
                >
                  <Text style={styles.link}>{t("editor.notesFollowHost")}</Text>
                </Pressable>
              ) : null}
            </View>
            <TextInput
              accessibilityLabel={t("field.notes")}
              accessibilityLanguage={locale}
              multiline
              value={notes}
              onChangeText={changeNotes}
              placeholder={t("editor.notesPlaceholder")}
              placeholderTextColor={theme.colors.foregroundMuted}
              style={styles.notes}
            />
            {notesChanged ? <Text style={styles.hint}>{t("editor.hostValue", { value: notesHost ?? t("editor.unset") })}</Text> : null}
          </View>

          {catalog.data?.error ? <Text style={styles.hint}>{t("editor.catalogError", { error: catalog.data.error })}</Text> : null}
          {problems.length > 0 ? (
            <SettingsCard>
              {problems.map((problem, i) => (
                <SettingsRow key={i} label={i === 0 ? t("editor.notSaved") : t("editor.problem")} error={problem} />
              ))}
            </SettingsCard>
          ) : null}
          <SettingsCard>
            <SettingsAction
              label={t("editor.save")}
              actionLabel={busy ? t("editor.saving") : t("editor.saveAction")}
              disabled={busy}
              onPress={() => submit(false)}
            />
            {canForce ? (
              <SettingsAction
                label={t("editor.force")}
                hint={t("editor.forceHint")}
                actionLabel={t("editor.forceAction")}
                disabled={busy}
                onPress={() => submit(true)}
              />
            ) : null}
            {profile ? (
              confirmMove ? (
                <SettingsAction
                  label={t("editor.confirmMove", { name: profile.name })}
                  hint={profile.scope === "project" ? t("editor.moveToGlobalHint") : t("editor.moveToProjectHint")}
                  actionLabel={t("editor.confirmAction")}
                  disabled={busy}
                  onPress={moveProfile}
                />
              ) : (
                <SettingsAction
                  label={profile.scope === "project" ? t("editor.moveToGlobal") : t("editor.moveToProject")}
                  hint={dirty ? t("editor.saveFirst") : profile.scope === "project" ? t("editor.moveToGlobalHint") : t("editor.moveToProjectHint")}
                  actionLabel={t("editor.moveAction")}
                  disabled={busy || dirty}
                  onPress={() => setConfirmMove(true)}
                />
              )
            ) : null}
            {profile && profile.scope !== "host" ? (
              <SettingsAction
                label={profile.scope === "override" ? t("editor.resetOverride") : t("editor.deleteProject")}
                actionLabel={profile.scope === "override" ? t("editor.resetAction") : t("editor.deleteAction")}
                disabled={busy}
                onPress={removeEntry}
              />
            ) : null}
          </SettingsCard>
        </View>
      </Modal.Content>
    </Modal>
  );
}

function draftOrHost(draft: Draft, profile: RosterProfile | null, field: EditableField): string | undefined {
  return draft[field] ?? hostValueOf(profile, field);
}

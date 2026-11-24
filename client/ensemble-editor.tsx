import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, useTranslation } from "@getpaseo/plugin/client";
import {
  Icon,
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
import { useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  loadCatalog,
  removeEnsemble,
  setEnsemble,
  type AgentSetupData,
  type EnsembleMemberData,
  type EnsembleModeId,
  type RosterEnsemble,
} from "../shared/rpc";
import { messages, wordEnsembleProblem, wordProblem } from "./messages";
import { ModePicker } from "./mode-picker";

const NONE = "";
const SELF = "__self__";
const CUSTOM = "__custom__";
const DEFAULT_MODE: EnsembleModeId = "synthesize";
/** Models a dropdown shows at once; about what fits in the window. */
const MODEL_LIST_LIMIT = 15;

type T = (key: string, options?: Record<string, unknown>) => string;
type Option = { label: string; value: string };
type CatalogItem = { id: string; label?: string };

/** A setup being edited; `provider` is "" until one is chosen. */
type Draft = Partial<AgentSetupData> & { lens?: string; label?: string };

/** One member row; `id` keeps each row's inputs attached to it when rows are removed. */
interface Row extends Draft {
  id: number;
  /** Whether the member's fields show, or only a one-line summary. */
  open: boolean;
}

function itemLabel(item: CatalogItem): string {
  return !item.label || item.label === item.id ? item.id : `${item.label} (${item.id})`;
}

/** Harness, model, permission mode and thinking level, each chosen from the host's catalog. */
function SetupFields({ cwd, value, onChange, t }: { cwd: string; value: Draft; onChange(patch: Draft): void; t: T }) {
  const fetchCatalog = useRpc(loadCatalog);
  const provider = value.provider || undefined;
  const catalog = useQuery({
    queryKey: ["roster-catalog", cwd, provider ?? ""],
    queryFn: () => fetchCatalog({ cwd, provider }),
    staleTime: 60_000,
  });
  const unavailable = new Set(catalog.data?.unavailable ?? []);
  const model = catalog.data?.models?.find((m) => m.id === value.model);
  const [modelQuery, setModelQuery] = useState("");
  // The app's dropdown does not scroll, so a long model list is cut off at the bottom of the
  // window. Past MODEL_LIST_LIMIT models, a search box narrows the list instead.
  const allModels = catalog.data?.models ?? [];
  const searchable = allModels.length > MODEL_LIST_LIMIT;
  const query = modelQuery.trim().toLowerCase();
  const shownModels = searchable
    ? allModels.filter((m) => query === "" || m.id.toLowerCase().includes(query) || m.label?.toLowerCase().includes(query)).slice(0, MODEL_LIST_LIMIT)
    : allModels;
  // The chosen model stays in the list even when the search leaves it out.
  if (model && !shownModels.includes(model)) shownModels.unshift(model);

  function options(current: string | undefined, items: CatalogItem[] | null | undefined, none: string, mark?: (id: string) => string): Option[] {
    const out: Option[] = [{ label: none, value: NONE }];
    for (const item of items ?? []) out.push({ label: mark ? mark(item.id) : itemLabel(item), value: item.id });
    if (current && !out.some((o) => o.value === current)) out.push({ label: t("editor.notInCatalog", { value: current }), value: current });
    return out;
  }

  const providers = (catalog.data?.providers ?? []).map((id) => ({ id }));
  return (
    <>
      <SettingsSelect
        label={t("field.provider")}
        value={value.provider ?? NONE}
        options={options(value.provider, providers, t("editor.chooseProvider"), (id) =>
          unavailable.has(id) ? t("editor.unavailable", { value: id }) : id,
        )}
        // A new harness has its own models, modes and thinking levels.
        onValueChange={(v) => onChange({ provider: v, model: undefined, modeId: undefined, thinkingOptionId: undefined })}
      />
      {value.provider ? (
        <>
          {searchable ? (
            <SettingsInput
              label={t("ensembleEditor.findModel")}
              hint={t("ensembleEditor.findModelHint", { count: allModels.length, shown: MODEL_LIST_LIMIT })}
              placeholder={t("ensembleEditor.findModelPlaceholder")}
              onChangeText={setModelQuery}
            />
          ) : null}
          <SettingsSelect
            label={t("field.model")}
            value={value.model ?? NONE}
            options={options(value.model, shownModels, t("editor.providerDefault"))}
            onValueChange={(v) => onChange({ model: v || undefined, thinkingOptionId: undefined })}
          />
          <SettingsSelect
            // Not "mode": the ensemble has a mode of its own in the same dialog.
            label={t("ensembleEditor.permissionMode")}
            hint={t("ensembleEditor.modeHint")}
            value={value.modeId ?? NONE}
            options={options(value.modeId, catalog.data?.modes, t("editor.providerDefault"))}
            onValueChange={(v) => onChange({ modeId: v || undefined })}
          />
          <SettingsSelect
            label={t("field.thinkingOptionId")}
            value={value.thinkingOptionId ?? NONE}
            options={options(value.thinkingOptionId, model?.thinkingOptions, t("editor.modelDefault"))}
            onValueChange={(v) => onChange({ thinkingOptionId: v || undefined })}
          />
        </>
      ) : null}
      {catalog.data?.error ? <SettingsRow label={t("editor.catalogError", { error: catalog.data.error })} /> : null}
    </>
  );
}

/** The setup as the file stores it: empty fields dropped. */
function cleanSetup(draft: Draft): AgentSetupData {
  const out: AgentSetupData = { provider: draft.provider! };
  if (draft.model) out.model = draft.model;
  if (draft.modeId) out.modeId = draft.modeId;
  if (draft.thinkingOptionId) out.thinkingOptionId = draft.thinkingOptionId;
  return out;
}

export interface EnsembleEditorProps {
  open: boolean;
  onClose(): void;
  cwd: string;
  /** The ensemble to edit, or null to create one. */
  ensemble: RosterEnsemble | null;
  theme: PluginTheme;
}

export function EnsembleEditor({ open, onClose, cwd, ensemble, theme }: EnsembleEditorProps) {
  const { t: typedT, locale } = useTranslation(messages);
  const t = typedT as unknown as T;
  const nextId = useRef(0);
  // Saved members start folded to a summary; a new, empty member starts open.
  const row = (member: Draft, open: boolean): Row => ({ ...member, id: nextId.current++, open });
  const [name, setName] = useState("");
  const [mode, setMode] = useState<EnsembleModeId>(ensemble?.mode ?? DEFAULT_MODE);
  const [synthChoice, setSynthChoice] = useState(ensemble?.synthesizer ? CUSTOM : SELF);
  const [synth, setSynth] = useState<Draft>(ensemble?.synthesizer ?? {});
  const [notes, setNotes] = useState(ensemble?.notes ?? "");
  const [rows, setRows] = useState<Row[]>(() =>
    ensemble ? ensemble.members.map((m) => row(m, false)) : [row({}, true), row({}, true)],
  );
  const [problems, setProblems] = useState<string[]>([]);
  const [canForce, setCanForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const toast = useToast();
  const queryClient = useQueryClient();
  const save = useRpc(setEnsemble);
  const remove = useRpc(removeEnsemble);

  const styles = useMemo(
    () => ({
      body: { gap: 16 },
      hint: { color: theme.colors.foregroundMuted, fontSize: 13 },
      notesBox: { gap: 8 },
      notesLabel: { color: theme.colors.foreground, fontSize: 14 },
      notes: {
        minHeight: 90,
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
      toggle: { flexDirection: "row" as const, alignItems: "center" as const, gap: 4, paddingVertical: 2 },
      toggleText: { color: theme.colors.foregroundMuted, fontSize: 13 },
      toggleAll: { flexDirection: "row" as const, justifyContent: "flex-end" as const },
    }),
    [theme],
  );

  function setOpen(ids: number[] | "all", open: boolean) {
    setRows((prev) => prev.map((r) => (ids === "all" || ids.includes(r.id) ? { ...r, open } : r)));
  }

  /** The member in a few words, for its folded summary. */
  function memberSummary(r: Row): { title: string; detail: string } {
    if (!r.provider) return { title: t("ensembleEditor.noHarness"), detail: t("ensembleEditor.expandToEdit") };
    const detail = [r.model ? `${r.provider}/${r.model}` : r.provider];
    if (r.modeId) detail.push(t("ensembleEditor.summaryPermission", { value: r.modeId }));
    if (r.thinkingOptionId) detail.push(t("summary.thinking", { value: r.thinkingOptionId }));
    if (r.lens?.trim()) detail.push(t("ensembleEditor.summaryLens", { value: r.lens.trim() }));
    return { title: r.label?.trim() || r.model || r.provider, detail: detail.join(" · ") };
  }

  /** A fold control: `text` is what it shows, `label` what a screen reader says. */
  function toggle(open: boolean, onPress: () => void, label: string, text = open ? t("ensembleEditor.collapse") : t("ensembleEditor.expand")) {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }} onPress={onPress} style={styles.toggle}>
        <Text style={styles.toggleText}>{text}</Text>
        <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={theme.colors.foregroundMuted} />
      </Pressable>
    );
  }

  function changed() {
    setProblems([]);
    setCanForce(false);
    setConfirmDelete(false);
  }

  function updateRow(id: number, patch: Draft) {
    changed();
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  async function submit(force: boolean) {
    const target = ensemble?.name ?? name.trim();
    if (!target) {
      setProblems([t("ensembleProblem.emptyName")]);
      return;
    }
    const chosen = rows.filter((r) => r.provider);
    if (chosen.length < rows.length) {
      setProblems([t("ensembleProblem.noProvider")]);
      setOpen(
        rows.filter((r) => !r.provider).map((r) => r.id),
        true,
      );
      return;
    }
    if (synthChoice === CUSTOM && !synth.provider) {
      setProblems([t("ensembleProblem.noSynthProvider")]);
      return;
    }
    const members: EnsembleMemberData[] = chosen.map((r) => ({
      ...cleanSetup(r),
      ...(r.lens?.trim() ? { lens: r.lens.trim() } : {}),
      ...(r.label?.trim() ? { label: r.label.trim() } : {}),
    }));
    const custom = synthChoice === CUSTOM;
    const unset: ("synthesizer" | "notes")[] = [];
    if (!custom) unset.push("synthesizer");
    if (notes.trim() === "") unset.push("notes");
    setBusy(true);
    try {
      const result = await save({
        cwd,
        name: target,
        set: {
          members,
          mode,
          ...(custom ? { synthesizer: cleanSetup(synth) } : {}),
          ...(notes.trim() !== "" ? { notes } : {}),
        },
        unset,
        force,
      });
      if (!result.ok) {
        if (result.error) setProblems([t("ensembleProblem.emptyName")]);
        else {
          setProblems([
            ...result.problems.map((p) => wordEnsembleProblem(t, p)),
            ...result.setupProblems.map((p) =>
              p.member === undefined
                ? t("ensembleProblem.inSynthesizer", { problem: wordProblem(t, p.problem) })
                : t("ensembleProblem.inMember", { n: p.member + 1, problem: wordProblem(t, p.problem) }),
            ),
          ]);
          setCanForce(result.problems.length === 0 && result.setupProblems.length > 0);
          // Open the members the problems are about, so their fields can be fixed.
          setOpen(
            result.setupProblems.flatMap((p) => (p.member === undefined ? [] : [chosen[p.member].id])),
            true,
          );
        }
        return;
      }
      const done = t(result.created ? "ensembleResult.created" : "ensembleResult.updated", { name: target });
      toast.show(result.preserved === false ? `${done} ${t("result.rewritten")}` : done, { variant: "success" });
      await queryClient.invalidateQueries({ queryKey: ["roster", cwd] });
      onClose();
    } catch (error) {
      setProblems([(error as Error).message]);
    } finally {
      setBusy(false);
    }
  }

  async function deleteEnsemble() {
    if (!ensemble) return;
    setBusy(true);
    try {
      const result = await remove({ cwd, name: ensemble.name });
      if (result.removed) {
        const done = t("ensembleResult.removed", { name: ensemble.name });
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

  const synthOptions = [
    { label: t("ensembleEditor.synthSelf"), value: SELF },
    { label: t("ensembleEditor.synthCustom"), value: CUSTOM },
  ];

  return (
    <Modal
      title={ensemble ? t("ensembleEditor.titleEdit", { name: ensemble.name }) : t("ensembleEditor.titleNew")}
      open={open}
      onOpenChange={(next) => !next && onClose()}
    >
      <Modal.Content>
        <View style={styles.body}>
          <Text style={styles.hint}>{t("ensembleEditor.hint")}</Text>
          <SettingsSection title={t("ensembleEditor.section")}>
            {ensemble ? null : (
              <SettingsCard>
                <SettingsInput
                  label={t("ensembleEditor.name")}
                  placeholder={t("ensembleEditor.namePlaceholder")}
                  onChangeText={(text) => {
                    changed();
                    setName(text);
                  }}
                />
              </SettingsCard>
            )}
            <ModePicker
              value={mode}
              onChange={(value) => {
                changed();
                setMode(value);
              }}
              theme={theme}
              t={t}
            />
          </SettingsSection>

          {rows.length > 1 ? (
            <View style={styles.toggleAll}>
              {(() => {
                const anyOpen = rows.some((r) => r.open);
                const text = anyOpen ? t("ensembleEditor.collapseAll") : t("ensembleEditor.expandAll");
                return toggle(anyOpen, () => setOpen("all", !anyOpen), text, text);
              })()}
            </View>
          ) : null}

          {rows.map((r, i) => {
            const summary = memberSummary(r);
            const title = t("ensembleEditor.member", { n: i + 1 });
            return (
              <SettingsSection key={r.id} title={title} trailing={toggle(r.open, () => setOpen([r.id], !r.open), title)}>
                <SettingsCard>
                  {r.open ? (
                    <>
                      <SetupFields cwd={cwd} value={r} onChange={(patch) => updateRow(r.id, patch)} t={t} />
                      <SettingsInput
                        label={t("ensembleEditor.lens")}
                        placeholder={t("ensembleEditor.lensPlaceholder")}
                        initialValue={r.lens ?? ""}
                        onChangeText={(text) => updateRow(r.id, { lens: text })}
                      />
                      <SettingsInput
                        label={t("ensembleEditor.label")}
                        placeholder={r.model ?? r.provider ?? ""}
                        initialValue={r.label ?? ""}
                        onChangeText={(text) => updateRow(r.id, { label: text })}
                      />
                      <SettingsAction
                        label={t("ensembleEditor.removeMember", { n: i + 1 })}
                        actionLabel={t("ensembleEditor.removeAction")}
                        disabled={busy}
                        onPress={() => {
                          changed();
                          setRows((prev) => prev.filter((x) => x.id !== r.id));
                        }}
                      />
                    </>
                  ) : (
                    <SettingsAction
                      label={summary.title}
                      hint={summary.detail}
                      actionLabel={t("ensembleEditor.edit")}
                      onPress={() => setOpen([r.id], true)}
                    />
                  )}
                </SettingsCard>
              </SettingsSection>
            );
          })}
          <SettingsCard>
            <SettingsAction
              label={t("ensembleEditor.addMember")}
              hint={t("ensembleEditor.addMemberHint")}
              actionLabel={t("action.add")}
              disabled={busy}
              onPress={() => {
                changed();
                setRows((prev) => [...prev, row({}, true)]);
              }}
            />
          </SettingsCard>

          <SettingsSection title={t("ensembleEditor.synthesizer")}>
            <SettingsCard>
              <SettingsSelect
                label={t("ensembleEditor.synthesizer")}
                hint={mode === "compare" ? t("ensembleEditor.noSynthesis") : undefined}
                value={synthChoice}
                options={synthOptions}
                onValueChange={(value) => {
                  changed();
                  setSynthChoice(value);
                }}
              />
              {synthChoice === CUSTOM ? (
                <SetupFields
                  cwd={cwd}
                  value={synth}
                  onChange={(patch) => {
                    changed();
                    setSynth((prev) => ({ ...prev, ...patch }));
                  }}
                  t={t}
                />
              ) : null}
            </SettingsCard>
          </SettingsSection>

          <View style={styles.notesBox}>
            <Text style={styles.notesLabel}>{t("field.notes")}</Text>
            <TextInput
              accessibilityLabel={t("field.notes")}
              accessibilityLanguage={locale}
              multiline
              value={notes}
              onChangeText={(text: string) => {
                changed();
                setNotes(text);
              }}
              placeholder={t("ensembleEditor.notesPlaceholder")}
              placeholderTextColor={theme.colors.foregroundMuted}
              style={styles.notes}
            />
          </View>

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
            {ensemble ? (
              <SettingsAction
                label={confirmDelete ? t("ensembleEditor.confirmDelete", { name: ensemble.name }) : t("ensembleEditor.delete")}
                hint={t("ensembleEditor.deleteHint")}
                actionLabel={t("editor.deleteAction")}
                disabled={busy}
                onPress={confirmDelete ? deleteEnsemble : () => setConfirmDelete(true)}
              />
            ) : null}
          </SettingsCard>
        </View>
      </Modal.Content>
    </Modal>
  );
}

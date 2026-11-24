/**
 * Pure ensemble logic: named groups of agents that get the same request, and
 * the briefs each step of a run sends.
 *
 * An ensemble lives in `<root>/.paseo/roster/ensembles.toml` as `[[ensembles]]`
 * tables. Each member is its own agent setup, independent of the agent profiles:
 * a harness (provider), a model, and optionally a mode, a thinking level, a lens
 * (an angle for that member only) and a label. The synthesizer, when set, is a
 * setup of the same kind; left out, the agent that starts the run synthesizes.
 */
import type { LaunchArgs } from "./roster.ts";
import { nameKey, RosterError } from "./roster.ts";

export const ENSEMBLE_MODES = ["compare", "harvest", "synthesize", "council"] as const;
export type EnsembleMode = (typeof ENSEMBLE_MODES)[number];
export const DEFAULT_MODE: EnsembleMode = "synthesize";

export const ENSEMBLE_FIELDS = ["mode", "members", "synthesizer", "notes"] as const;
export type EnsembleField = (typeof ENSEMBLE_FIELDS)[number];

/** Which agent to start: the same fields an agent profile has. */
export interface AgentSetup {
  provider: string;
  model?: string;
  modeId?: string;
  thinkingOptionId?: string;
}

export interface MemberConfig extends AgentSetup {
  lens?: string;
  label?: string;
}

/** One `[[ensembles]]` table. Unknown keys are kept. */
export interface EnsembleEntry {
  name: string;
  members?: unknown;
  mode?: unknown;
  synthesizer?: unknown;
  notes?: unknown;
  [key: string]: unknown;
}

export interface EnsembleValues {
  members?: MemberConfig[];
  mode?: EnsembleMode;
  synthesizer?: AgentSetup;
  notes?: string;
}

export interface EnsembleMember extends MemberConfig {
  /** Unique within the run: the label, else the model (or harness), numbered when repeated. */
  label: string;
  /** Folder name for the member's output, unique case-insensitively. */
  slug: string;
}

export type EnsembleProblem =
  | { code: "bad-member"; index: number }
  | { code: "too-few-members" }
  | { code: "bad-mode"; mode: string }
  | { code: "bad-synthesizer" };

export interface ResolvedEnsemble {
  name: string;
  mode: EnsembleMode;
  members: EnsembleMember[];
  synthesizer?: AgentSetup;
  notes?: string;
  /** Why the ensemble cannot run as written; empty when it can. Catalog checks come on top. */
  problems: EnsembleProblem[];
}

export function formatEnsembleProblem(p: EnsembleProblem): string {
  switch (p.code) {
    case "bad-member":
      return `members[${p.index}] must be a table with at least a "provider".`;
    case "too-few-members":
      return "An ensemble needs at least two members.";
    case "bad-mode":
      return `Unknown mode "${p.mode}"; use one of ${ENSEMBLE_MODES.join(", ")}.`;
    case "bad-synthesizer":
      return 'synthesizer must be a table with at least a "provider", or left out.';
  }
}

export function isMode(value: unknown): value is EnsembleMode {
  return typeof value === "string" && (ENSEMBLE_MODES as readonly string[]).includes(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** An agent setup from a TOML table, or null when it has no provider. */
export function readSetup(raw: unknown): AgentSetup | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const table = raw as Record<string, unknown>;
  const provider = text(table.provider);
  if (!provider) return null;
  const setup: AgentSetup = { provider };
  for (const key of ["model", "modeId", "thinkingOptionId"] as const) {
    const value = text(table[key]);
    if (value) setup[key] = value;
  }
  return setup;
}

function readMember(raw: unknown): MemberConfig | null {
  const setup = readSetup(raw);
  if (!setup) return null;
  const table = raw as Record<string, unknown>;
  const lens = text(table.lens);
  const label = text(table.label);
  return { ...setup, ...(lens ? { lens } : {}), ...(label ? { label } : {}) };
}

/** The members as written, for an editor; entries without a provider are left out (`resolveMembers` reports them). */
export function normalizeMembers(raw: unknown): MemberConfig[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(readMember).filter((m): m is MemberConfig => m !== null);
}

/** `provider/model` when a model is set, else the provider: the form `create_agent` takes. */
export function setupName(setup: AgentSetup): string {
  return setup.model ? `${setup.provider}/${setup.model}` : setup.provider;
}

export function setupLaunch(setup: AgentSetup): LaunchArgs {
  const settings: LaunchArgs["settings"] = {};
  if (setup.modeId) settings.modeId = setup.modeId;
  if (setup.thinkingOptionId) settings.thinkingOptionId = setup.thinkingOptionId;
  return { provider: setupName(setup), settings };
}

/** A folder name that is safe on every platform; never empty. */
export function slugify(value: string, fallback: string): string {
  const slug = value
    .normalize("NFC")
    .replace(/[\\/:*?"<>|\u0000-\u001f\s]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return slug === "" ? fallback : slug.slice(0, 60);
}

/** Members with unique labels and folder names, and the entries that are not members. */
export function resolveMembers(raw: unknown): { members: EnsembleMember[]; problems: EnsembleProblem[] } {
  const problems: EnsembleProblem[] = [];
  const members: EnsembleMember[] = [];
  const specs = Array.isArray(raw) ? raw : [];
  if (raw !== undefined && !Array.isArray(raw)) problems.push({ code: "bad-member", index: 0 });
  const labels = new Set<string>();
  const slugs = new Set<string>();
  specs.forEach((spec, index) => {
    const member = readMember(spec);
    if (!member) {
      problems.push({ code: "bad-member", index });
      return;
    }
    const base = member.label ?? member.model ?? member.provider;
    let label = base;
    for (let n = 2; labels.has(nameKey(label)); n++) label = `${base} ${n}`;
    labels.add(nameKey(label));
    const slugBase = slugify(label, `member-${index + 1}`);
    let slug = slugBase;
    for (let n = 2; slugs.has(slug.toLowerCase()); n++) slug = `${slugBase}-${n}`;
    slugs.add(slug.toLowerCase());
    members.push({ ...member, label, slug });
  });
  if (specs.length < 2) problems.push({ code: "too-few-members" });
  return { members, problems };
}

export function resolveEnsemble(entry: EnsembleEntry): ResolvedEnsemble {
  const { members, problems } = resolveMembers(entry.members);
  let mode: EnsembleMode = DEFAULT_MODE;
  if (entry.mode !== undefined) {
    if (isMode(entry.mode)) mode = entry.mode;
    else problems.push({ code: "bad-mode", mode: String(entry.mode) });
  }
  let synthesizer: AgentSetup | undefined;
  if (entry.synthesizer !== undefined) {
    const setup = readSetup(entry.synthesizer);
    if (setup) synthesizer = setup;
    else problems.push({ code: "bad-synthesizer" });
  }
  const notes = text(entry.notes) ? (entry.notes as string) : undefined;
  return { name: entry.name, mode, members, ...(synthesizer ? { synthesizer } : {}), ...(notes ? { notes } : {}), problems };
}

export function resolveEnsembles(entries: EnsembleEntry[]): ResolvedEnsemble[] {
  const seen = new Set<string>();
  const out: ResolvedEnsemble[] = [];
  for (const entry of entries) {
    if (typeof entry.name !== "string" || entry.name.trim() === "") continue;
    const key = nameKey(entry.name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(resolveEnsemble(entry));
  }
  return out;
}

export function findEnsemble(ensembles: ResolvedEnsemble[], name: string): ResolvedEnsemble | undefined {
  const key = nameKey(name);
  return ensembles.find((e) => nameKey(e.name) === key);
}

function findEntryIndex(entries: EnsembleEntry[], name: string): number {
  const key = nameKey(name);
  return entries.findIndex((e) => typeof e.name === "string" && nameKey(e.name) === key);
}

/** A setup with empty fields dropped and keys in a fixed order, as the file stores it. */
function storedSetup<T extends AgentSetup & { lens?: string; label?: string }>(setup: T): T {
  const out: Record<string, string> = { provider: setup.provider.trim() };
  for (const key of ["model", "modeId", "thinkingOptionId", "lens", "label"] as const) {
    const value = setup[key]?.trim();
    if (value) out[key] = value;
  }
  return out as unknown as T;
}

/**
 * Create or change an ensemble. Fields not in `set` keep their value; `unset`
 * drops fields. The caller checks the result with `resolveEnsemble` and the catalog.
 */
export function setEnsembleEntry(
  entries: EnsembleEntry[],
  name: string,
  set: EnsembleValues,
  unset: EnsembleField[] = [],
): { entries: EnsembleEntry[]; entry: EnsembleEntry; created: boolean } {
  if (name.trim() === "") throw new RosterError("empty-name", "name must not be empty");
  const index = findEntryIndex(entries, name);
  const entry: EnsembleEntry = index >= 0 ? { ...entries[index] } : { name: name.trim() };
  if (set.mode !== undefined) entry.mode = set.mode;
  if (set.members !== undefined) entry.members = set.members.map(storedSetup);
  if (set.synthesizer !== undefined) entry.synthesizer = storedSetup(set.synthesizer);
  if (set.notes !== undefined) entry.notes = set.notes;
  for (const field of unset) delete entry[field];
  const next = entries.slice();
  if (index >= 0) next[index] = entry;
  else next.push(entry);
  return { entries: next, entry, created: index < 0 };
}

export function removeEnsembleEntry(entries: EnsembleEntry[], name: string): { entries: EnsembleEntry[]; removed: string | null } {
  const index = findEntryIndex(entries, name);
  if (index < 0) return { entries, removed: null };
  const next = entries.slice();
  const [entry] = next.splice(index, 1);
  return { entries: next, removed: entry.name };
}

/** `provider/model, mode m, thinking t` for agents. */
export function formatSetup(setup: AgentSetup): string {
  const parts = [setupName(setup)];
  if (setup.modeId) parts.push(`mode ${setup.modeId}`);
  if (setup.thinkingOptionId) parts.push(`thinking ${setup.thinkingOptionId}`);
  return parts.join(", ");
}

function formatMember(m: EnsembleMember): string {
  const extra = [formatSetup(m), m.lens ? `lens: ${m.lens}` : ""].filter(Boolean);
  return `${m.label} (${extra.join("; ")})`;
}

/** name | mode | members | synthesizer | notes, plus what stops it from running. */
export function formatEnsembleLine(e: ResolvedEnsemble): string {
  const parts = [
    e.name,
    `mode ${e.mode}`,
    e.members.map(formatMember).join(", ") || "(no members)",
    `synthesizer ${e.synthesizer ? formatSetup(e.synthesizer) : "(the agent that starts the run)"}`,
    e.notes ? e.notes.replace(/\s+/g, " ").trim() : "-",
  ];
  let line = parts.join(" | ");
  if (e.problems.length > 0) line += ` [cannot run: ${e.problems.map(formatEnsembleProblem).join(" ")}]`;
  return line;
}

/** Whether the mode ends with one synthesis step. */
export function hasSynthesis(mode: EnsembleMode): boolean {
  return mode !== "compare";
}

/** `YYYYMMDD-HHMMSS-<slug>` in local time, so runs sort by start. */
export function runId(name: string, now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${stamp}-${slugify(name, "run")}`;
}

/** Letters A, B, … Z, AA, AB, … for anonymous drafts. */
export function draftLetter(index: number): string {
  let n = index;
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/** Fisher-Yates over a copy; `random` is injectable for tests. */
export function shuffled<T>(items: T[], random: () => number = Math.random): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// --- Briefs -----------------------------------------------------------------

export interface MemberBriefInput {
  prompt: string;
  runDir: string;
  memberDir: string;
  count: number;
  lens?: string;
}

export function memberBrief({ prompt, runDir, memberDir, count, lens }: MemberBriefInput): string {
  return [
    `You are one of ${count} independent members of an ensemble run (paseo-roster). Each member is a different model or angle and gets this same request; the results are compared or combined afterwards. Give your own best answer rather than a cautious middle ground.`,
    "",
    "The request, exactly as the user's agent sent it:",
    "<<<",
    prompt,
    ">>>",
    ...(lens ? ["", `Your angle for this draft: ${lens}`] : []),
    "",
    `Write your result to ${memberDir}/result.md. Put any other files you make, such as HTML mockups or images, in ${memberDir}/ as well and link them from result.md with relative paths.`,
    "You may read the project's files for context. Do not change files outside your folder, and do not open the other folders in",
    `${runDir}: the other members' drafts must not shape yours.`,
    "If you cannot write files, put the whole result in your final reply instead. Otherwise end with a short summary of your result.",
  ].join("\n");
}

export interface ReviewBriefInput {
  draftsDir: string;
  letters: string[];
  reviewFile: string;
}

export function reviewBrief({ draftsDir, letters, reviewFile }: ReviewBriefInput): string {
  return [
    "Review round of this ensemble run.",
    `The drafts of all members, with names hidden, are in ${draftsDir}/ as ${letters.map((l) => `${l}/`).join(", ")}; each holds result.md and any files it links. One of them is yours: judge it by the same standard as the others.`,
    "For each draft, write its strongest points, its weaknesses, and what from it is worth keeping. Then rank all drafts from best to worst, one line of reasons each.",
    `Write the review to ${reviewFile}. Do not change the drafts. Reply with your ranking only.`,
  ].join("\n");
}

export interface SynthesisBriefInput {
  mode: Exclude<EnsembleMode, "compare">;
  prompt: string;
  runDir: string;
  /** Where each draft is, under the name the synthesis should credit it by. */
  drafts: { name: string; dir: string }[];
  reviewFiles?: string[];
}

export function synthesisBrief({ mode, prompt, runDir, drafts, reviewFiles = [] }: SynthesisBriefInput): string {
  const out = `${runDir}/synthesis.md`;
  const lines = [
    `Synthesis step of an ensemble run (mode ${mode}). Several models answered the same request independently.`,
    "",
    "The request:",
    "<<<",
    prompt,
    ">>>",
    "",
    "Drafts (each folder holds result.md and any files it links):",
    ...drafts.map((d) => `- ${d.name}: ${d.dir}/`),
  ];
  if (reviewFiles.length > 0) {
    lines.push("", "Each member also reviewed and ranked all drafts without knowing whose they were:", ...reviewFiles.map((f) => `- ${f}`));
  }
  lines.push("");
  switch (mode) {
    case "harvest":
      lines.push(
        "Do not merge the drafts. Pick the aspects that matter for this request (for UI work, say, layout, visual style, copy, empty and error states; for a story, premise, characters, structure, tone).",
        `Write ${out} with a table: one row per aspect, which draft handles it best, why, and where in that draft to look. After the table, list ideas that only one draft has and that are worth keeping.`,
      );
      break;
    case "synthesize":
      lines.push(
        "Combine the strongest parts of the drafts into one result that answers the request better than any single draft. Keep one coherent style; where drafts conflict, choose and say why.",
        `Write the result to ${out}; put any other files in ${runDir}/synthesis/. End ${out} with a short "Sources" section: which ideas came from which draft.`,
      );
      break;
    case "council":
      lines.push(
        "Read the reviews before the drafts' details. Weigh criticism several reviewers share most. Combine the strongest parts into one result that answers the request better than any single draft, keeping one coherent style.",
        `Write the result to ${out}; put any other files in ${runDir}/synthesis/. End ${out} with "Sources" (which ideas came from which draft) and "Reviews" (the overall ranking, and where you followed or overrode the reviewers).`,
      );
      break;
  }
  lines.push("Write in the language of the request.");
  return lines.join("\n");
}

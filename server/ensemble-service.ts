/**
 * Ensemble operations for the agent tools and the app: read and change
 * `ensembles.toml`, check member setups against the host's provider catalog,
 * and start or inspect runs.
 */
import path from "node:path";
import {
  findEnsemble,
  formatEnsembleProblem,
  formatSetup,
  isMode,
  normalizeMembers,
  readSetup,
  removeEnsembleEntry,
  resolveEnsemble,
  resolveEnsembles,
  resolveMembers,
  setEnsembleEntry,
  setupLaunch,
  type AgentSetup,
  type EnsembleField,
  type EnsembleMode,
  type EnsembleProblem,
  type EnsembleValues,
  type MemberConfig,
  type ResolvedEnsemble,
} from "./ensemble.ts";
import { listRuns, paseoAgents, readRun, resume, startRun, type AgentPort, type RunState } from "./ensemble-run.ts";
import { ensemblesPath, findProjectRoot, readEnsembleEntries, runsPath, writeEnsembleEntries } from "./files.ts";
import { nameKey } from "./roster.ts";
import { loadCatalog, type PaseoApi } from "./service.ts";
import { checkProfile, formatProblem, type Problem } from "./validate.ts";

const REWRITE_NOTE = " The file could not be edited in place, so it was rewritten and its comments were lost.";

/** A setup the host's catalog does not offer: `member` is its index, or absent for the synthesizer. */
export interface SetupProblem {
  member?: number;
  problem: Problem;
}

export function formatSetupProblem(p: SetupProblem): string {
  return `${p.member === undefined ? "synthesizer" : `members[${p.member}]`}: ${formatProblem(p.problem)}`;
}

/** Check every setup against the catalog, reading each provider's catalog once. */
export async function checkSetups(
  paseo: PaseoApi,
  root: string,
  members: AgentSetup[],
  synthesizer?: AgentSetup,
): Promise<SetupProblem[]> {
  const providers = [...new Set([...members, ...(synthesizer ? [synthesizer] : [])].map((s) => s.provider))];
  const catalogs = new Map(await Promise.all(providers.map(async (p) => [p, await loadCatalog(paseo, p, root)] as const)));
  const problems: SetupProblem[] = [];
  members.forEach((m, member) => {
    for (const problem of checkProfile(m, catalogs.get(m.provider)!)) problems.push({ member, problem });
  });
  if (synthesizer) for (const problem of checkProfile(synthesizer, catalogs.get(synthesizer.provider)!)) problems.push({ problem });
  return problems;
}

export async function loadEnsembles(cwd: string): Promise<{ root: string; file: string; ensembles: ResolvedEnsemble[] }> {
  const root = findProjectRoot(cwd);
  return { root, file: ensemblesPath(root), ensembles: resolveEnsembles(await readEnsembleEntries(root)) };
}

/** An ensemble as the app edits it: the members and synthesizer as written, plus what stops it from running. */
export interface EnsembleView {
  name: string;
  mode: EnsembleMode;
  members: MemberConfig[];
  synthesizer?: AgentSetup;
  notes?: string;
  problems: EnsembleProblem[];
}

export async function ensembleViews(cwd: string): Promise<{ file: string; ensembles: EnsembleView[] }> {
  const root = findProjectRoot(cwd);
  const entries = await readEnsembleEntries(root);
  const ensembles = resolveEnsembles(entries).map((e) => {
    const entry = entries.find((x) => typeof x.name === "string" && nameKey(x.name) === nameKey(e.name))!;
    return {
      name: e.name,
      mode: e.mode,
      members: normalizeMembers(entry.members),
      ...(e.synthesizer ? { synthesizer: e.synthesizer } : {}),
      ...(e.notes ? { notes: e.notes } : {}),
      problems: e.problems,
    };
  });
  return { file: ensemblesPath(root), ensembles };
}

export interface EnsembleSetOutcome {
  ok: boolean;
  /** English summary for agents; the app words the outcome from the fields below. */
  message: string;
  error?: "empty-name";
  problems: EnsembleProblem[];
  setupProblems: SetupProblem[];
  created?: boolean;
  /** False when the file was rewritten from scratch and lost its comments. */
  preserved?: boolean;
  ensemble: ResolvedEnsemble | null;
  file: string;
}

/**
 * Create or change an ensemble. Refused, and not saved, when it could not run:
 * a malformed entry, or a setup the host's catalog does not offer (unless `force`,
 * for when the catalog is out of date).
 */
export async function setEnsemble(
  paseo: PaseoApi,
  cwd: string,
  name: string,
  set: EnsembleValues,
  unset: EnsembleField[],
  force = false,
): Promise<EnsembleSetOutcome> {
  const root = findProjectRoot(cwd);
  const file = ensemblesPath(root);
  const entries = await readEnsembleEntries(root);
  const refused = (message: string, extra: Partial<EnsembleSetOutcome>): EnsembleSetOutcome => ({
    ok: false,
    message,
    problems: [],
    setupProblems: [],
    ensemble: null,
    file,
    ...extra,
  });
  let result;
  try {
    result = setEnsembleEntry(entries, name, set, unset);
  } catch (error) {
    return refused((error as Error).message, { error: "empty-name" });
  }
  const ensemble = resolveEnsemble(result.entry);
  if (ensemble.problems.length > 0) {
    return refused("Not saved: the ensemble could not run as written.", { problems: ensemble.problems, ensemble });
  }
  if (!force) {
    const setupProblems = await checkSetups(paseo, root, ensemble.members, ensemble.synthesizer);
    if (setupProblems.length > 0) {
      return refused(
        "Not saved: a setup does not match this host's provider catalog. Fix the values, or pass force if the catalog is out of date.",
        { setupProblems, ensemble },
      );
    }
  }
  const { preserved } = await writeEnsembleEntries(root, result.entries);
  const message = `${result.created ? "Created" : "Updated"} the ensemble "${ensemble.name}".${preserved ? "" : REWRITE_NOTE}`;
  return { ok: true, message, problems: [], setupProblems: [], created: result.created, preserved, ensemble, file };
}

export async function removeEnsemble(
  cwd: string,
  name: string,
): Promise<{ removed: boolean; preserved: boolean; message: string; file: string }> {
  const root = findProjectRoot(cwd);
  const file = ensemblesPath(root);
  const result = removeEnsembleEntry(await readEnsembleEntries(root), name);
  if (!result.removed) return { removed: false, preserved: true, message: `No ensemble is named "${name}".`, file };
  const { preserved } = await writeEnsembleEntries(root, result.entries);
  return { removed: true, preserved, message: `Removed the ensemble "${result.removed}".${preserved ? "" : REWRITE_NOTE}`, file };
}

export interface RunRequest {
  /** A saved ensemble, or `members` for a one-off run. */
  ensemble?: string;
  members?: MemberConfig[];
  mode?: EnsembleMode;
  /** A setup, or "self" for the agent that starts the run. */
  synthesizer?: AgentSetup | "self";
  prompt: string;
}

export type RunOutcome = { ok: true; state: RunState } | { ok: false; message: string; problems: string[] };

export async function runEnsemble(
  paseo: PaseoApi,
  agent: { id: string; cwd: string },
  request: RunRequest,
  port: AgentPort = paseoAgents(paseo),
): Promise<RunOutcome> {
  const root = findProjectRoot(agent.cwd);
  if (Boolean(request.ensemble) === Boolean(request.members)) {
    return { ok: false, message: "Give either ensemble (a saved one) or members (for a one-off run), not both.", problems: [] };
  }
  if (request.prompt.trim() === "") return { ok: false, message: "prompt must not be empty.", problems: [] };

  let base: ResolvedEnsemble;
  if (request.ensemble) {
    const all = resolveEnsembles(await readEnsembleEntries(root));
    const saved = findEnsemble(all, request.ensemble);
    if (!saved) {
      const names = all.map((e) => e.name).join(", ") || "(none)";
      return { ok: false, message: `No ensemble is named "${request.ensemble}". Ensembles: ${names}.`, problems: [] };
    }
    base = saved;
  } else {
    const { members, problems } = resolveMembers(request.members);
    base = { name: "", mode: "synthesize", members, problems };
  }

  const problems = base.problems.map(formatEnsembleProblem);
  const mode = request.mode ?? base.mode;
  if (!isMode(mode)) problems.push(`Unknown mode "${String(mode)}".`);
  let synthesizer: AgentSetup | undefined = base.synthesizer;
  if (request.synthesizer === "self") synthesizer = undefined;
  else if (request.synthesizer) {
    const setup = readSetup(request.synthesizer);
    if (setup) synthesizer = setup;
    else problems.push('synthesizer must be "self" or a setup with at least a provider.');
  }
  if (problems.length === 0) {
    const setupProblems = await checkSetups(paseo, root, base.members, synthesizer);
    problems.push(...setupProblems.map(formatSetupProblem));
  }
  if (problems.length > 0) return { ok: false, message: "Cannot run.", problems };

  const state = await startRun(port, {
    root,
    cwd: agent.cwd,
    leadAgentId: agent.id,
    ensemble: base.name || null,
    mode,
    prompt: request.prompt,
    members: base.members.map((m) => ({ ...m, launch: setupLaunch(m) })),
    synthesizer: synthesizer ? { name: formatSetup(synthesizer), launch: setupLaunch(synthesizer) } : null,
  });
  return { ok: true, state };
}

/**
 * One run by id (picking it back up when nothing is driving it), or the latest
 * runs when no id is given.
 */
export async function ensembleStatus(
  paseo: PaseoApi,
  cwd: string,
  id: string | undefined,
  port: AgentPort = paseoAgents(paseo),
): Promise<{ runs: RunState[]; resumed: boolean; missing?: string; dir: string }> {
  const root = findProjectRoot(cwd);
  const dir = runsPath(root);
  if (!id) return { runs: await listRuns(root), resumed: false, dir };
  let state: RunState;
  try {
    state = await readRun(path.join(dir, path.basename(id)));
  } catch {
    return { runs: [], resumed: false, missing: id, dir };
  }
  return { runs: [state], resumed: resume(port, state), dir };
}

/**
 * Pick up the project's recent runs that stopped before finishing or reporting, such as after a
 * plugin reload. With `agentId`, only the runs that agent belongs to. Returns the ids picked up.
 */
export async function resumeStoppedRuns(
  paseo: PaseoApi,
  cwd: string,
  agentId?: string,
  port: AgentPort = paseoAgents(paseo),
): Promise<string[]> {
  const runs = await listRuns(findProjectRoot(cwd));
  const belongs = (state: RunState) =>
    !agentId ||
    state.leadAgentId === agentId ||
    state.synthesizer?.agentId === agentId ||
    state.members.some((m) => m.agentId === agentId);
  return runs.filter((state) => belongs(state) && resume(port, state)).map((state) => state.id);
}

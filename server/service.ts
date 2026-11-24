/**
 * Roster operations shared by the agent tools and the app's RPCs.
 */
import type { AgentToolContext } from "@getpaseo/plugin/server";
import {
  appendWorkflowRule,
  findProjectRoot,
  profilesPath,
  readProjectEntries,
  readWorkflow,
  workflowPath,
  workflowRules,
  writeProjectEntries,
} from "./files.ts";
import {
  findProfile,
  planMoveToHost,
  planMoveToProject,
  removeProjectProfile,
  resolveProfiles,
  RosterError,
  setProjectProfile,
  type HostProfile,
  type ProfileField,
  type ProjectEntry,
  type ProfileValues,
  type ResolvedProfile,
  type MovePlan,
  type RosterErrorCode,
  type RosterWarning,
} from "./roster.ts";
import { CATALOG_FIELDS, checkProfile, type Catalog, type Problem } from "./validate.ts";

export type PaseoApi = AgentToolContext["paseo"];

const REWRITE_NOTE = " The file could not be edited in place, so it was rewritten and its comments were lost.";

export async function readHostProfiles(paseo: PaseoApi): Promise<HostProfile[]> {
  const { config } = await paseo.config.get();
  return (config.agentProfiles ?? []) as HostProfile[];
}

export interface Roster {
  root: string;
  profilesFile: string;
  workflowFile: string;
  host: HostProfile[];
  profiles: ResolvedProfile[];
  warnings: RosterWarning[];
  workflow: string;
}

export async function loadRoster(paseo: PaseoApi, cwd: string): Promise<Roster> {
  const root = findProjectRoot(cwd);
  const [host, entries, workflowText] = await Promise.all([
    readHostProfiles(paseo),
    readProjectEntries(root),
    readWorkflow(root),
  ]);
  return {
    root,
    profilesFile: profilesPath(root),
    workflowFile: workflowPath(root),
    host,
    ...resolveProfiles(host, entries),
    workflow: workflowRules(workflowText),
  };
}

/** Read what the checks need; a failed read skips those checks rather than blocking the save. */
export async function loadCatalog(paseo: PaseoApi, provider: string | undefined, cwd: string): Promise<Catalog> {
  const errors: string[] = [];
  const [available, models, modes] = await Promise.all([
    paseo.providers.listAvailable().catch((e: Error) => (errors.push(e.message), null)),
    provider ? paseo.providers.listModels(provider, { cwd }).catch((e: Error) => (errors.push(e.message), null)) : null,
    provider ? paseo.providers.listModes(provider, { cwd }).catch((e: Error) => (errors.push(e.message), null)) : null,
  ]);
  return {
    providers: available && !available.error ? available.providers.map((p) => p.provider) : null,
    unavailable: available && !available.error ? available.providers.filter((p) => !p.available).map((p) => p.provider) : undefined,
    models: models && !models.error ? (models.models ?? null) : null,
    modes: modes && !modes.error ? (modes.modes ?? null) : null,
    error: errors.length > 0 ? errors.join("; ") : undefined,
  };
}

export interface SetOutcome {
  ok: boolean;
  /** English summary for agents; the app words the outcome from the fields below. */
  message: string;
  /** Why the change was refused before the catalog check. */
  error?: { code: RosterErrorCode; name: string };
  problems: Problem[];
  scope?: "host" | "override" | "project";
  /** False when the file was rewritten from scratch and lost its comments. */
  preserved?: boolean;
  profile: ResolvedProfile | null;
  file: string;
}

export async function setProfile(
  paseo: PaseoApi,
  cwd: string,
  name: string,
  set: ProfileValues,
  unset: ProfileField[],
  force = false,
): Promise<SetOutcome> {
  const root = findProjectRoot(cwd);
  const file = profilesPath(root);
  const [host, entries] = await Promise.all([readHostProfiles(paseo), readProjectEntries(root)]);
  let result;
  try {
    result = setProjectProfile(host, entries, name, set, unset);
  } catch (error) {
    if (!(error instanceof RosterError)) throw error;
    return { ok: false, message: error.message, error: { code: error.code, name: error.profileName }, problems: [], profile: null, file };
  }
  const resolved = findProfile(resolveProfiles(host, result.entries).profiles, name) ?? null;

  const touchesCatalog = CATALOG_FIELDS.some((f) => f in set || unset.includes(f));
  if (resolved && touchesCatalog && !force) {
    const problems = checkProfile(resolved, await loadCatalog(paseo, resolved.provider, root));
    if (problems.length > 0) {
      return {
        ok: false,
        message: "Not saved: the profile does not match this host's provider catalog. Fix the values, or pass force if the catalog is out of date.",
        problems,
        profile: resolved,
        file,
      };
    }
  }

  const { preserved } = await writeProjectEntries(root, result.entries);
  const message = result.message + (preserved ? "" : REWRITE_NOTE);
  return { ok: true, message, problems: [], scope: result.scope, preserved, profile: resolved, file };
}

export async function removeProfile(paseo: PaseoApi, cwd: string, name: string) {
  const root = findProjectRoot(cwd);
  const [host, entries] = await Promise.all([readHostProfiles(paseo), readProjectEntries(root)]);
  const result = removeProjectProfile(host, entries, name);
  let message = result.message;
  let preserved = true;
  if (result.removed) {
    ({ preserved } = await writeProjectEntries(root, result.entries));
    if (!preserved) message += REWRITE_NOTE;
  }
  return { removed: result.removed, kind: result.kind, preserved, message, file: profilesPath(root) };
}

export async function addRule(paseo: PaseoApi, cwd: string, rule: string) {
  const root = findProjectRoot(cwd);
  const { added, file } = await appendWorkflowRule(root, rule);
  const known = resolveProfiles(await readHostProfiles(paseo), await readProjectEntries(root)).profiles;
  const lowered = rule.toLowerCase();
  const profiles = known.filter((p) => lowered.includes(p.name.toLowerCase())).map((p) => p.name);
  return { added, file, profiles };
}

export interface MoveOutcome {
  ok: boolean;
  error?: { code: RosterErrorCode; name: string };
  /** False when the project file was rewritten from scratch and lost its comments. */
  preserved?: boolean;
}

async function writeHostProfiles(paseo: PaseoApi, profiles: HostProfile[]): Promise<void> {
  await paseo.config.patch({ agentProfiles: JSON.parse(JSON.stringify(profiles)) });
}

/**
 * Carry out a move. The profile is written to its new place before it is removed
 * from the old one, so a failure in between leaves it in both places (where the
 * two copies agree, and the project copy counts as no change) rather than in neither.
 */
async function move(
  paseo: PaseoApi,
  cwd: string,
  name: string,
  plan: (host: HostProfile[], entries: ProjectEntry[], name: string) => MovePlan,
  hostFirst: boolean,
): Promise<MoveOutcome> {
  const root = findProjectRoot(cwd);
  const [host, entries] = await Promise.all([readHostProfiles(paseo), readProjectEntries(root)]);
  let next: MovePlan;
  try {
    next = plan(host, entries, name);
  } catch (error) {
    if (!(error instanceof RosterError)) throw error;
    return { ok: false, error: { code: error.code, name: error.profileName } };
  }
  let preserved = true;
  if (hostFirst) {
    await writeHostProfiles(paseo, next.host);
    ({ preserved } = await writeProjectEntries(root, next.entries));
  } else {
    ({ preserved } = await writeProjectEntries(root, next.entries));
    await writeHostProfiles(paseo, next.host);
  }
  return { ok: true, preserved };
}

/** Project-only profile -> host profile. */
export function moveToHost(paseo: PaseoApi, cwd: string, name: string): Promise<MoveOutcome> {
  return move(paseo, cwd, name, (host, entries, n) => planMoveToHost(host, entries, n), true);
}

/** Host profile -> this project's project-only profile; the host profile is deleted. */
export function moveToProject(paseo: PaseoApi, cwd: string, name: string): Promise<MoveOutcome> {
  return move(paseo, cwd, name, planMoveToProject, false);
}

/**
 * Pure profile logic: merge host agent profiles with a project's overrides.
 *
 * Host profiles are Paseo's own (Settings → host → Agents → Agent profiles).
 * A project entry names a host profile and stores only the fields that differ;
 * an entry whose name matches no host profile is a project-only profile and
 * carries its whole body. Names match case-insensitively after trimming,
 * because host ids are generated per host and cannot be committed.
 */

export const PROFILE_FIELDS = [
  "provider",
  "model",
  "modeId",
  "thinkingOptionId",
  "featureValues",
  "options",
  "notes",
] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

export interface ProfileValues {
  provider?: string;
  model?: string;
  modeId?: string;
  thinkingOptionId?: string;
  featureValues?: Record<string, unknown>;
  options?: Record<string, unknown>;
  notes?: string;
}

export interface HostProfile extends ProfileValues {
  id: string;
  name: string;
  provider: string;
  [key: string]: unknown;
}

/** One `[[profiles]]` table of the project file. Unknown keys are kept. */
export interface ProjectEntry extends ProfileValues {
  name: string;
  [key: string]: unknown;
}

export type ProfileScope = "host" | "override" | "project";

export interface ResolvedProfile extends ProfileValues {
  name: string;
  scope: ProfileScope;
  provider: string;
  hostId?: string;
  /** Fields the project changed, with the host value each replaces. */
  differs: { field: ProfileField; host: unknown }[];
}

/** Something odd about the merged profiles; the client words it, `formatWarning` words it for agents. */
export type RosterWarning =
  | { code: "duplicate-host"; name: string }
  | { code: "unnamed-entry" }
  | { code: "duplicate-entry"; name: string }
  | { code: "provider-without-model"; name: string; model: string }
  | { code: "orphan-entry"; name: string };

export function formatWarning(w: RosterWarning): string {
  switch (w.code) {
    case "duplicate-host":
      return `Host has more than one profile named "${w.name}"; the first one is used.`;
    case "unnamed-entry":
      return "A project entry has no name and is ignored.";
    case "duplicate-entry":
      return `The project file lists "${w.name}" more than once; the first entry is used.`;
    case "provider-without-model":
      return `"${w.name}" changes the provider but keeps the host model "${w.model}"; set a model for the new provider.`;
    case "orphan-entry":
      return `"${w.name}" in the project file matches no host profile and has no provider. Was the host profile renamed or deleted?`;
  }
}

export type RosterErrorCode = "empty-name" | "needs-provider" | "not-project" | "not-host" | "name-taken";

/** A refused change, with a code the client can word. */
export class RosterError extends Error {
  readonly code: RosterErrorCode;
  readonly profileName: string;

  constructor(code: RosterErrorCode, message: string, profileName = "") {
    super(message);
    this.name = "RosterError";
    this.code = code;
    this.profileName = profileName;
  }
}

export interface LaunchArgs {
  provider: string;
  settings: { modeId?: string; thinkingOptionId?: string; features?: Record<string, unknown> };
}

export function nameKey(name: string): string {
  return name.trim().toLowerCase();
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ak = Object.keys(a as object);
  const bk = Object.keys(b as object);
  if (ak.length !== bk.length) return false;
  return ak.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null;
}

function pickValues(source: ProfileValues): ProfileValues {
  const out: Record<string, unknown> = {};
  for (const field of PROFILE_FIELDS) {
    const value = (source as Record<string, unknown>)[field];
    if (!isEmpty(value)) out[field] = value;
  }
  return out as ProfileValues;
}

function findHost(host: HostProfile[], name: string): HostProfile | undefined {
  const key = nameKey(name);
  return host.find((p) => nameKey(p.name) === key);
}

function findEntryIndex(entries: ProjectEntry[], name: string): number {
  const key = nameKey(name);
  return entries.findIndex((e) => typeof e.name === "string" && nameKey(e.name) === key);
}

export function resolveProfiles(
  host: HostProfile[],
  entries: ProjectEntry[],
): { profiles: ResolvedProfile[]; warnings: RosterWarning[] } {
  const warnings: RosterWarning[] = [];
  const seenHost = new Set<string>();
  const hostByKey = new Map<string, HostProfile>();
  for (const profile of host) {
    const key = nameKey(profile.name);
    if (hostByKey.has(key)) {
      warnings.push({ code: "duplicate-host", name: profile.name });
      continue;
    }
    hostByKey.set(key, profile);
  }

  const entryByKey = new Map<string, ProjectEntry>();
  for (const entry of entries) {
    if (typeof entry.name !== "string" || entry.name.trim() === "") {
      warnings.push({ code: "unnamed-entry" });
      continue;
    }
    const key = nameKey(entry.name);
    if (entryByKey.has(key)) {
      warnings.push({ code: "duplicate-entry", name: entry.name });
      continue;
    }
    entryByKey.set(key, entry);
  }

  const profiles: ResolvedProfile[] = [];
  for (const [key, base] of hostByKey) {
    seenHost.add(key);
    const entry = entryByKey.get(key);
    const values = pickValues(base);
    const differs: ResolvedProfile["differs"] = [];
    if (entry) {
      const delta = pickValues(entry);
      for (const field of PROFILE_FIELDS) {
        const next = (delta as Record<string, unknown>)[field];
        if (next === undefined) continue;
        const prev = (values as Record<string, unknown>)[field];
        if (sameValue(prev, next)) continue;
        differs.push({ field, host: prev });
        (values as Record<string, unknown>)[field] = next;
      }
      if (differs.some((d) => d.field === "provider") && !differs.some((d) => d.field === "model")) {
        warnings.push({ code: "provider-without-model", name: base.name, model: base.model ?? "" });
      }
    }
    profiles.push({
      ...values,
      name: base.name,
      provider: values.provider ?? base.provider,
      hostId: base.id,
      scope: differs.length > 0 ? "override" : "host",
      differs,
    });
  }

  for (const [key, entry] of entryByKey) {
    if (seenHost.has(key)) continue;
    const values = pickValues(entry);
    if (typeof values.provider !== "string" || values.provider === "") {
      warnings.push({ code: "orphan-entry", name: entry.name });
      continue;
    }
    profiles.push({ ...values, name: entry.name, provider: values.provider, scope: "project", differs: [] });
  }

  return { profiles, warnings };
}

export function findProfile(profiles: ResolvedProfile[], name: string): ResolvedProfile | undefined {
  const key = nameKey(name);
  return profiles.find((p) => nameKey(p.name) === key);
}

/** The values `create_agent` takes: `provider` as provider/model, the rest under `settings`. */
export function launchArgs(profile: ResolvedProfile): LaunchArgs {
  const features = { ...(profile.options ?? {}), ...(profile.featureValues ?? {}) };
  const settings: LaunchArgs["settings"] = {};
  if (profile.modeId) settings.modeId = profile.modeId;
  if (profile.thinkingOptionId) settings.thinkingOptionId = profile.thinkingOptionId;
  if (Object.keys(features).length > 0) settings.features = features;
  return { provider: profile.model ? `${profile.provider}/${profile.model}` : profile.provider, settings };
}

export interface SetResult {
  entries: ProjectEntry[];
  /** What the project file now holds for this name, or null when it holds nothing. */
  entry: ProjectEntry | null;
  scope: ProfileScope;
  message: string;
}

/**
 * Change a profile for this project only. Against a host profile the entry keeps
 * only the fields that differ, and disappears once nothing differs. A name no
 * host profile has becomes (or stays) a project-only profile, which needs a provider.
 */
export function setProjectProfile(
  host: HostProfile[],
  entries: ProjectEntry[],
  name: string,
  patch: ProfileValues,
  unset: ProfileField[] = [],
): SetResult {
  if (name.trim() === "") throw new RosterError("empty-name", "name must not be empty");
  const base = findHost(host, name);
  const index = findEntryIndex(entries, name);
  const current: ProjectEntry = index >= 0 ? { ...entries[index] } : { name: base ? base.name : name.trim() };

  for (const [field, value] of Object.entries(pickValues(patch))) current[field] = value;
  for (const field of unset) delete current[field];

  const next = entries.slice();
  if (base) {
    current.name = base.name;
    for (const field of PROFILE_FIELDS) {
      if (current[field] !== undefined && sameValue(current[field], base[field])) delete current[field];
    }
    const hasDelta = Object.keys(current).some((k) => k !== "name");
    if (!hasDelta) {
      if (index >= 0) next.splice(index, 1);
      return { entries: next, entry: null, scope: "host", message: `"${base.name}" now follows the host profile.` };
    }
    if (index >= 0) next[index] = current;
    else next.push(current);
    return { entries: next, entry: current, scope: "override", message: `Saved the project override for "${base.name}".` };
  }

  if (typeof current.provider !== "string" || current.provider === "") {
    throw new RosterError(
      "needs-provider",
      `No host profile is named "${name}". To create a project-only profile, set at least provider (and usually model).`,
      name,
    );
  }
  if (index >= 0) next[index] = current;
  else next.push(current);
  return {
    entries: next,
    entry: current,
    scope: "project",
    message: index >= 0 ? `Updated the project-only profile "${current.name}".` : `Created the project-only profile "${current.name}".`,
  };
}

export function removeProjectProfile(
  host: HostProfile[],
  entries: ProjectEntry[],
  name: string,
): { entries: ProjectEntry[]; removed: boolean; kind: "override" | "project" | null; message: string } {
  const index = findEntryIndex(entries, name);
  if (index < 0) {
    const base = findHost(host, name);
    return {
      entries,
      removed: false,
      kind: null,
      message: base
        ? `"${base.name}" has no project override; it already follows the host profile.`
        : `The project file has no profile named "${name}".`,
    };
  }
  const next = entries.slice();
  const [entry] = next.splice(index, 1);
  const base = findHost(host, name);
  return {
    entries: next,
    removed: true,
    kind: base ? "override" : "project",
    message: base
      ? `Removed the project override; "${base.name}" follows the host profile again.`
      : `Deleted the project-only profile "${entry.name}".`,
  };
}

function formatValue(value: unknown): string {
  if (value === undefined) return "(unset)";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** One line per profile: name | provider/model | mode | thinking | notes [scope]. */
export function formatProfileLine(profile: ResolvedProfile): string {
  const parts = [profile.name, launchArgs(profile).provider];
  parts.push(profile.modeId ? `mode ${profile.modeId}` : "mode -");
  parts.push(profile.thinkingOptionId ? `thinking ${profile.thinkingOptionId}` : "thinking -");
  parts.push(profile.notes ? profile.notes.replace(/\s+/g, " ").trim() : "-");
  let line = parts.join(" | ");
  if (profile.scope === "override") {
    line += ` [project override: ${profile.differs.map((d) => `${d.field} (host: ${formatValue(d.host)})`).join(", ")}]`;
  } else if (profile.scope === "project") {
    line += " [project only]";
  }
  return line;
}

/** Host profile fields that the project file keeps as extra keys, so a profile moved back keeps them. */
const HOST_ONLY_KEYS = ["icon", "color"] as const;

export interface MovePlan {
  /** The host's complete profile list after the move. */
  host: HostProfile[];
  entries: ProjectEntry[];
  name: string;
}

/** A host profile id in Paseo's own format: agent_profile_<time>_<random>. */
export function newProfileId(): string {
  return `agent_profile_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 13)}`;
}

/**
 * Move a project-only profile to the host. Its entry leaves the project file,
 * and every project can use it from then on.
 */
export function planMoveToHost(
  host: HostProfile[],
  entries: ProjectEntry[],
  name: string,
  makeId: () => string = newProfileId,
): MovePlan {
  const index = findEntryIndex(entries, name);
  if (findHost(host, name)) {
    throw new RosterError("name-taken", `The host already has a profile named "${name}".`, name);
  }
  const entry = index >= 0 ? entries[index] : undefined;
  const values = entry ? pickValues(entry) : {};
  if (!entry || typeof values.provider !== "string" || values.provider === "") {
    throw new RosterError("not-project", `"${name}" is not a project-only profile.`, name);
  }
  const profile: HostProfile = { id: makeId(), name: entry.name, ...values, provider: values.provider };
  for (const key of HOST_ONLY_KEYS) if (typeof entry[key] === "string") profile[key] = entry[key];
  const next = entries.slice();
  next.splice(index, 1);
  return { host: [...host, profile], entries: next, name: entry.name };
}

/**
 * Move a host profile into this project. The project keeps the values it used
 * (the host's plus its own changes) as a project-only profile, and the host
 * profile is deleted, so other projects can no longer use it.
 */
export function planMoveToProject(host: HostProfile[], entries: ProjectEntry[], name: string): MovePlan {
  const base = findHost(host, name);
  if (!base) throw new RosterError("not-host", `No host profile is named "${name}".`, name);
  const resolved = findProfile(resolveProfiles(host, entries).profiles, base.name)!;
  const index = findEntryIndex(entries, name);
  const extra = index >= 0 ? Object.fromEntries(Object.entries(entries[index]).filter(([k]) => !(PROFILE_FIELDS as readonly string[]).includes(k))) : {};
  const entry: ProjectEntry = { ...extra, name: base.name, ...pickValues(resolved), provider: resolved.provider };
  for (const key of HOST_ONLY_KEYS) if (typeof base[key] === "string") entry[key] = base[key];
  const next = entries.slice();
  if (index >= 0) next[index] = entry;
  else next.push(entry);
  return { host: host.filter((p) => p !== base), entries: next, name: base.name };
}

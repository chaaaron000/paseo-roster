/**
 * Check a profile's provider, model, mode and thinking ids against the host's
 * provider catalog, so a typo fails when the profile is saved instead of when an
 * agent is later started with it.
 */
import type { ProfileValues } from "./roster.ts";

export interface CatalogModel {
  id: string;
  aliases?: string[];
  label?: string;
  thinkingOptions?: { id: string; label?: string }[];
}

export interface Catalog {
  /** Provider ids the host knows, or null when they could not be listed. */
  providers: string[] | null;
  /** Providers the host knows but cannot run right now. */
  unavailable?: string[];
  models: CatalogModel[] | null;
  modes: { id: string; label?: string }[] | null;
  /** Why the catalog could not be read; the checks that need it are skipped. */
  error?: string;
}

/** One mismatch; the client words it, `formatProblem` words it for agents. */
export type Problem =
  | { code: "unknown-provider"; value: string; options: string[] }
  | { code: "unknown-model"; value: string; provider: string; options: string[] }
  | { code: "unknown-thinking"; value: string; model: string; options: string[] }
  | { code: "no-thinking"; value: string; model: string }
  | { code: "unknown-mode"; value: string; provider: string; options: string[] };

const LIST_LIMIT = 20;

export function formatList(ids: string[]): string {
  const shown = ids.slice(0, LIST_LIMIT).join(", ");
  return ids.length > LIST_LIMIT ? `${shown}, … (${ids.length} total; use list_models)` : shown;
}

export function formatProblem(p: Problem): string {
  switch (p.code) {
    case "unknown-provider":
      return `Provider "${p.value}" is not on this host. Providers: ${formatList(p.options)}.`;
    case "unknown-model":
      return `Model "${p.value}" is not offered by ${p.provider}. Models: ${formatList(p.options)}.`;
    case "unknown-thinking":
      return `Thinking option "${p.value}" is not offered by ${p.model}. Options: ${formatList(p.options)}.`;
    case "no-thinking":
      return `Model "${p.model}" has no thinking options, so thinkingOptionId "${p.value}" does not apply.`;
    case "unknown-mode":
      return `Mode "${p.value}" is not offered by ${p.provider}. Modes: ${formatList(p.options)}.`;
  }
}

/** Mismatches with the catalog; empty when everything checks out or cannot be checked. */
export function checkProfile(profile: ProfileValues, catalog: Catalog): Problem[] {
  const problems: Problem[] = [];
  const provider = profile.provider ?? "(none)";
  let model: CatalogModel | undefined;

  if (profile.provider && catalog.providers && !catalog.providers.includes(profile.provider)) {
    return [{ code: "unknown-provider", value: profile.provider, options: catalog.providers }];
  }

  if (profile.model && catalog.models && catalog.models.length > 0) {
    model = catalog.models.find((m) => m.id === profile.model || (m.aliases ?? []).includes(profile.model!));
    if (!model) problems.push({ code: "unknown-model", value: profile.model, provider, options: catalog.models.map((m) => m.id) });
  }

  if (profile.thinkingOptionId && model) {
    const options = (model.thinkingOptions ?? []).map((o) => o.id);
    if (options.length === 0) problems.push({ code: "no-thinking", value: profile.thinkingOptionId, model: model.id });
    else if (!options.includes(profile.thinkingOptionId)) {
      problems.push({ code: "unknown-thinking", value: profile.thinkingOptionId, model: model.id, options });
    }
  }

  if (profile.modeId && catalog.modes && catalog.modes.length > 0) {
    const modes = catalog.modes.map((m) => m.id);
    if (!modes.includes(profile.modeId)) problems.push({ code: "unknown-mode", value: profile.modeId, provider, options: modes });
  }

  return problems;
}

export const CATALOG_FIELDS = ["provider", "model", "modeId", "thinkingOptionId"] as const;

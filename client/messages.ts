import { defineTranslations } from "@getpaseo/plugin/client";
import en from "./locales/en.json";
import ja from "./locales/ja.json";
import ko from "./locales/ko.json";
import zhCN from "./locales/zh-CN.json";
import type { EnsembleProblemData, ProblemData, RosterWarningData } from "../shared/rpc";

export const messages = defineTranslations({ resources: { en, ko, ja, "zh-CN": zhCN } });

type T = (key: string, options?: Record<string, unknown>) => string;

const WARNING_KEYS: Record<RosterWarningData["code"], string> = {
  "duplicate-host": "warnings.duplicateHost",
  "unnamed-entry": "warnings.unnamedEntry",
  "duplicate-entry": "warnings.duplicateEntry",
  "provider-without-model": "warnings.providerWithoutModel",
  "orphan-entry": "warnings.orphanEntry",
};

const PROBLEM_KEYS: Record<ProblemData["code"], string> = {
  "unknown-provider": "problem.unknownProvider",
  "unknown-model": "problem.unknownModel",
  "unknown-thinking": "problem.unknownThinking",
  "no-thinking": "problem.noThinking",
  "unknown-mode": "problem.unknownMode",
};

const LIST_LIMIT = 12;

function list(options: string[] | undefined): string {
  const ids = options ?? [];
  return ids.length > LIST_LIMIT ? `${ids.slice(0, LIST_LIMIT).join(", ")}, … (${ids.length})` : ids.join(", ");
}

export function wordWarning(t: T, warning: RosterWarningData): string {
  return t(WARNING_KEYS[warning.code], { name: warning.name ?? "", model: warning.model ?? "" });
}

export function wordProblem(t: T, problem: ProblemData): string {
  return t(PROBLEM_KEYS[problem.code], {
    value: problem.value,
    provider: problem.provider ?? "",
    model: problem.model ?? "",
    options: list(problem.options),
  });
}

const ENSEMBLE_PROBLEM_KEYS: Record<EnsembleProblemData["code"], string> = {
  "bad-member": "ensembleProblem.badMember",
  "too-few-members": "ensembleProblem.tooFewMembers",
  "bad-mode": "ensembleProblem.badMode",
  "bad-synthesizer": "ensembleProblem.badSynthesizer",
};

export function wordEnsembleProblem(t: T, problem: EnsembleProblemData): string {
  return t(ENSEMBLE_PROBLEM_KEYS[problem.code], {
    n: (problem.index ?? 0) + 1,
    mode: problem.mode ?? "",
  });
}

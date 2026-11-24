/**
 * Project files: `<root>/.paseo/roster/profiles.toml`, `ensembles.toml`,
 * `WORKFLOW.md`, and ensemble runs under `runs/` (kept out of git).
 *
 * The root is the nearest folder, walking up from the agent's cwd, that holds
 * `.paseo/roster`, else the nearest one holding `.git` (a folder, or a file in
 * a worktree), else the cwd itself.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "smol-toml";
import { ENSEMBLE_FIELDS, type EnsembleEntry } from "./ensemble.ts";
import type { ProjectEntry } from "./roster.ts";
import { rewriteProfiles, rewriteTables, type NamedEntry, type TableSpec } from "./toml-edit.ts";

export const ROSTER_DIR = path.join(".paseo", "roster");
export const PROFILES_FILE = "profiles.toml";
export const WORKFLOW_FILE = "WORKFLOW.md";
export const ENSEMBLES_FILE = "ensembles.toml";
export const RUNS_DIR = "runs";

export const ENSEMBLES_SPEC: TableSpec = {
  key: "ensembles",
  fields: ENSEMBLE_FIELDS,
  header: [
    "# paseo-roster: this project's ensembles. Each sends one request to several agents at once.",
    "# A member is { provider (the harness), model, modeId, thinkingOptionId, lens, label }; lens is an",
    "# angle for that member only. mode: compare, harvest, synthesize or council. synthesizer: a table",
    "# like a member's; left out, the agent that starts the run does the synthesis.",
  ].join("\n"),
};

const WORKFLOW_HEADER = [
  "# Workflow",
  "",
  "Rules the user set for how work is done in this project. Each rule says when it applies,",
  "which agent profile to use, and how to work.",
  "",
].join("\n");

export function findProjectRoot(cwd: string): string {
  let gitRoot: string | null = null;
  let dir = path.resolve(cwd);
  for (;;) {
    if (existsSync(path.join(dir, ROSTER_DIR))) return dir;
    if (gitRoot === null && existsSync(path.join(dir, ".git"))) gitRoot = dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return gitRoot ?? path.resolve(cwd);
}

export function profilesPath(root: string): string {
  return path.join(root, ROSTER_DIR, PROFILES_FILE);
}

export function ensemblesPath(root: string): string {
  return path.join(root, ROSTER_DIR, ENSEMBLES_FILE);
}

export function runsPath(root: string): string {
  return path.join(root, ROSTER_DIR, RUNS_DIR);
}

export function workflowPath(root: string): string {
  return path.join(root, ROSTER_DIR, WORKFLOW_FILE);
}

async function readIfExists(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function writeAtomically(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, text, "utf8");
  await rename(temp, file);
}

async function readTables(file: string, key: string): Promise<NamedEntry[]> {
  const text = await readIfExists(file);
  if (text === null || text.trim() === "") return [];
  let doc: Record<string, unknown>;
  try {
    doc = parse(text) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`${file} is not valid TOML: ${(error as Error).message}`);
  }
  const tables = doc[key];
  if (tables === undefined) return [];
  if (!Array.isArray(tables)) throw new Error(`${file}: "${key}" must be an array of tables ([[${key}]]).`);
  return tables.map((entry, i) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(`${file}: ${key}[${i}] is not a table.`);
    }
    return entry as NamedEntry;
  });
}

export async function readProjectEntries(root: string): Promise<ProjectEntry[]> {
  return (await readTables(profilesPath(root), "profiles")) as ProjectEntry[];
}

export async function readEnsembleEntries(root: string): Promise<EnsembleEntry[]> {
  return (await readTables(ensemblesPath(root), ENSEMBLES_SPEC.key)) as EnsembleEntry[];
}

/** Save the ensembles, editing only the blocks that changed, like `writeProjectEntries`. */
export async function writeEnsembleEntries(root: string, entries: EnsembleEntry[]): Promise<{ file: string; preserved: boolean }> {
  const file = ensemblesPath(root);
  const { text, preserved } = rewriteTables(await readIfExists(file), entries, ENSEMBLES_SPEC);
  await writeAtomically(file, text);
  return { file, preserved };
}

/** Create the runs folder with a .gitignore that keeps every run out of git. */
export async function ensureRunsDir(root: string): Promise<string> {
  const dir = runsPath(root);
  await mkdir(dir, { recursive: true });
  const ignore = path.join(dir, ".gitignore");
  if ((await readIfExists(ignore)) === null) {
    await writeFile(ignore, "# Ensemble runs are working files; paseo-roster keeps them out of git.\n*\n", "utf8");
  }
  return dir;
}

/**
 * Save the entries, editing only the blocks that changed. `preserved` is false
 * when the file had to be rewritten from scratch, losing its comments.
 */
export async function writeProjectEntries(root: string, entries: ProjectEntry[]): Promise<{ file: string; preserved: boolean }> {
  const file = profilesPath(root);
  const { text, preserved } = rewriteProfiles(await readIfExists(file), entries);
  await writeAtomically(file, text);
  return { file, preserved };
}

export async function readWorkflow(root: string): Promise<string | null> {
  return readIfExists(workflowPath(root));
}

/** The rules in WORKFLOW.md, or "" when the file is missing or holds only the header. */
export function workflowRules(text: string | null): string {
  if (text === null) return "";
  const normalized = text.replace(/\r\n/g, "\n");
  const body = normalized.startsWith(WORKFLOW_HEADER) ? normalized.slice(WORKFLOW_HEADER.length) : normalized;
  return body.trim();
}

/** Append one rule as a list item; continuation lines are indented under it. */
export async function appendWorkflowRule(root: string, rule: string): Promise<{ file: string; added: string }> {
  const lines = rule.trim().split(/\r?\n/);
  if (lines.length === 0 || lines[0].trim() === "") throw new Error("rule must not be empty");
  const added = [`- ${lines[0]}`, ...lines.slice(1).map((line) => (line.trim() === "" ? "" : `  ${line}`))].join("\n");
  const file = workflowPath(root);
  const current = (await readIfExists(file)) ?? WORKFLOW_HEADER;
  const separator = current.endsWith("\n") ? "" : "\n";
  await writeAtomically(file, `${current}${separator}${added}\n`);
  return { file, added };
}

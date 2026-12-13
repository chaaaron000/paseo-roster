import { defineAgentTool, type AgentToolResult } from "@getpaseo/plugin/server";
import { z } from "zod";
import { findProfile, formatProfileLine, formatWarning, launchArgs, PROFILE_FIELDS, type ProfileValues } from "./roster.ts";
import { addRule, loadRoster, removeProfile, setProfile } from "./service.ts";
import { formatProblem } from "./validate.ts";
import {
  ENSEMBLE_FIELDS,
  ENSEMBLE_MODES,
  formatEnsembleLine,
  formatEnsembleProblem,
  type EnsembleValues,
} from "./ensemble.ts";
import {
  ensembleStatus,
  formatSetupProblem,
  loadEnsembles,
  removeEnsemble,
  runEnsemble,
  setEnsemble,
} from "./ensemble-service.ts";
import { formatRun, isActive, reportHeading } from "./ensemble-run.ts";

// Every tool returns text only: Claude Code shows `structuredContent` in place of `text` when both
// are given, which would drop the hints and warnings the text carries.
function fail(message: string): AgentToolResult {
  return { isError: true, text: message };
}

const LAUNCH_HINT =
  "To start an agent with a profile, call roster_get right before create_agent, every time, and pass its provider and settings unchanged. Do not reuse values from an earlier call, memory or notes: they may be out of date.";

export const rosterList = defineAgentTool({
  name: "roster_list",
  title: "List agent profiles",
  description:
    "List the agent profiles available in this project and the project's workflow rules. " +
    "Hand work to another agent only when the user asks you to or a workflow rule says to; otherwise do the work yourself. Before you hand work over, call this and follow the rules it returns. " +
    "Profiles are the host's agent profiles with this project's overrides applied, plus project-only profiles. Each line is: name | provider/model | mode | thinking | notes.",
  input: z.object({}),
  async execute(_input, { agent, paseo }) {
    const [roster, ensembles] = await Promise.all([loadRoster(paseo, agent.cwd), loadEnsembles(agent.cwd)]);
    const lines = [`Agent profiles for ${roster.root}:`];
    if (roster.profiles.length === 0) lines.push("(none: add agent profiles in Settings > Agents, or a project-only profile with roster_set)");
    for (const profile of roster.profiles) lines.push(formatProfileLine(profile));
    if (roster.warnings.length > 0) lines.push("", "Warnings:", ...roster.warnings.map((w) => `- ${formatWarning(w)}`));
    lines.push("", `Workflow rules (${roster.workflowFile}):`, roster.workflow === "" ? "(none yet)" : roster.workflow);
    if (ensembles.ensembles.length > 0) {
      lines.push("", `Ensembles (${ensembles.file}): name | mode | members | synthesizer | notes`);
      for (const e of ensembles.ensembles) lines.push(formatEnsembleLine(e));
    }
    lines.push("", LAUNCH_HINT);
    return { text: lines.join("\n") };
  },
});

export const rosterGet = defineAgentTool({
  name: "roster_get",
  title: "Get an agent profile",
  description:
    "Return one agent profile, with this project's overrides applied, and the exact provider and settings to pass to create_agent. " +
    "Call it right before every create_agent, even for a profile you looked up earlier, and use the values it returns rather than ones you remember or noted: a profile can change at any time.",
  input: z.object({ name: z.string().min(1).describe("Profile name, as roster_list shows it (case-insensitive)") }),
  async execute({ name }, { agent, paseo }) {
    const roster = await loadRoster(paseo, agent.cwd);
    const profile = findProfile(roster.profiles, name);
    if (!profile) {
      return fail(`No profile named "${name}". Available: ${roster.profiles.map((p) => p.name).join(", ") || "(none)"}.`);
    }
    const args = launchArgs(profile);
    return { text: [formatProfileLine(profile), "", "create_agent arguments:", JSON.stringify(args, null, 2)].join("\n") };
  },
});

const valuesSchema = z
  .object({
    provider: z.string().min(1).optional().describe("Provider id, for example codex or claude"),
    model: z.string().min(1).optional().describe("Model id for that provider"),
    modeId: z.string().min(1).optional(),
    thinkingOptionId: z.string().min(1).optional(),
    featureValues: z.record(z.string(), z.unknown()).optional(),
    options: z.record(z.string(), z.unknown()).optional(),
    notes: z.string().optional().describe("What the profile is for; shown in roster_list"),
  })
  .strict();

export const rosterSet = defineAgentTool({
  name: "roster_set",
  title: "Change an agent profile for this project",
  description:
    "Change an agent profile for this project only, in .paseo/roster/profiles.toml. Use it when the user asks to change a profile for this project or to add a project-only profile. " +
    "For a host profile only the fields that differ from the host are stored, so later host changes still apply to the rest. A name no host profile has creates a project-only profile and needs provider (and usually model). " +
    "Provider, model, mode and thinking ids are checked against this host's provider catalog; a mismatch is not saved and the result lists the valid ids. " +
    "Host-wide profile changes belong in Settings > Agents > Agent profiles, not here.",
  input: z.object({
    name: z.string().min(1).describe("Profile name (case-insensitive)"),
    set: valuesSchema.optional().describe("Fields to set"),
    unset: z.array(z.enum(PROFILE_FIELDS)).optional().describe("Fields to drop so they follow the host profile again"),
    force: z.boolean().optional().describe("Save even when the catalog check fails. Only when the user confirms the catalog is out of date."),
  }),
  async execute({ name, set, unset, force }, { agent, paseo }) {
    if (!set && (!unset || unset.length === 0)) return fail("Give set, unset, or both.");
    const outcome = await setProfile(paseo, agent.cwd, name, (set ?? {}) as ProfileValues, unset ?? [], force ?? false);
    const lines = [outcome.message, ...outcome.problems.map((p) => `- ${formatProblem(p)}`)];
    if (outcome.profile) lines.push(`${outcome.ok ? "Now" : "Proposed"}: ${formatProfileLine(outcome.profile)}`);
    if (outcome.ok) lines.push(`File: ${outcome.file}`);
    return { isError: !outcome.ok, text: lines.join("\n") };
  },
});

export const rosterRemove = defineAgentTool({
  name: "roster_remove",
  title: "Remove a project profile entry",
  description:
    "Remove a profile's entry from this project's .paseo/roster/profiles.toml: a host profile's override is dropped so it follows the host again, and a project-only profile is deleted. Host profiles themselves are never changed.",
  input: z.object({ name: z.string().min(1).describe("Profile name (case-insensitive)") }),
  async execute({ name }, { agent, paseo }) {
    const result = await removeProfile(paseo, agent.cwd, name);
    return { text: result.message };
  },
});

export const rosterWorkflowAdd = defineAgentTool({
  name: "roster_workflow_add",
  title: "Add a workflow rule",
  description:
    "Append a rule to this project's .paseo/roster/WORKFLOW.md. Use it when the user states a standing rule for future work, for example \"from now on, when X, have the Y profile do it this way\". " +
    "Use it instead of your own memory or notes files: rules recorded here reach every agent in this project, whatever harness it runs on. Do not use it for a one-off instruction about the current task. Write the rule in the user's language as one self-contained item: when it applies, which profile (by its roster_list name), and how to work. " +
    "Tell the user the rule you added. If the rule applies to the current request too, follow it now.",
  input: z.object({ rule: z.string().min(1).describe("The rule, as one list item (may span lines)") }),
  async execute({ rule }, { agent, paseo }) {
    const result = await addRule(paseo, agent.cwd, rule);
    const note =
      result.profiles.length === 0
        ? "\nNote: the rule names no profile from roster_list. If it should, tell the user which profile names exist."
        : "";
    return { text: `Added to ${result.file}:\n${result.added}${note}` };
  },
});

const setupFields = {
  provider: z.string().min(1).describe("Harness (provider) id, for example claude, codex, opencode or omp"),
  model: z.string().min(1).optional().describe("Model id for that provider; left out, the provider's default"),
  modeId: z.string().min(1).optional().describe("Permission mode; pick one that lets the agent write its result file without asking"),
  thinkingOptionId: z.string().min(1).optional().describe("Thinking level, for example high"),
};
const setupSchema = z.object(setupFields).strict();
const memberSchema = z
  .object({
    ...setupFields,
    lens: z.string().optional().describe("An angle for this member only, added after the shared request"),
    label: z.string().optional().describe("Name for this member's agent and folder; defaults to the model"),
  })
  .strict();

const MODES_TEXT =
  "Modes: compare (members' results side by side, no merging), harvest (a table of which draft does each aspect best, no merging), " +
  "synthesize (one result combining the strongest parts), council (members review and rank each other's drafts without names, then the synthesis weighs the reviews).";

const SETUP_TEXT =
  "Each member is its own agent setup, not an agent profile: a harness (provider), model, and optionally a permission mode and thinking level, checked against this host's provider catalog (list_providers and list_models show the ids).";

export const rosterEnsembleRun = defineAgentTool({
  name: "roster_ensemble_run",
  title: "Run an ensemble",
  description:
    "Send one request to several agents at once, each with its own harness and model and its own folder, then compare or combine their results. " +
    'Use it only when the user asks for it (for example "ask several models", "ensemble", "get drafts from Opus, GPT and Gemini") or a workflow rule says to. ' +
    "Give a saved ensemble by name (roster_list shows them) or members for a one-off run. " +
    SETUP_TEXT +
    " " +
    MODES_TEXT +
    " Pass the user's request as prompt in their words; add only context every member needs, such as files to read. Every member gets the same text. " +
    "The run goes on in the background and writes to .paseo/roster/runs/<id>/. When it finishes you get a message with the results and what to do next, so end your turn after telling the user the run started; do not poll.",
  input: z.object({
    ensemble: z.string().min(1).optional().describe("Saved ensemble name"),
    members: z.array(memberSchema).min(2).optional().describe("Member setups for a one-off run, instead of ensemble"),
    mode: z.enum(ENSEMBLE_MODES).optional().describe("Overrides the ensemble's mode; a one-off run defaults to synthesize"),
    synthesizer: z
      .union([z.literal("self"), setupSchema])
      .optional()
      .describe('The setup that does the synthesis, or "self" for you. Overrides the ensemble setting.'),
    prompt: z.string().min(1).describe("The request every member gets"),
  }),
  async execute(input, { agent, paseo }) {
    const outcome = await runEnsemble(paseo, agent, input);
    if (!outcome.ok) return fail([outcome.message, ...outcome.problems.map((p) => `- ${p}`)].join("\n"));
    const { state } = outcome;
    const started = state.phase !== "failed";
    const lines = [
      started ? "Started." : "Could not start any member.",
      "",
      formatRun(state),
      "",
      started
        ? `When the run finishes you get a message that starts with "${reportHeading(state)}". It is this plugin reporting the run you just started, so carry out the steps it gives. Tell the user the run started and end your turn.`
        : "Tell the user why, from the errors above.",
    ];
    return { isError: !started, text: lines.join("\n") };
  },
});

export const rosterEnsembleStatus = defineAgentTool({
  name: "roster_ensemble_status",
  title: "Show ensemble runs",
  description:
    "Show one ensemble run (each member's state and result files), or the latest runs when no run is given. " +
    "You get a message when a run you started finishes, so use this only when the user asks about a run or a finish message never came; a run that stopped (for example after a restart) carries on when you look at it.",
  input: z.object({ run: z.string().min(1).optional().describe("Run id, the folder name under .paseo/roster/runs") }),
  async execute({ run }, { agent, paseo }) {
    const result = await ensembleStatus(paseo, agent.cwd, run);
    if (result.missing) return fail(`No run "${result.missing}" in ${result.dir}.`);
    if (result.runs.length === 0) return { text: `No ensemble runs yet in ${result.dir}.` };
    if (!run) {
      const lines = [`Latest ensemble runs in ${result.dir}:`];
      for (const r of result.runs) lines.push(`- ${r.id} | ${r.ensemble ?? "(one-off)"} | ${r.mode} | ${r.phase}`);
      return { text: lines.join("\n") };
    }
    const [state] = result.runs;
    const note = result.resumed
      ? "\nThe run was not being followed, so it was picked up again; you will get a message when it finishes."
      : isActive(state)
        ? "\nThe run is in progress; you will get a message when it finishes."
        : "";
    return { text: formatRun(state) + note };
  },
});

const ensembleValuesSchema = z
  .object({
    members: z.array(memberSchema).min(2).optional().describe("Member setups; replaces the whole list"),
    mode: z.enum(ENSEMBLE_MODES).optional(),
    synthesizer: setupSchema.optional().describe("The setup that does the synthesis; unset it for the agent that starts the run"),
    notes: z.string().optional().describe("What the ensemble is for; shown in roster_list"),
  })
  .strict();

export const rosterEnsembleSet = defineAgentTool({
  name: "roster_ensemble_set",
  title: "Save an ensemble",
  description:
    "Create or change a saved ensemble in this project's .paseo/roster/ensembles.toml: a named group of agents that roster_ensemble_run sends one request to. " +
    "Use it when the user asks to set up or change an ensemble. " +
    SETUP_TEXT +
    " " +
    MODES_TEXT +
    " An ensemble that could not run, or whose setups the catalog does not offer, is not saved and the result lists the valid ids.",
  input: z.object({
    name: z.string().min(1).describe("Ensemble name (case-insensitive)"),
    set: ensembleValuesSchema.optional(),
    unset: z.array(z.enum(ENSEMBLE_FIELDS)).optional().describe("Fields to drop"),
    force: z.boolean().optional().describe("Save even when the catalog check fails. Only when the user confirms the catalog is out of date."),
  }),
  async execute({ name, set, unset, force }, { agent, paseo }) {
    if (!set && (!unset || unset.length === 0)) return fail("Give set, unset, or both.");
    const outcome = await setEnsemble(paseo, agent.cwd, name, (set ?? {}) as EnsembleValues, unset ?? [], force ?? false);
    const lines = [
      outcome.message,
      ...outcome.problems.map((p) => `- ${formatEnsembleProblem(p)}`),
      ...outcome.setupProblems.map((p) => `- ${formatSetupProblem(p)}`),
    ];
    if (outcome.ok && outcome.ensemble) lines.push(`Now: ${formatEnsembleLine(outcome.ensemble)}`, `File: ${outcome.file}`);
    return { isError: !outcome.ok, text: lines.join("\n") };
  },
});

export const rosterEnsembleRemove = defineAgentTool({
  name: "roster_ensemble_remove",
  title: "Remove an ensemble",
  description: "Remove a saved ensemble from this project's .paseo/roster/ensembles.toml. Past runs stay in .paseo/roster/runs.",
  input: z.object({ name: z.string().min(1).describe("Ensemble name (case-insensitive)") }),
  async execute({ name }, { agent }) {
    const result = await removeEnsemble(agent.cwd, name);
    return { isError: !result.removed, text: result.message };
  },
});

export const ROSTER_TOOLS = [
  rosterList,
  rosterGet,
  rosterSet,
  rosterRemove,
  rosterWorkflowAdd,
  rosterEnsembleRun,
  rosterEnsembleStatus,
  rosterEnsembleSet,
  rosterEnsembleRemove,
];

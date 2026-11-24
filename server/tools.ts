import { defineAgentTool, type AgentToolResult } from "@getpaseo/plugin/server";
import { z } from "zod";
import { findProfile, formatProfileLine, formatWarning, launchArgs, PROFILE_FIELDS, type ProfileValues } from "./roster.ts";
import { addRule, loadRoster, removeProfile, setProfile } from "./service.ts";
import { formatProblem } from "./validate.ts";

function fail(message: string): AgentToolResult {
  return { isError: true, text: message };
}

const LAUNCH_HINT =
  "To start an agent with a profile, call roster_get and pass its provider and settings to create_agent unchanged.";

export const rosterList = defineAgentTool({
  name: "roster_list",
  title: "List agent profiles",
  description:
    "List the agent profiles available in this project and the project's workflow rules. " +
    "Hand work to another agent only when the user asks you to or a workflow rule says to; otherwise do the work yourself. Before you hand work over, call this and follow the rules it returns. " +
    "Profiles are the host's agent profiles with this project's overrides applied, plus project-only profiles. Each line is: name | provider/model | mode | thinking | notes.",
  input: z.object({}),
  async execute(_input, { agent, paseo }) {
    const roster = await loadRoster(paseo, agent.cwd);
    const lines = [`Agent profiles for ${roster.root}:`];
    if (roster.profiles.length === 0) lines.push("(none: add agent profiles in Settings > Agents, or a project-only profile with roster_set)");
    for (const profile of roster.profiles) lines.push(formatProfileLine(profile));
    if (roster.warnings.length > 0) lines.push("", "Warnings:", ...roster.warnings.map((w) => `- ${formatWarning(w)}`));
    lines.push("", `Workflow rules (${roster.workflowFile}):`, roster.workflow === "" ? "(none yet)" : roster.workflow);
    lines.push("", LAUNCH_HINT);
    return {
      text: lines.join("\n"),
      structuredContent: { root: roster.root, profiles: roster.profiles, warnings: roster.warnings.map(formatWarning), workflow: roster.workflow },
    };
  },
});

export const rosterGet = defineAgentTool({
  name: "roster_get",
  title: "Get an agent profile",
  description:
    "Return one agent profile, with this project's overrides applied, and the exact provider and settings to pass to create_agent. " +
    "Use the values it returns rather than ones you remember: a profile can change at any time.",
  input: z.object({ name: z.string().min(1).describe("Profile name, as roster_list shows it (case-insensitive)") }),
  async execute({ name }, { agent, paseo }) {
    const roster = await loadRoster(paseo, agent.cwd);
    const profile = findProfile(roster.profiles, name);
    if (!profile) {
      return fail(`No profile named "${name}". Available: ${roster.profiles.map((p) => p.name).join(", ") || "(none)"}.`);
    }
    const args = launchArgs(profile);
    return {
      text: [formatProfileLine(profile), "", "create_agent arguments:", JSON.stringify(args, null, 2)].join("\n"),
      structuredContent: { profile, createAgent: args },
    };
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
    return { isError: !outcome.ok, text: lines.join("\n"), structuredContent: outcome };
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
    return { text: result.message, structuredContent: result };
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
    return { text: `Added to ${result.file}:\n${result.added}${note}`, structuredContent: result };
  },
});

export const ROSTER_TOOLS = [rosterList, rosterGet, rosterSet, rosterRemove, rosterWorkflowAdd];

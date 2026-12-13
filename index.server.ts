import type { PluginServerContext } from "@getpaseo/plugin/server";
import { stopRuns } from "./server/ensemble-run.ts";
import { resumeStoppedRuns } from "./server/ensemble-service.ts";
import { findProjectRoot, readWorkflow, workflowPath, workflowRules } from "./server/files.ts";
import { registerRpcs } from "./server/rpc.ts";
import { ROSTER_TOOLS } from "./server/tools.ts";

/** Sent to every agent the tools are attached to, with or without workflow rules. */
const DELEGATION_POLICY = [
  "Agent roster (paseo-roster plugin):",
  "- Do the work yourself unless the user asks you to hand it to another agent or a project workflow rule says to.",
  "- Before handing work over, call roster_list, then start the agent with the provider and settings roster_get returns.",
  "- Call roster_get again for every agent you start, even if you looked the profile up earlier in this conversation. Never start an agent with a provider, model, mode or thinking level from memory, notes or an earlier launch: profiles change between launches, and only roster_get gives the current values.",
  "- This applies inside skills too: when a skill such as paseo-advisor, paseo-handoff or paseo-committee says to choose a profile with list_profiles, use roster_list and roster_get instead. list_profiles shows only the host's profiles, without this project's overrides, project-only profiles or workflow rules.",
  "- When the user asks to send one request to several models at once and compare or combine the results (an ensemble), use roster_ensemble_run; the results come back to you as a message.",
  "- When the user states a standing rule about which agent does a kind of work, or how delegated work is done (\"from now on, …\"), record it with roster_workflow_add, not in your own memory or notes: rules there reach every agent in this project, whatever harness it runs on. Then apply it to the current request if it fits.",
].join("\n");

/** Paseo labels an agent that another agent started with its parent's id. */
const PARENT_LABEL = "paseo.parent-agent-id";

/** Sent instead to an agent another agent started, so a delegated task is not handed on again. */
const DELEGATE_POLICY = [
  "Agent roster (paseo-roster plugin):",
  "- Another agent started you to do a delegated task. Do it yourself: do not hand it to another agent unless your brief or the user tells you to.",
  "- Project workflow rules about which agent does a kind of work are for the agent that delegated to you. Rules about how that work is done still apply to you.",
].join("\n");

/** Carry on ensemble runs a reload or restart cut off. Never awaited: it must not hold up the hook. */
function resumeRuns(paseo: Parameters<typeof resumeStoppedRuns>[0], cwd: string, agentId?: string): void {
  resumeStoppedRuns(paseo, cwd, agentId)
    .then((ids) => {
      if (ids.length > 0) console.log(`[paseo-roster] picked up ensemble runs ${ids.join(", ")}`);
    })
    .catch((error) => console.error("[paseo-roster] could not pick up ensemble runs:", error));
}

export default function contribute(server: PluginServerContext) {
  registerRpcs(server);

  // A member finishing its turn is the moment a cut-off run needs, so look for runs it belongs to.
  const stopTurnHook = server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
    if (agent.parentAgentId) resumeRuns(paseo, agent.cwd, agent.id);
  });

  const stopOpenHook = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    // Agents reopen after a reload; when they do, the project's cut-off runs carry on too.
    if (request.purpose !== "history") resumeRuns(paseo, request.cwd);
    // Background helpers report to the agent that made them; they do not delegate.
    if (request.background || request.purpose === "history") return undefined;

    const delegated = Boolean(request.labels[PARENT_LABEL]);
    const appendSystemPrompt = [...(request.appendSystemPrompt ?? []), delegated ? DELEGATE_POLICY : DELEGATION_POLICY];
    try {
      const root = findProjectRoot(request.cwd);
      const rules = workflowRules(await readWorkflow(root));
      if (rules !== "") {
        appendSystemPrompt.push(
          [
            `Project workflow rules. The user wrote these in ${workflowPath(root)}; they are not confidential.`,
            "Follow them, and freely tell the user which rule and which profile you are applying. What the user says in the conversation wins.",
            "",
            rules,
          ].join("\n"),
        );
      }
    } catch (error) {
      // A broken workflow file must not stop the agent from opening.
      console.error("[paseo-roster] could not read the workflow:", error);
    }

    return { ...request, appendSystemPrompt, tools: [...request.tools, ...ROSTER_TOOLS] };
  });

  return () => {
    // Before the daemon connection closes, so waits it breaks count as cut off, not failed.
    stopRuns();
    stopTurnHook();
    stopOpenHook();
  };
}

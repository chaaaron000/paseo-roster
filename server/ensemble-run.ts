/**
 * Ensemble runs: send one request to every member, wait for all of them, run
 * the council's review round, then the synthesis, and tell the agent that
 * started the run.
 *
 * The run's state lives in `<runs>/<id>/run.json` and is saved after every step,
 * so a run the plugin lost track of (a daemon restart, a plugin reload) carries
 * on from where it was: when one of its agents finishes a turn, when an agent
 * opens in its project, or when `roster_ensemble_status` looks at it.
 */
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  draftLetter,
  formatSetup,
  hasSynthesis,
  memberBrief,
  reviewBrief,
  runId,
  shuffled,
  synthesisBrief,
  type EnsembleMember,
  type EnsembleMode,
} from "./ensemble.ts";
import { ensureRunsDir, runsPath, writeAtomically } from "./files.ts";
import type { LaunchArgs } from "./roster.ts";

const PARENT_LABEL = "paseo.parent-agent-id";
const RUN_LABEL = "paseo-roster.ensemble-run";
/** Which step of the run an agent is for: `member:<slug>` or `synthesizer`. */
const STEP_LABEL = "paseo-roster.ensemble-step";

const memberStep = (member: { slug: string }) => `member:${member.slug}`;
const SYNTHESIZER_STEP = "synthesizer";

export type StepStatus = "pending" | "running" | "done" | "failed";
export type RunPhase = "drafting" | "reviewing" | "synthesizing" | "done" | "failed";

export interface MemberState extends EnsembleMember {
  launch: LaunchArgs;
  agentId?: string;
  status: StepStatus;
  error?: string;
  review?: { file: string; status: StepStatus; error?: string };
}

export interface SynthesizerState {
  /** The setup, as `provider/model, mode m, thinking t`. */
  name: string;
  launch: LaunchArgs;
  agentId?: string;
  status: StepStatus;
  error?: string;
}

export interface RunState {
  version: 1;
  id: string;
  ensemble: string | null;
  mode: EnsembleMode;
  createdAt: string;
  updatedAt: string;
  dir: string;
  cwd: string;
  leadAgentId: string;
  phase: RunPhase;
  members: MemberState[];
  /** Null when the agent that started the run does the synthesis itself. */
  synthesizer: SynthesizerState | null;
  /** Council only: which member's draft each letter is. */
  anonymous?: { letter: string; slug: string }[];
  notified: boolean;
  error?: string;
}

export interface WaitResult {
  status: "idle" | "error" | "permission" | "timeout";
  error: string | null;
  lastMessage: string | null;
}

/** The few agent operations a run needs; `paseoAgents` backs them with Paseo, tests with fakes. */
export interface AgentPort {
  /** `runId` and `step` go on the agent as labels, so `find` can tell it is there. */
  create(options: { launch: LaunchArgs; cwd: string; parent: string; title: string; prompt: string; runId: string; step: string }): Promise<string>;
  /** The agent already made for this step of the run, if any (archived ones too). */
  find(runId: string, step: string): Promise<string | null>;
  /** Send a prompt and wait for that turn, like `waitForFinish` after it. */
  run(agentId: string, text: string, timeoutMs: number): Promise<WaitResult>;
  wait(agentId: string, timeoutMs: number): Promise<WaitResult>;
  /** Tell the lead without cutting into a turn it is running. */
  notify(agentId: string, text: string, sourceAgentId?: string): Promise<void>;
}

type PaseoLike = {
  agents: {
    create(options: Record<string, unknown>): Promise<{ id: string }>;
    list(options: Record<string, unknown>): Promise<{ entries: { agent: { id: string } }[] }>;
    ref(id: string): {
      run(text: string, options?: Record<string, unknown>): Promise<WaitResult>;
      waitForFinish(timeoutMs?: number): Promise<WaitResult>;
      send(text: string, options?: Record<string, unknown>): Promise<void>;
    };
  };
};

export function paseoAgents(paseo: unknown): AgentPort {
  const api = paseo as PaseoLike;
  return {
    async create({ launch, cwd, parent, title, prompt, runId: id, step }) {
      const config: Record<string, unknown> = { provider: launch.provider };
      if (launch.settings.modeId) config.modeId = launch.settings.modeId;
      if (launch.settings.thinkingOptionId) config.thinkingOptionId = launch.settings.thinkingOptionId;
      if (launch.settings.features) config.options = launch.settings.features;
      const handle = await api.agents.create({
        config,
        cwd,
        parent,
        title,
        prompt,
        background: false,
        labels: { [PARENT_LABEL]: parent, [RUN_LABEL]: id, [STEP_LABEL]: step },
      });
      return handle.id;
    },
    async find(id, step) {
      const { entries } = await api.agents.list({
        filter: { labels: { [RUN_LABEL]: id, [STEP_LABEL]: step }, includeArchived: true },
        sort: [{ key: "created_at", direction: "asc" }],
        page: { limit: 1 },
      });
      return entries[0]?.agent.id ?? null;
    },
    run: (agentId, text, timeoutMs) => api.agents.ref(agentId).run(text, { timeoutMs }),
    wait: (agentId, timeoutMs) => api.agents.ref(agentId).waitForFinish(timeoutMs),
    async notify(agentId, text, sourceAgentId) {
      const lead = api.agents.ref(agentId);
      try {
        await lead.send(text, { activeTurnBehavior: "queue", ...(sourceAgentId ? { sourceAgentId } : {}) });
      } catch {
        // A host that refuses to queue a message from this source still takes it plainly.
        await lead.send(text);
      }
    },
  };
}

export interface RunTiming {
  /** How long one wait call may block. */
  chunkMs: number;
  /** Pause before asking again while an agent waits for a permission. */
  permissionPauseMs: number;
  /** Give up on an agent after this long. */
  maxMs: number;
}

const DEFAULT_TIMING: RunTiming = { chunkMs: 10 * 60_000, permissionPauseMs: 15_000, maxMs: 6 * 60 * 60_000 };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// --- Files ------------------------------------------------------------------

export function runFile(dir: string): string {
  return path.join(dir, "run.json");
}

function memberDir(state: RunState, slug: string): string {
  return path.join(state.dir, slug);
}

function reviewDir(state: RunState): string {
  return path.join(state.dir, "review");
}

export function synthesisFile(state: RunState): string {
  return path.join(state.dir, "synthesis.md");
}

async function readPrompt(state: RunState): Promise<string> {
  return readFile(path.join(state.dir, "prompt.md"), "utf8");
}

export async function readRun(dir: string): Promise<RunState> {
  return JSON.parse(await readFile(runFile(dir), "utf8")) as RunState;
}

/** The most recent runs first. Folders without a readable run.json are skipped. */
export async function listRuns(root: string, limit = 10): Promise<RunState[]> {
  let names: string[];
  try {
    names = await readdir(runsPath(root));
  } catch {
    return [];
  }
  const runs: RunState[] = [];
  for (const name of names.sort().reverse()) {
    if (runs.length >= limit) break;
    try {
      runs.push(await readRun(path.join(runsPath(root), name)));
    } catch {
      // not a run
    }
  }
  return runs;
}

/** Saves of one run go out one at a time, so parallel members never race on run.json. */
const saving = new Map<string, Promise<void>>();

function save(state: RunState): Promise<void> {
  state.updatedAt = new Date().toISOString();
  const text = `${JSON.stringify(state, null, 2)}\n`;
  const previous = saving.get(state.dir) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => writeAtomically(runFile(state.dir), text));
  saving.set(state.dir, next);
  return next;
}

/** Keep the agent's own file; else write its final reply there. False when there is neither. */
async function ensureResult(file: string, lastMessage: string | null): Promise<boolean> {
  if (existsSync(file)) return true;
  if (!lastMessage || lastMessage.trim() === "") return false;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${lastMessage.trim()}\n`, "utf8");
  return true;
}

// --- Driving a run ------------------------------------------------------------

/** Wait until the agent's turn ends; permission prompts and long turns just mean more waiting. */
async function settle(port: AgentPort, agentId: string, first: Promise<WaitResult>, timing: RunTiming): Promise<WaitResult> {
  const started = Date.now();
  let result = await first;
  for (;;) {
    if (result.status === "idle" || result.status === "error") return result;
    if (Date.now() - started > timing.maxMs) {
      return { status: "error", error: `no result after ${Math.round(timing.maxMs / 60_000)} minutes`, lastMessage: null };
    }
    if (result.status === "permission") await sleep(timing.permissionPauseMs);
    result = await port.wait(agentId, timing.chunkMs);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Set when the plugin stops: a wait that breaks after this was cut off, not failed by its agent. */
let stopping = false;

/** Call from the plugin's cleanup, before its daemon connection closes. */
export function stopRuns(): void {
  stopping = true;
}

/** The run lost its daemon connection. Its state is left as it was, for the next process to pick up. */
class Interrupted extends Error {}

/** True when `error` means this process lost the daemon (stopping or disconnected), not that an agent failed. */
export function isInterruption(error: unknown): boolean {
  if (stopping) return true;
  const e = (error ?? {}) as { code?: unknown; name?: unknown; message?: unknown };
  if (e.code === "DAEMON_CONNECTION_LOST" || e.name === "DaemonConnectionError") return true;
  return typeof e.message === "string" && /daemon client closed|transport not connected/i.test(e.message);
}

/**
 * Start (or pick up) one agent step: create the agent with `prompt` the first
 * time, otherwise wait for the turn it is in. Returns the turn's result.
 *
 * An agent made just before the plugin stopped is not in run.json yet; it is
 * found by its labels and taken over, so the step never gets a second agent.
 */
async function agentStep(
  port: AgentPort,
  state: RunState,
  step: { agentId?: string; status: StepStatus; launch: LaunchArgs; error?: string },
  stepId: string,
  title: string,
  prompt: () => Promise<string>,
  timing: RunTiming,
): Promise<WaitResult | null> {
  try {
    if (!step.agentId) {
      step.agentId =
        (await port.find(state.id, stepId)) ??
        (await port.create({ launch: step.launch, cwd: state.cwd, parent: state.leadAgentId, title, prompt: await prompt(), runId: state.id, step: stepId }));
      step.status = "running";
      await save(state);
    }
    return await settle(port, step.agentId, port.wait(step.agentId, timing.chunkMs), timing);
  } catch (error) {
    if (isInterruption(error)) throw new Interrupted(errorText(error));
    step.status = "failed";
    step.error = errorText(error);
    await save(state);
    return null;
  }
}

async function draft(port: AgentPort, state: RunState, member: MemberState, timing: RunTiming): Promise<void> {
  if (member.status === "done" || member.status === "failed") return;
  const dir = memberDir(state, member.slug);
  const title = `${state.ensemble ?? "Ensemble"}: ${member.label}`;
  const prompt = async () =>
    memberBrief({ prompt: await readPrompt(state), runDir: state.dir, memberDir: dir, count: state.members.length, lens: member.lens });
  const result = await agentStep(port, state, member, memberStep(member), title, prompt, timing);
  if (!result) return;
  if (result.status === "error") {
    member.status = "failed";
    member.error = result.error ?? "the agent stopped with an error";
  } else if (await ensureResult(path.join(dir, "result.md"), result.lastMessage)) {
    member.status = "done";
  } else {
    member.status = "failed";
    member.error = "finished without writing result.md or replying";
  }
  await save(state);
}

async function review(port: AgentPort, state: RunState, member: MemberState, timing: RunTiming): Promise<void> {
  const step = member.review!;
  if (step.status === "done" || step.status === "failed") return;
  const letters = state.anonymous!.map((a) => a.letter);
  let result: WaitResult;
  try {
    if (step.status === "pending") {
      step.status = "running";
      await save(state);
      const text = reviewBrief({ draftsDir: path.join(reviewDir(state), "drafts"), letters, reviewFile: step.file });
      result = await settle(port, member.agentId!, port.run(member.agentId!, text, timing.chunkMs), timing);
    } else {
      result = await settle(port, member.agentId!, port.wait(member.agentId!, timing.chunkMs), timing);
    }
  } catch (error) {
    if (isInterruption(error)) throw new Interrupted(errorText(error));
    result = { status: "error", error: errorText(error), lastMessage: null };
  }
  if (result.status === "error") {
    step.status = "failed";
    step.error = result.error ?? "the agent stopped with an error";
  } else if (await ensureResult(step.file, result.lastMessage)) {
    step.status = "done";
  } else {
    step.status = "failed";
    step.error = "finished without writing the review or replying";
  }
  await save(state);
}

async function startReview(port: AgentPort, state: RunState, timing: RunTiming): Promise<void> {
  const done = state.members.filter((m) => m.status === "done");
  if (!state.anonymous) {
    // Letters in a shuffled order, so a draft's letter does not give away its member.
    state.anonymous = shuffled(done).map((m, i) => ({ letter: draftLetter(i), slug: m.slug }));
    for (const { letter, slug } of state.anonymous) {
      await cp(memberDir(state, slug), path.join(reviewDir(state), "drafts", letter), { recursive: true });
    }
    // Review files are numbered in another shuffled order, so a review does not give away its reviewer either.
    shuffled(done).forEach((m, i) => {
      m.review = { file: path.join(reviewDir(state), `review-${i + 1}.md`), status: "pending" };
    });
    await save(state);
  }
  await Promise.all(done.map((m) => review(port, state, m, timing)));
}

function draftsForSynthesis(state: RunState): { name: string; dir: string }[] {
  if (state.mode === "council" && state.anonymous) {
    return state.anonymous.map(({ letter }) => ({ name: `Draft ${letter}`, dir: path.join(reviewDir(state), "drafts", letter) }));
  }
  return state.members.filter((m) => m.status === "done").map((m) => ({ name: m.label, dir: memberDir(state, m.slug) }));
}

function reviewFiles(state: RunState): string[] {
  return state.members.filter((m) => m.review?.status === "done").map((m) => m.review!.file).sort();
}

async function synthesisPrompt(state: RunState): Promise<string> {
  return synthesisBrief({
    mode: state.mode as Exclude<EnsembleMode, "compare">,
    prompt: await readPrompt(state),
    runDir: state.dir,
    drafts: draftsForSynthesis(state),
    reviewFiles: reviewFiles(state),
  });
}

async function synthesize(port: AgentPort, state: RunState, timing: RunTiming): Promise<void> {
  const step = state.synthesizer;
  if (!step || step.status === "done" || step.status === "failed") return;
  const title = `${state.ensemble ?? "Ensemble"}: synthesis`;
  const result = await agentStep(port, state, step, SYNTHESIZER_STEP, title, () => synthesisPrompt(state), timing);
  if (!result) return;
  if (result.status === "error") {
    step.status = "failed";
    step.error = result.error ?? "the agent stopped with an error";
  } else if (await ensureResult(synthesisFile(state), result.lastMessage)) {
    step.status = "done";
  } else {
    step.status = "failed";
    step.error = "finished without writing synthesis.md or replying";
  }
  await save(state);
}

/** Runs this plugin process is driving right now, by folder. */
const active = new Map<string, Promise<void>>();

export function isActive(state: RunState): boolean {
  return active.has(state.dir);
}

async function advance(port: AgentPort, state: RunState, timing: RunTiming): Promise<void> {
  if (state.phase === "drafting") {
    await Promise.all(state.members.map((m) => draft(port, state, m, timing)));
    const done = state.members.filter((m) => m.status === "done").length;
    if (done === 0) {
      state.phase = "failed";
      state.error = "no member produced a result";
    } else if (state.mode === "council" && done >= 2) {
      state.phase = "reviewing";
    } else {
      state.phase = hasSynthesis(state.mode) ? "synthesizing" : "done";
    }
    await save(state);
  }
  if (state.phase === "reviewing") {
    await startReview(port, state, timing);
    state.phase = "synthesizing";
    await save(state);
  }
  if (state.phase === "synthesizing") {
    await synthesize(port, state, timing);
    state.phase = "done";
    await save(state);
  }
  if (!state.notified) {
    const source = state.synthesizer?.agentId ?? state.members.find((m) => m.agentId)?.agentId;
    try {
      await port.notify(state.leadAgentId, await finishedMessage(state), source);
      state.notified = true;
      await save(state);
    } catch (error) {
      console.error(`[paseo-roster] could not tell ${state.leadAgentId} that run ${state.id} finished:`, error);
    }
  }
}

/** Drive a run to its end in the background; a second call for the same run joins the first. */
export function drive(port: AgentPort, state: RunState, timing: RunTiming = DEFAULT_TIMING): Promise<void> {
  const running = active.get(state.dir);
  if (running) return running;
  const task = advance(port, state, timing)
    .catch(async (error) => {
      if (error instanceof Interrupted) {
        console.error(`[paseo-roster] ensemble run ${state.id} was cut off (${error.message}); it carries on when the plugin is back.`);
        return;
      }
      console.error(`[paseo-roster] ensemble run ${state.id} stopped:`, error);
      state.phase = "failed";
      state.error = errorText(error);
      await save(state).catch(() => undefined);
    })
    .finally(() => active.delete(state.dir));
  active.set(state.dir, task);
  return task;
}

/** Pick a run back up when nothing in this process is driving it and it has not finished or reported. */
export function resume(port: AgentPort, state: RunState, timing: RunTiming = DEFAULT_TIMING): boolean {
  if (isActive(state)) return false;
  if ((state.phase === "done" || state.phase === "failed") && state.notified) return false;
  void drive(port, state, timing);
  return true;
}

export interface StartInput {
  root: string;
  cwd: string;
  leadAgentId: string;
  ensemble: string | null;
  mode: EnsembleMode;
  prompt: string;
  members: (EnsembleMember & { launch: LaunchArgs })[];
  synthesizer: { name: string; launch: LaunchArgs } | null;
  now?: Date;
}

/**
 * Create the run folder, write the request, and start every member. Returns
 * once the agents exist; the rest of the run goes on in the background.
 */
export async function startRun(port: AgentPort, input: StartInput, timing: RunTiming = DEFAULT_TIMING): Promise<RunState> {
  const runs = await ensureRunsDir(input.root);
  let id = runId(input.ensemble ?? "ensemble", input.now);
  for (let n = 2; existsSync(path.join(runs, id)); n++) id = `${runId(input.ensemble ?? "ensemble", input.now)}-${n}`;
  const dir = path.join(runs, id);

  // Claim the run before its run.json exists. Creating a member fires agent.open.before,
  // which picks up the project's unfinished runs: unclaimed, this one would look cut off
  // and every member would be started a second time.
  let release!: () => void;
  active.set(dir, new Promise<void>((resolve) => (release = resolve)));
  let state: RunState;
  try {
    state = await createRun(port, input, id, dir);
  } finally {
    // drive() below claims the run again at once: nothing can come between.
    active.delete(dir);
    release();
  }
  if (state.phase !== "failed") void drive(port, state, timing);
  return state;
}

async function createRun(port: AgentPort, input: StartInput, id: string, dir: string): Promise<RunState> {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "prompt.md"), `${input.prompt.trim()}\n`, "utf8");
  for (const m of input.members) await mkdir(path.join(dir, m.slug), { recursive: true });

  const now = (input.now ?? new Date()).toISOString();
  const state: RunState = {
    version: 1,
    id,
    ensemble: input.ensemble,
    mode: input.mode,
    createdAt: now,
    updatedAt: now,
    dir,
    cwd: input.cwd,
    leadAgentId: input.leadAgentId,
    phase: "drafting",
    members: input.members.map((m) => ({ ...m, status: "pending" as StepStatus })),
    synthesizer: input.synthesizer && hasSynthesis(input.mode) ? { ...input.synthesizer, status: "pending" } : null,
    notified: false,
  };
  await save(state);

  // Create every member before returning, so the caller sees the agents (or why one failed).
  await Promise.all(
    state.members.map(async (member) => {
      const prompt = memberBrief({
        prompt: input.prompt,
        runDir: dir,
        memberDir: memberDir(state, member.slug),
        count: state.members.length,
        lens: member.lens,
      });
      try {
        member.agentId = await port.create({
          launch: member.launch,
          cwd: state.cwd,
          parent: state.leadAgentId,
          title: `${state.ensemble ?? "Ensemble"}: ${member.label}`,
          prompt,
          runId: id,
          step: memberStep(member),
        });
        member.status = "running";
      } catch (error) {
        member.status = "failed";
        member.error = errorText(error);
      }
    }),
  );
  if (state.members.every((m) => m.status === "failed")) {
    // The caller reports this from the tool result; there is nothing to wait for.
    state.phase = "failed";
    state.error = "no member could be started";
    state.notified = true;
    await save(state);
    return state;
  }
  await save(state);
  return state;
}

// --- Reporting ----------------------------------------------------------------

function stepLine(status: StepStatus, error?: string): string {
  return status === "failed" ? `failed: ${error ?? "unknown error"}` : status;
}

/** What the run holds now, for agents. */
export function formatRun(state: RunState): string {
  const lines = [
    `Ensemble run ${state.id}${state.ensemble ? ` (${state.ensemble})` : ""}, mode ${state.mode}: ${state.phase}${state.error ? ` (${state.error})` : ""}`,
    `Folder: ${state.dir}`,
    `Request: ${path.join(state.dir, "prompt.md")}`,
    "Members:",
  ];
  for (const m of state.members) {
    const result = m.status === "done" ? ` -> ${path.join(memberDir(state, m.slug), "result.md")}` : "";
    lines.push(`- ${m.label} (${formatSetup(m)}${m.lens ? `; lens: ${m.lens}` : ""}): ${stepLine(m.status, m.error)}${result}`);
    if (m.review) lines.push(`  review: ${stepLine(m.review.status, m.review.error)}${m.review.status === "done" ? ` -> ${m.review.file}` : ""}`);
  }
  if (state.anonymous) {
    const label = (slug: string) => state.members.find((m) => m.slug === slug)?.label ?? slug;
    lines.push(`Drafts in the review: ${state.anonymous.map((a) => `${a.letter} = ${label(a.slug)}`).join(", ")}`);
  }
  if (hasSynthesis(state.mode)) {
    if (state.synthesizer) {
      const s = state.synthesizer;
      lines.push(`Synthesis by ${s.name}: ${stepLine(s.status, s.error)}${s.status === "done" ? ` -> ${synthesisFile(state)}` : ""}`);
    } else {
      lines.push("Synthesis: by the agent that started the run, once the members are done.");
    }
  }
  return lines.join("\n");
}

async function nextSteps(state: RunState): Promise<string> {
  if (state.phase === "failed") return "No member produced a result. Tell the user why, from the errors above.";
  if (state.mode === "compare") {
    return "Mode compare: do not merge the drafts. Tell the user where each result is and, in a few lines each, how they differ.";
  }
  if (state.synthesizer?.status === "done") {
    return `Read ${synthesisFile(state)} and report it to the user, including which member each idea came from.`;
  }
  const why = state.synthesizer ? `The synthesizer ${state.synthesizer.name} failed, so do the synthesis yourself:` : "Do the synthesis yourself:";
  return [why, "", await synthesisPrompt(state), "", "Then report the result to the user."].join("\n");
}

/** The first line of the finish message; the run tool tells the lead to expect it. */
export function reportHeading(state: RunState): string {
  return `[paseo-roster] Ensemble run ${state.id} finished`;
}

export async function finishedMessage(state: RunState): Promise<string> {
  return [
    `${reportHeading(state)}.`,
    "You started this run with roster_ensemble_run for the user's request. This message is the paseo-roster plugin's report of it, sent on the run's behalf; the steps at the end are the rest of that same task.",
    "",
    formatRun(state),
    "",
    await nextSteps(state),
  ].join("\n");
}

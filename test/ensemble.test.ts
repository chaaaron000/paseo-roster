import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  draftLetter,
  formatEnsembleLine,
  normalizeMembers,
  removeEnsembleEntry,
  resolveEnsemble,
  resolveMembers,
  runId,
  setEnsembleEntry,
  setupLaunch,
  slugify,
  synthesisBrief,
  type MemberConfig,
} from "../server/ensemble.ts";
import { drive, isInterruption, readRun, resume, startRun, type AgentPort, type RunState, type WaitResult } from "../server/ensemble-run.ts";
import { resumeStoppedRuns } from "../server/ensemble-service.ts";
import { ensemblesPath, ensureRunsDir, readEnsembleEntries, writeEnsembleEntries } from "../server/files.ts";

const opus: MemberConfig = { provider: "claude", model: "claude-opus-5-5" };
const sol: MemberConfig = { provider: "codex", model: "gpt-6.2-sol", thinkingOptionId: "high" };
const neon: MemberConfig = { provider: "omp", model: "google/gemini4neon", modeId: "full", thinkingOptionId: "high" };

describe("ensemble members", () => {
  it("names members by model, numbers repeats, and keeps lenses and labels", () => {
    const { members, problems } = resolveMembers([opus, { ...opus, lens: "bold" }, { ...sol, label: "Codex" }, neon]);
    assert.deepEqual(problems, []);
    assert.deepEqual(
      members.map((m) => [m.label, m.slug, m.lens]),
      [
        ["claude-opus-5-5", "claude-opus-5-5", undefined],
        ["claude-opus-5-5 2", "claude-opus-5-5-2", "bold"],
        ["Codex", "Codex", undefined],
        ["google/gemini4neon", "google-gemini4neon", undefined],
      ],
    );
    assert.deepEqual(setupLaunch(neon), { provider: "omp/google/gemini4neon", settings: { modeId: "full", thinkingOptionId: "high" } });
    assert.deepEqual(setupLaunch({ provider: "claude" }), { provider: "claude", settings: {} });
  });

  it("reports entries without a harness, and too few members", () => {
    assert.deepEqual(resolveMembers([opus, "Opus", { model: "x" }]).problems, [
      { code: "bad-member", index: 1 },
      { code: "bad-member", index: 2 },
    ]);
    assert.deepEqual(resolveMembers([opus]).problems, [{ code: "too-few-members" }]);
    assert.deepEqual(normalizeMembers([opus, "Opus", { ...sol, lens: " " }]), [opus, sol]);
  });

  it("resolves mode and synthesizer, and says why an ensemble cannot run", () => {
    const ok = resolveEnsemble({ name: "design", members: [opus, sol], synthesizer: { provider: "claude", model: "claude-opus-5-5" } });
    assert.equal(ok.mode, "synthesize");
    assert.deepEqual(ok.synthesizer, { provider: "claude", model: "claude-opus-5-5" });
    assert.deepEqual(ok.problems, []);
    assert.match(formatEnsembleLine(ok), /gpt-6\.2-sol \(codex\/gpt-6\.2-sol, thinking high\)/);
    const bad = resolveEnsemble({ name: "x", members: [opus, sol], mode: "vote", synthesizer: "Opus" });
    assert.deepEqual(bad.problems, [{ code: "bad-mode", mode: "vote" }, { code: "bad-synthesizer" }]);
    assert.match(formatEnsembleLine(bad), /\[cannot run: Unknown mode "vote"/);
  });

  it("makes safe folder names and sortable run ids", () => {
    assert.equal(slugify('UI: "home" / v2', "x"), "UI-home-v2");
    assert.equal(slugify("...", "fallback"), "fallback");
    assert.equal(slugify("디자인 패널", "x"), "디자인-패널");
    assert.equal(runId("design", new Date(2026, 10, 24, 9, 5, 7)), "20261124-090507-design");
    assert.deepEqual([0, 1, 25, 26, 27].map(draftLetter), ["A", "B", "Z", "AA", "AB"]);
  });
});

describe("ensemble entries", async () => {
  const base = await mkdtemp(path.join(tmpdir(), "paseo-roster-ens-"));
  after(() => rm(base, { recursive: true, force: true }));

  it("creates, edits, and removes entries, dropping empty fields", () => {
    let { entries, created } = setEnsembleEntry([], "design", {
      members: [opus, { ...sol, lens: "  ", model: " gpt-6.2-sol " }],
      mode: "council",
      synthesizer: { provider: "claude", model: "" },
    });
    assert.equal(created, true);
    assert.deepEqual(entries, [{ name: "design", mode: "council", members: [opus, sol], synthesizer: { provider: "claude" } }]);
    ({ entries } = setEnsembleEntry(entries, "DESIGN", { notes: "UI drafts" }, ["mode", "synthesizer"]));
    assert.deepEqual(entries, [{ name: "design", members: [opus, sol], notes: "UI drafts" }]);
    assert.equal(removeEnsembleEntry(entries, "Design").removed, "design");
    assert.equal(removeEnsembleEntry(entries, "other").removed, null);
  });

  it("writes one member per line, and keeps the comments above an edited ensemble", async () => {
    const root = path.join(base, "toml");
    await writeEnsembleEntries(root, [{ name: "design", mode: "harvest", members: [opus, { ...neon, lens: "bold" }] }]);
    const text = await readFile(ensemblesPath(root), "utf8");
    assert.match(text, /^# paseo-roster: this project's ensembles/);
    assert.match(
      text,
      /\nmembers = \[\n  \{ provider = "claude", model = "claude-opus-5-5" \},\n  \{ provider = "omp", model = "google\/gemini4neon", modeId = "full", thinkingOptionId = "high", lens = "bold" \},\n\]\n/,
    );
    await writeFile(ensemblesPath(root), text.replace("[[ensembles]]", "# for UI work\n[[ensembles]]"));
    const entries = await readEnsembleEntries(root);
    assert.deepEqual(JSON.parse(JSON.stringify(entries[0].members)), [opus, { ...neon, lens: "bold" }]);
    const { preserved } = await writeEnsembleEntries(root, setEnsembleEntry(entries, "design", { notes: "n" }).entries);
    assert.equal(preserved, true);
    const edited = await readFile(ensemblesPath(root), "utf8");
    assert.match(edited, /# for UI work\n\[\[ensembles\]\]/);
    assert.match(edited, /notes = "n"/);
  });

  it("keeps runs out of git", async () => {
    const dir = await ensureRunsDir(path.join(base, "runs"));
    assert.equal(await readFile(path.join(dir, ".gitignore"), "utf8"), "# Ensemble runs are working files; paseo-roster keeps them out of git.\n*\n");
  });
});

/** Agents that reply at once; `outcomes` changes what one agent's turns end with. */
function fakePort(outcomes: Record<string, Partial<WaitResult> | "throw"> = {}) {
  let next = 0;
  const created: { id: string; title: string; prompt: string; provider: string; runId: string; step: string }[] = [];
  const sent: { id: string; text: string }[] = [];
  const notes: { id: string; text: string; source?: string }[] = [];
  const reply = (id: string, text: string): WaitResult => {
    const title = created.find((c) => c.id === id)?.title ?? id;
    const outcome = outcomes[title];
    return { status: "idle", error: null, lastMessage: `${text} from ${title}`, ...(outcome && outcome !== "throw" ? outcome : {}) };
  };
  const port: AgentPort = {
    async create({ launch, title, prompt, runId, step }) {
      if (outcomes[title] === "throw") throw new Error(`cannot start ${title}`);
      const id = `agent-${++next}`;
      created.push({ id, title, prompt, provider: launch.provider, runId, step });
      return id;
    },
    async find(runId, step) {
      return created.find((c) => c.runId === runId && c.step === step)?.id ?? null;
    },
    async run(id, text) {
      sent.push({ id, text });
      return reply(id, "review");
    },
    async wait(id) {
      return reply(id, "draft");
    },
    async notify(id, text, source) {
      notes.push({ id, text, source });
    },
  };
  return { port, created, sent, notes };
}

const timing = { chunkMs: 10, permissionPauseMs: 1, maxMs: 1000 };

/** Short labels keep the agent titles and folder names in these tests readable. */
const SETUPS: Record<string, MemberConfig> = {
  Opus: { provider: "claude", model: "opus", label: "Opus" },
  GPT: { provider: "codex", model: "gpt-6", label: "GPT" },
};

function members(names: string[]) {
  const { members: list } = resolveMembers(names.map((n) => SETUPS[n]));
  return list.map((m) => ({ ...m, launch: setupLaunch(m) }));
}

describe("ensemble runs", async () => {
  const base = await mkdtemp(path.join(tmpdir(), "paseo-roster-run-"));
  after(() => rm(base, { recursive: true, force: true }));
  let n = 0;
  const input = (extra: Partial<Parameters<typeof startRun>[1]>) => ({
    root: path.join(base, `p${++n}`),
    cwd: base,
    leadAgentId: "lead",
    ensemble: "design",
    mode: "compare" as const,
    prompt: "Design a login screen.",
    members: members(["Opus", "GPT"]),
    synthesizer: null,
    ...extra,
  });

  it("compare: every member gets the same request in its own folder, and the lead hears back", async () => {
    const { port, created, notes } = fakePort();
    const state = await startRun(port, input({}), timing);
    await drive(port, state, timing);
    const done = await readRun(state.dir);
    assert.equal(done.phase, "done");
    assert.equal(done.notified, true);
    assert.deepEqual(created.map((c) => c.title), ["design: Opus", "design: GPT"]);
    assert.deepEqual(created.map((c) => c.provider), ["claude/opus", "codex/gpt-6"]);
    for (const c of created) assert.match(c.prompt, /<<<\nDesign a login screen\.\n>>>/);
    assert.match(created[0].prompt, new RegExp(`${path.join(state.dir, "Opus").replace(/\\/g, "\\\\")}/result\\.md`));
    assert.equal(await readFile(path.join(state.dir, "Opus", "result.md"), "utf8"), "draft from design: Opus\n");
    assert.equal(await readFile(path.join(state.dir, "prompt.md"), "utf8"), "Design a login screen.\n");
    assert.equal(notes.length, 1);
    assert.equal(notes[0].id, "lead");
    assert.match(notes[0].text, /Mode compare: do not merge/);
  });

  it("keeps a result file the member wrote itself", async () => {
    const { port } = fakePort();
    const state = await startRun(port, input({}), timing);
    await writeFile(path.join(state.dir, "GPT", "result.md"), "my own file\n");
    await drive(port, state, timing);
    assert.equal(await readFile(path.join(state.dir, "GPT", "result.md"), "utf8"), "my own file\n");
  });

  it("council: anonymous drafts, a review from each member, then the synthesizer", async () => {
    const { port, created, sent, notes } = fakePort();
    const synth = { provider: "omp", model: "google/gemini4neon" };
    const state = await startRun(
      port,
      input({ mode: "council", members: members(["Opus", "GPT", "Opus"]), synthesizer: { name: "omp/google/gemini4neon", launch: setupLaunch(synth) } }),
      timing,
    );
    await drive(port, state, timing);
    const done = await readRun(state.dir);
    assert.equal(done.phase, "done");
    assert.deepEqual(done.anonymous!.map((a) => a.letter), ["A", "B", "C"]);
    assert.deepEqual(done.anonymous!.map((a) => a.slug).sort(), ["GPT", "Opus", "Opus-2"]);
    assert.deepEqual((await readdir(path.join(state.dir, "review", "drafts"))).sort(), ["A", "B", "C"]);
    assert.equal(sent.length, 3);
    assert.deepEqual(done.members.map((m) => m.review?.status), ["done", "done", "done"]);
    const synthesis = created.find((c) => c.title === "design: synthesis")!;
    assert.match(synthesis.prompt, /mode council/);
    assert.match(synthesis.prompt, /- Draft A: /);
    assert.doesNotMatch(synthesis.prompt, /- Opus: /);
    assert.match(synthesis.prompt, /review-1\.md/);
    assert.equal(existsSync(path.join(state.dir, "synthesis.md")), true);
    assert.match(notes[0].text, /Read .*synthesis\.md and report it/);
    assert.match(notes[0].text, /Drafts in the review: A = /);
    assert.equal(notes[0].source, synthesis.id);
  });

  it("synthesize without a synthesizer hands the step to the lead", async () => {
    const { port, notes } = fakePort();
    const state = await startRun(port, input({ mode: "synthesize" }), timing);
    await drive(port, state, timing);
    assert.match(notes[0].text, /Do the synthesis yourself:/);
    assert.match(notes[0].text, /- Opus: /);
    assert.match(notes[0].text, /"Sources"/);
  });

  it("goes on without a failed member, and stops when none could start", async () => {
    const failing = fakePort({ "design: GPT": { status: "error", error: "quota" } });
    const state = await startRun(failing.port, input({ mode: "harvest" }), timing);
    await drive(failing.port, state, timing);
    const done = await readRun(state.dir);
    assert.equal(done.phase, "done");
    assert.deepEqual(done.members.map((m) => m.status), ["done", "failed"]);
    assert.match(failing.notes[0].text, /GPT \(codex\/gpt-6\): failed: quota/);

    const none = fakePort({ "design: Opus": "throw", "design: GPT": "throw" });
    const dead = await startRun(none.port, input({}), timing);
    assert.equal(dead.phase, "failed");
    assert.equal(dead.notified, true);
    assert.equal(none.notes.length, 0);
  });

  it("a member that never answers fails instead of hanging; permission prompts are waited out", async () => {
    let asked = 0;
    const { port } = fakePort();
    const slow: AgentPort = {
      ...port,
      async wait(id, ms) {
        asked++;
        if (id === "agent-1") return { status: asked < 4 ? "permission" : "idle", error: null, lastMessage: "late draft" };
        return { status: "timeout", error: null, lastMessage: null };
      },
    };
    const state = await startRun(slow, input({}), { chunkMs: 1, permissionPauseMs: 1, maxMs: 30 });
    await drive(slow, state, { chunkMs: 1, permissionPauseMs: 1, maxMs: 30 });
    const done = await readRun(state.dir);
    assert.equal(done.members[0].status, "done");
    assert.equal(done.members[1].status, "failed");
    assert.match(done.members[1].error!, /no result after/);
  });

  it("picks a run back up after a restart without starting its members again", async () => {
    const { port, created, notes } = fakePort();
    const state = await startRun(port, input({}), timing);
    await drive(port, state, timing);
    // As if the plugin restarted after the members finished but before it told the lead.
    const saved: RunState = { ...(await readRun(state.dir)), phase: "drafting", notified: false };
    saved.members = saved.members.map((m, i) => (i === 1 ? { ...m, status: "running" } : m));
    assert.equal(resume(port, saved, timing), true);
    await drive(port, saved, timing);
    assert.equal(created.length, 2, "no member is started twice");
    assert.equal(notes.length, 2);
    assert.equal(resume(port, await readRun(state.dir), timing), false);
  });

  it("a starting run is not picked up by the open hook its own members fire", async () => {
    const { port, created } = fakePort();
    const run = input({});
    const picked: string[][] = [];
    // Paseo runs agent.open.before, and with it resumeStoppedRuns, while each member is being created.
    const hooked: AgentPort = {
      ...port,
      async create(options) {
        picked.push(await resumeStoppedRuns(undefined as never, run.root, undefined, port));
        return port.create(options);
      },
    };
    const state = await startRun(hooked, run, timing);
    await drive(port, state, timing);
    assert.deepEqual(picked, [[], []], "the open hook leaves a starting run alone");
    assert.equal(created.length, 2, "no member is started twice");
    const done = await readRun(state.dir);
    // Members start in parallel, so the ids may come in either order.
    assert.deepEqual(done.members.map((m) => m.agentId).sort(), created.map((c) => c.id).sort());
  });

  it("takes over a member's agent that was made but never saved, instead of starting another", async () => {
    const { port, created, notes } = fakePort();
    const state = await startRun(port, input({}), timing);
    await drive(port, state, timing);
    // As if the plugin stopped after creating GPT's agent but before run.json held its id.
    const saved: RunState = { ...(await readRun(state.dir)), phase: "drafting", notified: false };
    saved.members = saved.members.map((m, i) => (i === 1 ? { ...m, agentId: undefined, status: "pending" } : m));
    assert.equal(resume(port, saved, timing), true);
    await drive(port, saved, timing);
    assert.equal(created.length, 2, "no member is started twice");
    assert.equal((await readRun(state.dir)).members[1].agentId, created[1].id);
    assert.equal(notes.length, 2);
  });

  it("a lost daemon connection leaves the run as it was, and a member's next turn picks it up", async () => {
    const { port, created, notes } = fakePort();
    const lost = Object.assign(new Error("Daemon client closed"), { code: "DAEMON_CONNECTION_LOST" });
    const cut: AgentPort = {
      ...port,
      async wait() {
        throw lost;
      },
    };
    const run = input({});
    const state = await startRun(cut, run, timing);
    await drive(cut, state, timing);
    const saved = await readRun(state.dir);
    assert.equal(saved.phase, "drafting");
    assert.deepEqual(saved.members.map((m) => m.status), ["running", "running"]);
    assert.equal(saved.error, undefined);
    assert.equal(notes.length, 0);

    // Only the runs the finishing agent belongs to.
    assert.deepEqual(await resumeStoppedRuns(undefined as never, run.root, "someone-else", port), []);
    assert.deepEqual(await resumeStoppedRuns(undefined as never, run.root, saved.members[1].agentId, port), [saved.id]);
    await drive(port, await readRun(state.dir), timing);
    const done = await readRun(state.dir);
    assert.equal(done.phase, "done");
    assert.equal(created.length, 2, "no member is started twice");
    assert.equal(notes.length, 1);
  });

  it("tells a lost connection from an agent's own error", () => {
    assert.equal(isInterruption(Object.assign(new Error("x"), { name: "DaemonConnectionError" })), true);
    assert.equal(isInterruption(new Error("Transport not connected")), true);
    assert.equal(isInterruption(new Error("quota exceeded")), false);
  });
});

describe("synthesis brief", () => {
  it("asks harvest for a table and no merge", () => {
    const text = synthesisBrief({ mode: "harvest", prompt: "p", runDir: "/r", drafts: [{ name: "Opus", dir: "/r/Opus" }] });
    assert.match(text, /Do not merge the drafts/);
    assert.match(text, /\/r\/synthesis\.md with a table/);
  });
});

describe("ensemble catalog check", async () => {
  const { setEnsemble } = await import("../server/ensemble-service.ts");
  const base = await mkdtemp(path.join(tmpdir(), "paseo-roster-cat-"));
  after(() => rm(base, { recursive: true, force: true }));
  const catalog: Record<string, { models: { id: string; thinkingOptions?: { id: string }[] }[]; modes: { id: string }[] }> = {
    claude: { models: [{ id: "claude-opus-5-5", thinkingOptions: [{ id: "high" }] }], modes: [{ id: "auto" }] },
    codex: { models: [{ id: "gpt-6.2-sol", thinkingOptions: [{ id: "high" }] }], modes: [{ id: "auto-review" }] },
  };
  const paseo = {
    providers: {
      listAvailable: async () => ({ providers: Object.keys(catalog).map((provider) => ({ provider, available: true })) }),
      listModels: async (p: string) => ({ models: catalog[p]?.models ?? [] }),
      listModes: async (p: string) => ({ modes: catalog[p]?.modes ?? [] }),
    },
  } as never;

  it("saves setups the catalog offers and refuses the rest, unless forced", async () => {
    const cwd = path.join(base, "p");
    const ok = await setEnsemble(paseo, cwd, "design", { members: [opus, sol] }, []);
    assert.equal(ok.ok, true);
    const bad = await setEnsemble(paseo, cwd, "design", { members: [opus, { provider: "codex", model: "gpt-9" }], synthesizer: { provider: "nope" } }, []);
    assert.equal(bad.ok, false);
    assert.deepEqual(
      bad.setupProblems.map((p) => [p.member, p.problem.code]),
      [
        [1, "unknown-model"],
        [undefined, "unknown-provider"],
      ],
    );
    assert.deepEqual(JSON.parse(JSON.stringify((await readEnsembleEntries(cwd))[0].members)), [opus, sol], "a refused change is not saved");
    const forced = await setEnsemble(paseo, cwd, "design", { members: [opus, { provider: "codex", model: "gpt-9" }] }, [], true);
    assert.equal(forced.ok, true);
  });
});

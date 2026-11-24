import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  appendWorkflowRule,
  findProjectRoot,
  profilesPath,
  readProjectEntries,
  readWorkflow,
  workflowRules,
  writeProjectEntries,
} from "../server/files.ts";
import {
  formatProfileLine,
  formatWarning,
  launchArgs,
  planMoveToHost,
  planMoveToProject,
  removeProjectProfile,
  resolveProfiles,
  setProjectProfile,
  type HostProfile,
} from "../server/roster.ts";

const scout: HostProfile = {
  id: "agent_profile_1",
  name: "Scout",
  icon: "search",
  provider: "codex",
  model: "gpt-6.2-sol",
  modeId: "auto-review",
  thinkingOptionId: "medium",
  notes: "research",
};
const builder: HostProfile = { id: "agent_profile_2", name: "Builder", provider: "claude", model: "opus", modeId: "default" };
const host = [scout, builder];

describe("resolveProfiles", () => {
  it("returns host profiles unchanged without a project file", () => {
    const { profiles, warnings } = resolveProfiles(host, []);
    assert.deepEqual(warnings, []);
    assert.equal(profiles.length, 2);
    assert.equal(profiles[0].scope, "host");
    assert.equal(profiles[0].hostId, "agent_profile_1");
  });

  it("applies an override by name, case-insensitively, and records what differs", () => {
    const { profiles } = resolveProfiles(host, [{ name: " scout ", thinkingOptionId: "high" }]);
    const p = profiles[0];
    assert.equal(p.scope, "override");
    assert.equal(p.name, "Scout");
    assert.equal(p.thinkingOptionId, "high");
    assert.equal(p.model, "gpt-6.2-sol");
    assert.deepEqual(p.differs, [{ field: "thinkingOptionId", host: "medium" }]);
  });

  it("treats an override equal to the host as no override", () => {
    const { profiles } = resolveProfiles(host, [{ name: "Scout", model: "gpt-6.2-sol" }]);
    assert.equal(profiles[0].scope, "host");
  });

  it("adds project-only profiles that carry a provider", () => {
    const { profiles } = resolveProfiles(host, [{ name: "Unity", provider: "claude", model: "sonnet" }]);
    assert.equal(profiles[2].scope, "project");
    assert.equal(profiles[2].hostId, undefined);
  });

  it("warns about an entry that matches no host profile and has no provider", () => {
    const { profiles, warnings } = resolveProfiles(host, [{ name: "Renamed", model: "x" }]);
    assert.equal(profiles.length, 2);
    assert.deepEqual(warnings[0], { code: "orphan-entry", name: "Renamed" });
    assert.match(formatWarning(warnings[0]), /renamed or deleted/);
  });

  it("warns when the provider changes but the model does not", () => {
    const { warnings } = resolveProfiles(host, [{ name: "Scout", provider: "claude" }]);
    assert.deepEqual(warnings[0], { code: "provider-without-model", name: "Scout", model: "gpt-6.2-sol" });
    assert.match(formatWarning(warnings[0]), /changes the provider/);
  });

  it("warns about duplicate names", () => {
    const { warnings } = resolveProfiles([scout, { ...scout, id: "x" }], [
      { name: "Scout", notes: "a" },
      { name: "scout", notes: "b" },
    ]);
    assert.equal(warnings.length, 2);
  });
});

describe("setProjectProfile", () => {
  it("stores only the fields that differ from the host", () => {
    const r = setProjectProfile(host, [], "scout", { model: "gpt-6.2-sol", thinkingOptionId: "high" });
    assert.equal(r.scope, "override");
    assert.deepEqual(r.entries, [{ name: "Scout", thinkingOptionId: "high" }]);
  });

  it("drops the entry once every field matches the host again", () => {
    const first = setProjectProfile(host, [], "Scout", { thinkingOptionId: "high" });
    const back = setProjectProfile(host, first.entries, "Scout", { thinkingOptionId: "medium" });
    assert.equal(back.scope, "host");
    assert.deepEqual(back.entries, []);
  });

  it("unsets fields so they follow the host", () => {
    const first = setProjectProfile(host, [], "Scout", { thinkingOptionId: "high", notes: "web" });
    const r = setProjectProfile(host, first.entries, "Scout", {}, ["notes"]);
    assert.deepEqual(r.entries, [{ name: "Scout", thinkingOptionId: "high" }]);
  });

  it("keeps unknown keys of an existing entry", () => {
    const r = setProjectProfile(host, [{ name: "Scout", custom: 1 }], "Scout", { modeId: "auto" });
    assert.deepEqual(r.entries, [{ name: "Scout", custom: 1, modeId: "auto" }]);
  });

  it("creates a project-only profile only with a provider", () => {
    assert.throws(() => setProjectProfile(host, [], "Unity", { model: "sonnet" }), /project-only/);
    const r = setProjectProfile(host, [], "Unity", { provider: "claude", model: "sonnet" });
    assert.equal(r.scope, "project");
    assert.deepEqual(r.entries, [{ name: "Unity", provider: "claude", model: "sonnet" }]);
  });

  it("compares option maps by value", () => {
    const withOptions = { ...scout, options: { fast_mode: true } };
    const r = setProjectProfile([withOptions], [], "Scout", { options: { fast_mode: true } });
    assert.deepEqual(r.entries, []);
  });
});

describe("removeProjectProfile", () => {
  it("removes an override and a project-only profile, and reports a missing one", () => {
    const entries = [{ name: "Scout", modeId: "auto" }, { name: "Unity", provider: "claude" }];
    const a = removeProjectProfile(host, entries, "scout");
    assert.equal(a.removed, true);
    assert.match(a.message, /follows the host/);
    const b = removeProjectProfile(host, a.entries, "Unity");
    assert.deepEqual(b.entries, []);
    const c = removeProjectProfile(host, [], "Builder");
    assert.equal(c.removed, false);
  });
});

describe("launchArgs and formatting", () => {
  it("builds create_agent arguments", () => {
    const [p] = resolveProfiles([{ ...scout, options: { a: 1 }, featureValues: { b: 2 } }], []).profiles;
    assert.deepEqual(launchArgs(p), {
      provider: "codex/gpt-6.2-sol",
      settings: { modeId: "auto-review", thinkingOptionId: "medium", features: { a: 1, b: 2 } },
    });
  });

  it("omits empty settings and a missing model", () => {
    const [p] = resolveProfiles([{ id: "x", name: "Bare", provider: "claude" }], []).profiles;
    assert.deepEqual(launchArgs(p), { provider: "claude", settings: {} });
  });

  it("marks overrides and project-only profiles", () => {
    const { profiles } = resolveProfiles(host, [
      { name: "Scout", thinkingOptionId: "high" },
      { name: "Unity", provider: "claude", model: "sonnet" },
    ]);
    assert.equal(
      formatProfileLine(profiles[0]),
      "Scout | codex/gpt-6.2-sol | mode auto-review | thinking high | research [project override: thinkingOptionId (host: medium)]",
    );
    assert.match(formatProfileLine(profiles[2]), /\[project only\]$/);
  });
});

describe("project files", async () => {
  const base = await mkdtemp(path.join(tmpdir(), "paseo-roster-"));
  after(() => rm(base, { recursive: true, force: true }));

  it("finds the root by .paseo/roster, then .git, then the cwd", async () => {
    const repo = path.join(base, "repo");
    const deep = path.join(repo, "a", "b");
    await mkdir(deep, { recursive: true });
    assert.equal(findProjectRoot(deep), deep);
    await mkdir(path.join(repo, ".git"));
    assert.equal(findProjectRoot(deep), repo);
    await mkdir(path.join(repo, "a", ".paseo", "roster"), { recursive: true });
    assert.equal(findProjectRoot(deep), path.join(repo, "a"));
  });

  it("round-trips entries through TOML", async () => {
    const root = path.join(base, "toml");
    assert.deepEqual(await readProjectEntries(root), []);
    const entries = [
      { name: "Scout", thinkingOptionId: "high", options: { fast_mode: true } },
      { name: "Unity", provider: "claude", model: "sonnet", notes: "유니티 작업" },
    ];
    await writeProjectEntries(root, entries);
    assert.deepEqual(JSON.parse(JSON.stringify(await readProjectEntries(root))), entries);
    const text = await readFile(profilesPath(root), "utf8");
    assert.match(text, /^# paseo-roster/);
    assert.match(text, /\[\[profiles\]\]/);
    await writeProjectEntries(root, []);
    assert.deepEqual(await readProjectEntries(root), []);
  });

  it("rejects a malformed project file", async () => {
    const root = path.join(base, "bad");
    await mkdir(path.join(root, ".paseo", "roster"), { recursive: true });
    await writeFile(profilesPath(root), "profiles = 3\n");
    await assert.rejects(readProjectEntries(root), /array of tables/);
    await writeFile(profilesPath(root), "[[profiles]\n");
    await assert.rejects(readProjectEntries(root), /not valid TOML/);
  });

  it("starts the workflow blank and appends rules", async () => {
    const root = path.join(base, "wf");
    assert.equal(workflowRules(await readWorkflow(root)), "");
    await appendWorkflowRule(root, "조사는 Scout가 한다.");
    const { added } = await appendWorkflowRule(root, "리뷰는 Builder와 다른 모델로.\n보안 변경에만.");
    assert.equal(added, "- 리뷰는 Builder와 다른 모델로.\n  보안 변경에만.");
    assert.equal(
      workflowRules(await readWorkflow(root)),
      "- 조사는 Scout가 한다.\n- 리뷰는 Builder와 다른 모델로.\n  보안 변경에만.",
    );
    await assert.rejects(appendWorkflowRule(root, "   "), /must not be empty/);
    const crlf = (await readWorkflow(root))!.replace(/\n/g, "\r\n");
    assert.equal(workflowRules(crlf).startsWith("- 조사는"), true);
  });
});

describe("moving profiles between project and host", () => {
  const unity = { name: "Unity", provider: "claude", model: "sonnet", notes: "unity work", icon: "box" };

  it("moves a project profile to the host and out of the project file", () => {
    const plan = planMoveToHost(host, [{ name: "Scout", modeId: "auto" }, unity], "unity", () => "agent_profile_new");
    assert.deepEqual(plan.host.at(-1), {
      id: "agent_profile_new",
      name: "Unity",
      provider: "claude",
      model: "sonnet",
      notes: "unity work",
      icon: "box",
    });
    assert.equal(plan.host.length, 3);
    assert.deepEqual(plan.entries, [{ name: "Scout", modeId: "auto" }]);
  });

  it("refuses to move a host profile or a name the host already has", () => {
    assert.throws(() => planMoveToHost(host, [], "Scout"), (e: { code?: string }) => e.code === "name-taken");
    assert.throws(() => planMoveToHost(host, [{ name: "Orphan", model: "x" }], "Orphan"), (e: { code?: string }) => e.code === "not-project");
  });

  it("moves a host profile into the project with the values this project used", () => {
    const plan = planMoveToProject(host, [{ name: "scout", thinkingOptionId: "high", custom: 1 }], "Scout");
    assert.equal(plan.host.length, 1);
    assert.equal(plan.host[0].name, "Builder");
    assert.deepEqual(plan.entries, [
      {
        custom: 1,
        name: "Scout",
        provider: "codex",
        model: "gpt-6.2-sol",
        modeId: "auto-review",
        thinkingOptionId: "high",
        notes: "research",
        icon: "search",
      },
    ]);
    const { profiles } = resolveProfiles(plan.host, plan.entries);
    assert.equal(profiles.find((p) => p.name === "Scout")?.scope, "project");
  });

  it("round-trips a profile host -> project -> host", () => {
    const down = planMoveToProject(host, [], "Builder");
    const up = planMoveToHost(down.host, down.entries, "Builder", () => "agent_profile_2b");
    assert.deepEqual(up.entries, []);
    assert.deepEqual(up.host.at(-1), { ...builder, id: "agent_profile_2b" });
  });

  it("refuses to move a name the host does not have into the project", () => {
    assert.throws(() => planMoveToProject(host, [unity], "Unity"), (e: { code?: string }) => e.code === "not-host");
  });
});

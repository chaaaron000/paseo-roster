import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkProfile, formatProblem, type Catalog } from "../server/validate.ts";

const catalog: Catalog = {
  providers: ["codex", "claude"],
  models: [
    { id: "gpt-6.2-sol", thinkingOptions: [{ id: "low" }, { id: "medium" }, { id: "high" }] },
    { id: "gpt-mini", aliases: ["mini"] },
  ],
  modes: [{ id: "auto" }, { id: "auto-review" }],
};

describe("checkProfile", () => {
  it("accepts ids the catalog offers, including model aliases", () => {
    assert.deepEqual(checkProfile({ provider: "codex", model: "gpt-6.2-sol", modeId: "auto", thinkingOptionId: "high" }, catalog), []);
    assert.deepEqual(checkProfile({ provider: "codex", model: "mini" }, catalog), []);
  });

  it("rejects an unknown provider and stops there", () => {
    const problems = checkProfile({ provider: "codx", model: "nope" }, catalog);
    assert.deepEqual(problems, [{ code: "unknown-provider", value: "codx", options: ["codex", "claude"] }]);
    assert.equal(formatProblem(problems[0]), 'Provider "codx" is not on this host. Providers: codex, claude.');
  });

  it("rejects an unknown model, mode, and thinking option", () => {
    assert.deepEqual(checkProfile({ provider: "codex", model: "gpt-7" }, catalog)[0], {
      code: "unknown-model",
      value: "gpt-7",
      provider: "codex",
      options: ["gpt-6.2-sol", "gpt-mini"],
    });
    assert.match(formatProblem(checkProfile({ provider: "codex", modeId: "yolo" }, catalog)[0]), /Mode "yolo".*auto, auto-review/);
    assert.match(
      formatProblem(checkProfile({ provider: "codex", model: "gpt-6.2-sol", thinkingOptionId: "max" }, catalog)[0]),
      /Thinking option "max".*low, medium, high/,
    );
    assert.deepEqual(checkProfile({ provider: "codex", model: "mini", thinkingOptionId: "high" }, catalog)[0], {
      code: "no-thinking",
      value: "high",
      model: "gpt-mini",
    });
  });

  it("skips checks it has no catalog for", () => {
    const empty: Catalog = { providers: null, models: null, modes: null, error: "offline" };
    assert.deepEqual(checkProfile({ provider: "x", model: "y", modeId: "z", thinkingOptionId: "w" }, empty), []);
  });

  it("shortens long id lists in the agent wording", () => {
    const many: Catalog = { providers: ["p"], models: Array.from({ length: 30 }, (_, i) => ({ id: `m${i}` })), modes: null };
    assert.match(formatProblem(checkProfile({ provider: "p", model: "zz" }, many)[0]), /… \(30 total; use list_models\)/);
  });
});

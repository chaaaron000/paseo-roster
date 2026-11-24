import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parse } from "smol-toml";
import { formatValue, PROFILES_HEADER, rewriteProfiles, trailingComment } from "../server/toml-edit.ts";

const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const entriesOf = (text: string) => plain((parse(text) as { profiles?: unknown[] }).profiles ?? []);

const commented = `# my notes about this project
# keep these

# Research profile, tuned for this repo
[[profiles]]
name = "Scout"
thinkingOptionId = "high" # deep research here
notes = "web"

# Unity builder only exists here
[[profiles]]
name = "Unity"
provider = "claude"
model = "opus"
`;

describe("rewriteProfiles", () => {
  it("writes a new file with the header", () => {
    const { text, preserved } = rewriteProfiles(null, [{ name: "Scout", modeId: "auto" }]);
    assert.equal(preserved, true);
    assert.equal(text, `${PROFILES_HEADER}\n\n[[profiles]]\nname = "Scout"\nmodeId = "auto"\n`);
    assert.equal(rewriteProfiles(null, []).text, `${PROFILES_HEADER}\n`);
  });

  it("returns the text unchanged when nothing changed", () => {
    const entries = entriesOf(commented);
    assert.equal(rewriteProfiles(commented, entries).text, commented);
  });

  it("edits one field line and keeps every comment", () => {
    const entries = entriesOf(commented);
    entries[0].notes = "web, with sources";
    const { text, preserved } = rewriteProfiles(commented, entries);
    assert.equal(preserved, true);
    assert.equal(text, commented.replace('notes = "web"', 'notes = "web, with sources"'));
  });

  it("keeps the comment at the end of a changed line", () => {
    const entries = entriesOf(commented);
    entries[0].thinkingOptionId = "xhigh";
    const { text } = rewriteProfiles(commented, entries);
    assert.equal(text, commented.replace('thinkingOptionId = "high" #', 'thinkingOptionId = "xhigh" #'));
  });

  it("adds a field after the block's last key and removes another", () => {
    const entries = entriesOf(commented);
    delete entries[1].model;
    entries[1].modeId = "default";
    const { text } = rewriteProfiles(commented, entries);
    assert.equal(text, commented.replace('model = "opus"\n', 'modeId = "default"\n'));
  });

  it("removes a block with its leading comments and keeps the file preamble", () => {
    const entries = entriesOf(commented).slice(1);
    const { text, preserved } = rewriteProfiles(commented, entries);
    assert.equal(preserved, true);
    assert.equal(
      text,
      `# my notes about this project\n# keep these\n\n# Unity builder only exists here\n[[profiles]]\nname = "Unity"\nprovider = "claude"\nmodel = "opus"\n`,
    );
  });

  it("appends a new block after one blank line", () => {
    const entries = [...entriesOf(commented), { name: "QA", provider: "codex", options: { fast_mode: true } }];
    const { text } = rewriteProfiles(commented, entries);
    assert.equal(text, `${commented}\n[[profiles]]\nname = "QA"\nprovider = "codex"\noptions = { fast_mode = true }\n`);
    assert.deepEqual(entriesOf(text), entries);
  });

  it("keeps CRLF line endings", () => {
    const crlf = commented.replace(/\n/g, "\r\n");
    const entries = entriesOf(crlf);
    entries[0].thinkingOptionId = "medium";
    const { text } = rewriteProfiles(crlf, entries);
    assert.equal(text.includes("\n") && !/[^\r]\n/.test(text), true);
    assert.match(text, /thinkingOptionId = "medium" # deep research here\r\n/);
  });

  it("regenerates a block written with a sub-table, keeping its leading comment", () => {
    const withSub = `# scout\n[[profiles]]\nname = "Scout"\n\n[profiles.options]\nfast_mode = true\n`;
    const entries = [{ name: "Scout", options: { fast_mode: false } }];
    const { text, preserved } = rewriteProfiles(withSub, entries);
    assert.equal(preserved, true);
    assert.equal(text, `# scout\n[[profiles]]\nname = "Scout"\noptions = { fast_mode = false }\n`);
  });

  it("keeps other tables in place", () => {
    const mixed = `[meta]\nowner = "me"\n\n[[profiles]]\nname = "Scout"\nmodeId = "auto"\n`;
    const { text } = rewriteProfiles(mixed, [{ name: "Scout", modeId: "auto-review" }]);
    assert.equal(text, mixed.replace('"auto"', '"auto-review"'));
  });

  it("falls back to a full rewrite for a layout it cannot follow", () => {
    const inline = `profiles = [{ name = "Scout", modeId = "auto" }]\n`;
    const { text, preserved } = rewriteProfiles(inline, [{ name: "Scout", modeId: "auto-review" }]);
    assert.equal(preserved, false);
    assert.deepEqual(entriesOf(text), [{ name: "Scout", modeId: "auto-review" }]);
  });

  it("regenerates a block whose value spans lines", () => {
    const multi = `[[profiles]]\nname = "Scout"\nnotes = """\nline one\nline two"""\n`;
    const { text, preserved } = rewriteProfiles(multi, [{ name: "Scout", notes: "short" }]);
    assert.equal(preserved, true);
    assert.equal(text, `[[profiles]]\nname = "Scout"\nnotes = "short"\n`);
  });
});

describe("trailingComment", () => {
  it("finds a real comment and ignores # inside strings", () => {
    assert.equal(trailingComment('notes = "a # b"   # why'), "   # why");
    assert.equal(trailingComment('notes = "a # b"'), "");
    assert.equal(trailingComment("x = 1#tight"), "#tight");
    assert.equal(trailingComment("not toml"), "");
  });
});

describe("formatValue", () => {
  it("writes TOML literals", () => {
    assert.equal(formatValue("a\"b\\c\n유니티"), '"a\\"b\\\\c\\n유니티"');
    assert.equal(formatValue({ "a b": [1, 2.5], c: {} }), '{ "a b" = [1, 2.5], c = {} }');
    assert.equal(formatValue(Number.POSITIVE_INFINITY), "inf");
    assert.equal(formatValue("\u007f"), '"\\u007F"');
  });
});

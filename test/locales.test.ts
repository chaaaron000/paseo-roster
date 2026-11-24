import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

type Tree = { [key: string]: string | Tree };

function load(locale: string): Tree {
  return JSON.parse(readFileSync(new URL(`../client/locales/${locale}.json`, import.meta.url), "utf8"));
}

function flatten(tree: Tree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out.set(path, value);
    else for (const [k, v] of flatten(value, path)) out.set(k, v);
  }
  return out;
}

const placeholders = (text: string) => [...text.matchAll(/\{\{\s*(\w+)/g)].map((m) => m[1]).sort();

const en = flatten(load("en"));

describe("locales", () => {
  for (const locale of ["ko", "ja", "zh-CN"]) {
    it(`${locale} has every English key with the same placeholders`, () => {
      const other = flatten(load(locale));
      assert.deepEqual([...other.keys()].sort(), [...en.keys()].sort());
      for (const [key, text] of other) {
        assert.ok(text.trim() !== "", `${locale}:${key} is empty`);
        assert.deepEqual(placeholders(text), placeholders(en.get(key)!), `${locale}:${key}`);
      }
    });
  }

  it("covers every field the UI words", () => {
    for (const field of ["provider", "model", "modeId", "thinkingOptionId", "notes"]) assert.ok(en.has(`field.${field}`));
    for (const scope of ["host", "override", "project"]) assert.ok(en.has(`result.${scope}`));
  });
});

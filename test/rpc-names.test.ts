import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

// Paseo rejects the whole plugin at load when an RPC name breaks this rule.
const RPC_NAME = /^[a-z][a-z0-9._-]*$/;

it("every RPC name is one Paseo accepts", () => {
  const source = readFileSync(new URL("../shared/rpc.ts", import.meta.url), "utf8");
  const names = [...source.matchAll(/name: "([^"]+)"/g)].map((m) => m[1]);
  assert.ok(names.length >= 7);
  for (const name of names) assert.match(name, RPC_NAME, name);
  assert.equal(new Set(names).size, names.length, "duplicate RPC name");
});

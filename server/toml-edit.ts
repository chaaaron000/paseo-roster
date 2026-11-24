/**
 * Write `[[profiles]]` (or another array of tables, such as `[[ensembles]]`) entries into an existing TOML document while keeping
 * everything else as the user wrote it: comments, blank lines, other tables,
 * unchanged blocks, and line endings.
 *
 * Only blocks whose entry changed are touched. A block made of one-line
 * `key = value` pairs is edited line by line, so comments inside it stay; any
 * other block is regenerated (its leading comments stay). Every result is parsed
 * again and compared with what was asked for; if anything differs, or the
 * document is laid out in a way this editor does not follow, the file is
 * rewritten from scratch instead (`preserved: false`).
 */
import { parse, stringify } from "smol-toml";
import { nameKey, PROFILE_FIELDS, sameValue } from "./roster.ts";

/** One named table of an array of tables. Unknown keys are kept. */
export interface NamedEntry {
  name: string;
  [key: string]: unknown;
}

/** Which array of tables to edit, the order its keys are written in, and the header of a new file. */
export interface TableSpec {
  key: string;
  fields: readonly string[];
  header: string;
}

export const PROFILES_HEADER = [
  "# paseo-roster: this project's agent profiles.",
  "# An entry named like a host profile (Settings > Agents > Agent profiles) stores only the fields",
  "# that differ; any other name is a project-only profile. Fields: provider, model, modeId,",
  "# thinkingOptionId, featureValues, options, notes.",
].join("\n");

export const PROFILES_SPEC: TableSpec = { key: "profiles", fields: PROFILE_FIELDS, header: PROFILES_HEADER };

/** `key` is a bare TOML key: letters, digits, `_` and `-` only. */
function blockHeader(key: string): RegExp {
  return new RegExp(`^\\s*\\[\\[\\s*${key}\\s*\\]\\]\\s*(#.*)?$`);
}

function subHeader(key: string): RegExp {
  return new RegExp(`^\\s*\\[\\[?\\s*${key}\\s*\\.`);
}

const ANY_HEADER = /^\s*\[/;
const COMMENT = /^\s*#/;
const BLANK = /^\s*$/;
const KEY_LINE = /^(\s*)([A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*")\s*=/;

type Value = unknown;

function plain(value: Value): Value {
  return JSON.parse(JSON.stringify(value));
}

function formatKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

export function formatValue(value: Value): string {
  if (typeof value === "string") return JSON.stringify(value).replace(/\u007f/g, "\\u007F");
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "nan";
    if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return `[${value.map(formatValue).join(", ")}]`;
  if (typeof value === "object" && value !== null) {
    const pairs = Object.entries(value)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => `${formatKey(k)} = ${formatValue(v)}`);
    return pairs.length === 0 ? "{}" : `{ ${pairs.join(", ")} }`;
  }
  throw new Error(`cannot write ${String(value)} to TOML`);
}

function orderedKeys(entry: NamedEntry, spec: TableSpec): string[] {
  const fields: string[] = ["name", ...spec.fields];
  const rest = Object.keys(entry).filter((k) => !fields.includes(k));
  return [...fields, ...rest].filter((k) => entry[k] !== undefined && entry[k] !== null);
}

function isTable(value: Value): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

/**
 * `key = value`. An array holding several tables, such as an ensemble's members,
 * is written one item per line so the file stays readable; the result then
 * spans several lines, joined with "\n".
 */
function keyLine(indent: string, key: string, value: Value): string {
  if (Array.isArray(value) && value.length > 1 && value.some(isTable)) {
    return [`${indent}${formatKey(key)} = [`, ...value.map((v) => `${indent}  ${formatValue(v)},`), `${indent}]`].join("\n");
  }
  return `${indent}${formatKey(key)} = ${formatValue(value)}`;
}

export function formatBlock(entry: NamedEntry, spec: TableSpec = PROFILES_SPEC): string[] {
  return [`[[${spec.key}]]`, ...orderedKeys(entry, spec).flatMap((k) => keyLine("", k, entry[k]).split("\n"))];
}

interface Block {
  start: number; // first leading comment line, or the header
  header: number;
  end: number; // exclusive
}

function findBlocks(lines: string[], key: string): Block[] {
  const BLOCK_HEADER = blockHeader(key);
  const SUB_HEADER = subHeader(key);
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!BLOCK_HEADER.test(lines[i])) {
      i++;
      continue;
    }
    const header = i;
    let start = header;
    const floor = blocks.length > 0 ? blocks[blocks.length - 1].header + 1 : 0;
    while (start > floor && COMMENT.test(lines[start - 1])) start--;
    // Comments that open the file are the file's own preamble, not this block's.
    if (start === 0) start = header;
    let end = header + 1;
    while (end < lines.length && !(ANY_HEADER.test(lines[end]) && !SUB_HEADER.test(lines[end]))) end++;
    // Comments right above the next header belong to that header.
    let tail = end;
    if (end < lines.length) while (tail > header + 1 && COMMENT.test(lines[tail - 1])) tail--;
    blocks.push({ start, header, end: tail });
    i = end;
  }
  // A block's leading comments were counted inside the previous block's span; trim that span.
  for (let b = 1; b < blocks.length; b++) blocks[b - 1].end = Math.min(blocks[b - 1].end, blocks[b].start);
  return blocks;
}

function parseLine(line: string): Record<string, Value> | null {
  try {
    return parse(line) as Record<string, Value>;
  } catch {
    return null;
  }
}

/**
 * The comment at the end of a one-line `key = value`, with the spaces before it,
 * or "". A `#` counts only where the text before it parses to the same table,
 * so a `#` inside a string is not mistaken for a comment.
 */
export function trailingComment(line: string): string {
  const whole = parseLine(line);
  if (!whole) return "";
  for (let i = line.indexOf("#"); i >= 0; i = line.indexOf("#", i + 1)) {
    const before = line.slice(0, i);
    const parsed = parseLine(before);
    if (parsed && sameValue(plain(parsed), plain(whole))) return line.slice(before.trimEnd().length);
  }
  return "";
}

/** Edit one block's lines in place, or return null when it must be regenerated. */
function editLines(blockLines: string[], before: NamedEntry, after: NamedEntry): string[] | null {
  const keyAt = new Map<string, number>();
  let indent = "";
  for (let i = 1; i < blockLines.length; i++) {
    const line = blockLines[i];
    if (BLANK.test(line) || COMMENT.test(line)) continue;
    const match = KEY_LINE.exec(line);
    if (!match) return null; // sub-table, dotted key, or continuation line
    const parsed = parseLine(line);
    if (!parsed) return null; // value spans several lines
    const keys = Object.keys(parsed);
    if (keys.length !== 1) return null;
    keyAt.set(keys[0], i);
    indent = match[1];
  }

  const out: (string | null)[] = blockLines.slice();
  const lastKeyLine = () => Math.max(0, ...[...keyAt.values()].filter((i) => out[i] !== null));
  const inserts: string[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const had = before[key] !== undefined && before[key] !== null;
    const has = after[key] !== undefined && after[key] !== null;
    if (had && !keyAt.has(key)) return null;
    if (had && !has) out[keyAt.get(key)!] = null;
    else if (!had && has) inserts.push(keyLine(indent, key, after[key]));
    else if (had && has && !sameValue(plain(before[key]), plain(after[key]))) {
      const at = keyAt.get(key)!;
      out[at] = keyLine(indent, key, after[key]) + trailingComment(blockLines[at]);
    }
  }
  const at = lastKeyLine() + 1;
  out.splice(at, 0, ...inserts);
  return out.filter((l): l is string => l !== null);
}

function regenerate(blockLines: string[], headerOffset: number, entry: NamedEntry, spec: TableSpec): string[] {
  let lastContent = blockLines.length - 1;
  while (lastContent > headerOffset && BLANK.test(blockLines[lastContent])) lastContent--;
  return [...blockLines.slice(0, headerOffset), ...formatBlock(entry, spec), ...blockLines.slice(lastContent + 1)];
}

function freshText(doc: Record<string, Value>, entries: NamedEntry[], eol: string, spec: TableSpec): string {
  const { [spec.key]: _ignored, ...rest } = doc;
  const parts = [spec.header, ""];
  const other = Object.keys(rest).length > 0 ? stringify(rest).trimEnd() : "";
  if (other) parts.push(other, "");
  for (const entry of entries) parts.push(...formatBlock(entry, spec), "");
  return parts.join("\n").replace(/\n+$/, "\n").replace(/\n/g, eol);
}

function matches(text: string, doc: Record<string, Value>, entries: NamedEntry[], key: string): boolean {
  let next: Record<string, Value>;
  try {
    next = parse(text) as Record<string, Value>;
  } catch {
    return false;
  }
  const { [key]: wanted, ...rest } = { ...doc, [key]: entries };
  const { [key]: got = [], ...gotRest } = next;
  return sameValue(plain(got), plain(wanted)) && sameValue(plain(gotRest), plain(rest));
}

export function rewriteProfiles(text: string | null, entries: NamedEntry[]): { text: string; preserved: boolean } {
  return rewriteTables(text, entries, PROFILES_SPEC);
}

export function rewriteTables(text: string | null, entries: NamedEntry[], spec: TableSpec): { text: string; preserved: boolean } {
  const eol = text?.includes("\r\n") ? "\r\n" : "\n";
  if (text === null || text.trim() === "") return { text: freshText({}, entries, eol, spec), preserved: true };

  const doc = parse(text) as Record<string, Value>;
  const tables = doc[spec.key];
  const current = (Array.isArray(tables) ? tables : []) as NamedEntry[];
  const lines = text.split(/\r?\n/);
  const hadFinalEol = text.endsWith("\n");
  if (hadFinalEol) lines.pop();
  const blocks = findBlocks(lines, spec.key);

  const fallback = () => ({ text: freshText(doc, entries, eol, spec), preserved: false });
  if (blocks.length !== current.length) return fallback();
  for (let b = 0; b < blocks.length; b++) {
    const own = lines.slice(blocks[b].header, blocks[b].end).join("\n");
    const parsed = parseLine(own)?.[spec.key];
    if (!Array.isArray(parsed) || parsed.length !== 1 || !sameValue(plain(parsed[0]), plain(current[b]))) return fallback();
  }

  const targets = new Map<string, NamedEntry>();
  for (const entry of entries) targets.set(nameKey(String(entry.name)), entry);
  const used = new Set<string>();

  const out: string[] = [];
  let cursor = 0;
  for (let b = 0; b < blocks.length; b++) {
    const block = blocks[b];
    out.push(...lines.slice(cursor, block.start));
    cursor = block.end;
    const before = current[b];
    const key = nameKey(String(before.name));
    const after = used.has(key) ? undefined : targets.get(key);
    if (!after) continue; // removed
    used.add(key);
    const blockLines = lines.slice(block.start, block.end);
    if (sameValue(plain(before), plain(after))) {
      out.push(...blockLines);
      continue;
    }
    const headerOffset = block.header - block.start;
    const edited = editLines(blockLines.slice(headerOffset), before, after);
    out.push(...(edited ? [...blockLines.slice(0, headerOffset), ...edited] : regenerate(blockLines, headerOffset, after, spec)));
  }
  out.push(...lines.slice(cursor));

  for (const entry of entries) {
    const key = nameKey(String(entry.name));
    if (used.has(key)) continue;
    used.add(key);
    while (out.length > 0 && BLANK.test(out[out.length - 1])) out.pop();
    if (out.length > 0) out.push("");
    out.push(...formatBlock(entry, spec));
  }
  while (out.length > 0 && BLANK.test(out[out.length - 1])) out.pop();

  // An edited line may span several lines (see keyLine); give them the file's line ending.
  const result = out.join(eol).replace(/\r?\n/g, eol) + (out.length > 0 || hadFinalEol ? eol : "");
  return matches(result, doc, entries, spec.key) ? { text: result, preserved: true } : fallback();
}

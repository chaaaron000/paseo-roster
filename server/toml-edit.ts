/**
 * Write `[[profiles]]` entries into an existing TOML document while keeping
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
import { nameKey, PROFILE_FIELDS, sameValue, type ProjectEntry } from "./roster.ts";

export const PROFILES_HEADER = [
  "# paseo-roster: this project's agent profiles.",
  "# An entry named like a host profile (Settings > Agents > Agent profiles) stores only the fields",
  "# that differ; any other name is a project-only profile. Fields: provider, model, modeId,",
  "# thinkingOptionId, featureValues, options, notes.",
].join("\n");

const BLOCK_HEADER = /^\s*\[\[\s*profiles\s*\]\]\s*(#.*)?$/;
const SUB_HEADER = /^\s*\[\[?\s*profiles\s*\./;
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

function orderedKeys(entry: ProjectEntry): string[] {
  const fields: string[] = ["name", ...PROFILE_FIELDS];
  const rest = Object.keys(entry).filter((k) => !fields.includes(k));
  return [...fields, ...rest].filter((k) => entry[k] !== undefined && entry[k] !== null);
}

function keyLine(indent: string, key: string, value: Value): string {
  return `${indent}${formatKey(key)} = ${formatValue(value)}`;
}

export function formatBlock(entry: ProjectEntry): string[] {
  return ["[[profiles]]", ...orderedKeys(entry).map((k) => keyLine("", k, entry[k]))];
}

interface Block {
  start: number; // first leading comment line, or the header
  header: number;
  end: number; // exclusive
}

function findBlocks(lines: string[]): Block[] {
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
function editLines(blockLines: string[], before: ProjectEntry, after: ProjectEntry): string[] | null {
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

function regenerate(blockLines: string[], headerOffset: number, entry: ProjectEntry): string[] {
  let lastContent = blockLines.length - 1;
  while (lastContent > headerOffset && BLANK.test(blockLines[lastContent])) lastContent--;
  return [...blockLines.slice(0, headerOffset), ...formatBlock(entry), ...blockLines.slice(lastContent + 1)];
}

function freshText(doc: Record<string, Value>, entries: ProjectEntry[], eol: string): string {
  const { profiles: _ignored, ...rest } = doc;
  const parts = [PROFILES_HEADER, ""];
  const other = Object.keys(rest).length > 0 ? stringify(rest).trimEnd() : "";
  if (other) parts.push(other, "");
  for (const entry of entries) parts.push(...formatBlock(entry), "");
  return parts.join("\n").replace(/\n+$/, "\n").replace(/\n/g, eol);
}

function matches(text: string, doc: Record<string, Value>, entries: ProjectEntry[]): boolean {
  let next: Record<string, Value>;
  try {
    next = parse(text) as Record<string, Value>;
  } catch {
    return false;
  }
  const { profiles: wanted, ...rest } = { ...doc, profiles: entries };
  const { profiles: got = [], ...gotRest } = next;
  return sameValue(plain(got), plain(wanted)) && sameValue(plain(gotRest), plain(rest));
}

export function rewriteProfiles(text: string | null, entries: ProjectEntry[]): { text: string; preserved: boolean } {
  const eol = text?.includes("\r\n") ? "\r\n" : "\n";
  if (text === null || text.trim() === "") return { text: freshText({}, entries, eol), preserved: true };

  const doc = parse(text) as Record<string, Value>;
  const current = (Array.isArray(doc.profiles) ? doc.profiles : []) as ProjectEntry[];
  const lines = text.split(/\r?\n/);
  const hadFinalEol = text.endsWith("\n");
  if (hadFinalEol) lines.pop();
  const blocks = findBlocks(lines);

  const fallback = () => ({ text: freshText(doc, entries, eol), preserved: false });
  if (blocks.length !== current.length) return fallback();
  for (let b = 0; b < blocks.length; b++) {
    const own = lines.slice(blocks[b].header, blocks[b].end).join("\n");
    const parsed = parseLine(own) as { profiles?: unknown[] } | null;
    if (!parsed?.profiles || parsed.profiles.length !== 1 || !sameValue(plain(parsed.profiles[0]), plain(current[b]))) return fallback();
  }

  const targets = new Map<string, ProjectEntry>();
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
    out.push(...(edited ? [...blockLines.slice(0, headerOffset), ...edited] : regenerate(blockLines, headerOffset, after)));
  }
  out.push(...lines.slice(cursor));

  for (const entry of entries) {
    const key = nameKey(String(entry.name));
    if (used.has(key)) continue;
    used.add(key);
    while (out.length > 0 && BLANK.test(out[out.length - 1])) out.pop();
    if (out.length > 0) out.push("");
    out.push(...formatBlock(entry));
  }
  while (out.length > 0 && BLANK.test(out[out.length - 1])) out.pop();

  const result = out.join(eol) + (out.length > 0 || hadFinalEol ? eol : "");
  return matches(result, doc, entries) ? { text: result, preserved: true } : fallback();
}

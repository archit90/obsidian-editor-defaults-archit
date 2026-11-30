// The settings file (`vault-settings.yml` at the vault root) as text: its entries, and the edits the vault setup
// makes to it (one entry's value replaced, a new entry at the end of its section). Comments, blank lines and the
// order of keys are kept; only the values that changed are rewritten. Pure: the `yaml` package, no Obsidian.
import { Document, isMap, isScalar, isSeq, LineCounter, Node, parseDocument, Scalar, YAMLMap } from "yaml";
import { equal, isObject, Json, JsonObject, toJson } from "./json";

/** The file's two sections: `obsidian:` (Obsidian's own settings) and `plugins:` (community plugins, by id). */
export type Section = "obsidian" | "plugins";
export const SECTIONS: readonly Section[] = ["obsidian", "plugins"];

/** Where an entry is in the file, for messages. */
export interface EntryAt {
  /** 1-based line of the entry's key. */
  line: number;
  /** "obsidian.app", "plugins.dataview". */
  name: string;
}

/** One entry of a section, as plain values. */
export interface RawEntry {
  section: Section;
  key: string;
  value: Json;
  at: EntryAt;
}

export interface FileError {
  at: EntryAt;
  message: string;
}

const STRINGIFY = { lineWidth: 0, flowCollectionPadding: false } as const;

function lineOf(lc: LineCounter, node: { range?: [number, number, number] | null } | null | undefined): number {
  const offset = node?.range?.[0];
  return offset === undefined ? 1 : lc.linePos(offset).line;
}

/** The file's entries; a YAML error, or a top level that isn't the two sections, makes the whole file unusable. */
export function readEntries(text: string): { entries: RawEntry[]; errors: FileError[] } {
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc, uniqueKeys: true });
  const fatal = (line: number, message: string) => ({ entries: [], errors: [{ at: { line, name: "" }, message }] });
  const err = doc.errors[0];
  if (err) return fatal(err.linePos?.[0]?.line ?? 1, `YAML: ${err.message.split("\n")[0]}`);
  const top = doc.contents;
  if (top === null || (isScalar(top) && top.value === null)) return { entries: [], errors: [] };
  if (!isMap(top)) return fatal(1, "the file must be a mapping with obsidian: and plugins:");
  const entries: RawEntry[] = [];
  const errors: FileError[] = [];
  for (const pair of top.items) {
    const name = isScalar(pair.key) ? String(pair.key.value) : "";
    const line = lineOf(lc, isScalar(pair.key) ? pair.key : null);
    if (name !== "obsidian" && name !== "plugins") {
      errors.push({ at: { line, name }, message: `${name || "this key"}: the file has only obsidian: and plugins:` });
      continue;
    }
    const section: Section = name;
    if (pair.value === null || (isScalar(pair.value) && pair.value.value === null)) continue;
    if (!isMap(pair.value)) {
      errors.push({ at: { line, name }, message: `${name}: must be a mapping (key: value lines)` });
      continue;
    }
    for (const e of pair.value.items) {
      const key = isScalar(e.key) ? String(e.key.value) : "";
      const at = { line: lineOf(lc, isScalar(e.key) ? e.key : null), name: `${section}.${key}` };
      const raw: unknown = isScalar(e.value) && e.value.value === null ? {} : e.value?.toJSON();
      const value = toJson(raw ?? {});
      if (value === undefined) errors.push({ at, message: "isn't plain YAML values" });
      else entries.push({ section, key, value, at });
    }
  }
  return { entries, errors };
}

/** A new node for a value: lists of plain values in brackets (`[Alt+N]`), text with line breaks as a `|` block. */
function makeNode(doc: Document<Node, false>, value: Json): Node {
  const node: Node = doc.createNode(value);
  style(node);
  return node;
}

function style(node: unknown) {
  if (isSeq(node)) {
    if (node.items.every(i => isScalar(i))) node.flow = true;
    for (const i of node.items) style(i);
  } else if (isMap(node)) for (const p of node.items) style(p.value);
  else if (isScalar(node) && typeof node.value === "string" && node.value.includes("\n"))
    node.type = Scalar.BLOCK_LITERAL;
}

/** Makes `map` hold `value`, keeping the nodes (and their comments) of what didn't change. */
function update(doc: Document<Node, false>, map: YAMLMap, value: JsonObject) {
  for (const p of [...map.items]) {
    const k = isScalar(p.key) ? String(p.key.value) : null;
    if (k === null || !Object.hasOwn(value, k)) map.items.splice(map.items.indexOf(p), 1);
  }
  const order = Object.keys(value);
  const indexOf = (k: string) => map.items.findIndex(p => isScalar(p.key) && String(p.key.value) === k);
  for (const [i, [k, v]] of Object.entries(value).entries()) {
    const pair = map.items.find(p => isScalar(p.key) && String(p.key.value) === k);
    if (!pair) {
      // in the value's order: before the first key after it that the map has (`state:` before `settings:`)
      const next = order
        .slice(i + 1)
        .map(indexOf)
        .find(n => n >= 0);
      const fresh = doc.createPair(k, makeNode(doc, v));
      if (next === undefined) map.items.push(fresh);
      else map.items.splice(next, 0, fresh);
      continue;
    }
    const old = pair.value;
    if (isMap(old) && isObject(v)) {
      update(doc, old, v);
      continue;
    }
    const now: unknown = isScalar(old) || isMap(old) || isSeq(old) ? old.toJSON() : old;
    if (equal(toJson(now), v)) continue;
    if (isScalar(old) && (v === null || typeof v !== "object")) {
      old.value = v;
      if (typeof v === "string" && v.includes("\n")) old.type = Scalar.BLOCK_LITERAL;
      else if (old.type === Scalar.BLOCK_LITERAL || old.type === Scalar.BLOCK_FOLDED) old.type = Scalar.PLAIN;
      continue;
    }
    const node = makeNode(doc, v);
    if (isSeq(old) && isSeq(node)) node.flow = old.flow ?? false;
    if (isScalar(old) || isMap(old) || isSeq(old)) {
      node.comment = old.comment;
      node.commentBefore = old.commentBefore;
    }
    pair.value = node;
  }
}

/**
 * The file with one entry set to `value`: an entry that's there is updated in place (its comments kept), a new
 * one goes at the end of its section (a section that isn't there is added). Throws on a file with a YAML error:
 * nothing is written into a file that can't be read.
 */
export function setEntry(text: string, section: Section, key: string, value: Json): string {
  // a document whose contents can be any node, so a new top-level map can be put in
  const doc = parseDocument<Node, false>(text, { uniqueKeys: true });
  if (doc.errors.length) throw new Error(doc.errors[0]?.message.split("\n")[0] ?? "YAML error");
  const contents: unknown = doc.contents;
  let top: YAMLMap;
  if (isMap(contents)) top = contents;
  else {
    top = new YAMLMap();
    doc.contents = top;
  }
  const sec: unknown = top.get(section, true);
  let map: YAMLMap;
  if (isMap(sec)) map = sec;
  else {
    map = new YAMLMap();
    if (section === "obsidian" && !top.has("obsidian")) top.items.unshift(doc.createPair("obsidian", map));
    else top.set(section, map);
  }
  const old: unknown = map.get(key, true);
  if (isMap(old) && isObject(value)) update(doc, old, value);
  else {
    const pair = map.items.find(p => isScalar(p.key) && String(p.key.value) === key);
    if (pair) pair.value = makeNode(doc, value);
    else map.add(doc.createPair(key, makeNode(doc, value)));
  }
  return doc.toString(STRINGIFY);
}

/** A short fingerprint of the file's text (FNV-1a): whether it changed since this device last read or wrote it. */
export function fingerprint(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(16)}:${text.length}`;
}

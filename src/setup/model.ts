// The settings file's entries, checked and typed: what the vault setup applies. Pure.
import { normalHotkeys } from "./hotkeys";
import { EntryAt, readEntries, Section } from "./file";
import { isObject, Json, JsonObject, toJson } from "./json";

export type Only = "desktop" | "mobile";
export type PluginState = "enabled" | "disabled" | "uninstalled";
export type Source = { type: "community" } | { type: "github"; repo: string };

interface Base {
  /** Where the entry is in the file. */
  at: EntryAt;
  settings: JsonObject;
}

/** `plugins: <id>:`: a community plugin, where it comes from, whether it's on, and its settings. */
export interface PluginBlock extends Base {
  kind: "plugin";
  /** Only on desktop or only on mobile (a plugin that runs on one of them). */
  only?: Only;
  id: string;
  source: Source;
  state: PluginState;
  /** A pinned release; otherwise the latest. */
  version?: string;
  /** Top-level settings keys never taken from the plugin into the settings file. */
  ignore: string[];
}

/**
 * The Obsidian settings an entry can hold: app.json and appearance.json, core plugins, hotkeys, property types, and
 * the CSS snippets (their files and whether each is on).
 */
export const OBSIDIAN_TARGETS = ["app", "core-plugins", "hotkeys", "property-types", "snippets"] as const;
export type ObsidianTarget = (typeof OBSIDIAN_TARGETS)[number];

/** `obsidian: app | core-plugins | hotkeys | property-types | snippets:`, or `<name>:` for `.obsidian/<name>.json`. */
export interface ObsidianBlock extends Base {
  kind: "obsidian";
  target: ObsidianTarget | `config:${string}`;
}

export type Block = PluginBlock | ObsidianBlock;

export interface BlockError {
  at: EntryAt;
  message: string;
}

export interface Note {
  blocks: Block[];
  errors: BlockError[];
}

/** Config files a block can't name: Obsidian's own, held by the blocks above, or the workspace (per device). */
const RESERVED = new Set([
  "app",
  "appearance",
  "community-plugins",
  "core-plugins",
  "core-plugins-migration",
  "hotkeys",
  "types",
  "workspace",
  "workspace-mobile",
  "workspaces",
  "graph",
]);

/** Whether `.obsidian/<name>.json` is one no `obsidian: <name>` block can hold. */
export function isReservedConfig(name: string): boolean {
  return RESERVED.has(name) || name.startsWith("workspace");
}

const ID = /^[a-z0-9][a-z0-9._-]*$/i;
const REPO = /^[\w.-]+\/[\w.-]+$/;
/** What a plugin's entry can say ("plugin" is its key in the file). */
const PLUGIN_KEYS = ["plugin", "source", "state", "version", "ignore", "only", "settings"];
/** A snippet's file name without .css: no folder, not hidden. */
const SNIPPET = /^[^/\\.][^/\\]*$/;

/** The key of the thing an entry sets ("plugin:dataview", "app", "config:canvas"). */
export function blockKey(b: Block): string {
  return b.kind === "plugin" ? `plugin:${b.id}` : b.target;
}

/** Checks a core-plugins block's values: on/off, or { enabled, onlyWith: <community plugin id> }. */
function checkCorePlugins(settings: JsonObject): string | null {
  for (const [id, v] of Object.entries(settings)) {
    if (typeof v === "boolean") continue;
    if (isObject(v) && typeof v.enabled === "boolean" && (v.onlyWith === undefined || typeof v.onlyWith === "string"))
      continue;
    return `core plugin "${id}": true, false, or { enabled: true/false, onlyWith: <plugin id> }`;
  }
  return null;
}

function checkHotkeys(settings: JsonObject): string | null {
  for (const [id, v] of Object.entries(settings)) {
    if (!Array.isArray(v) || !v.every((k): k is string => typeof k === "string") || !normalHotkeys(v))
      return `hotkeys of "${id}": a list like [Mod+Alt+ArrowLeft, "Mod+["] ([] for none)`;
  }
  return null;
}

function checkSnippets(settings: JsonObject): string | null {
  for (const [name, v] of Object.entries(settings))
    if (
      !SNIPPET.test(name) ||
      !isObject(v) ||
      typeof v.css !== "string" ||
      (v.enabled !== undefined && typeof v.enabled !== "boolean")
    )
      return `snippet "${name}": { enabled: true/false, css: | <its CSS> } (the name of a .css file in snippets/)`;
  return null;
}

function checkTypes(settings: JsonObject): string | null {
  for (const [name, v] of Object.entries(settings))
    if (typeof v !== "string" || !v) return `property "${name}": a type such as text, date, datetime, multitext`;
  return null;
}

/** One entry of the file as a Block, or the reason it isn't one. */
export function parseEntry(section: Section, key: string, value: Json, at: EntryAt): Block | BlockError {
  const fail = (message: string): BlockError => ({ at, message });
  if (section === "obsidian") {
    if (!isObject(value)) return fail(`${key}: must be a mapping (key: value lines)`);
    return parseBlock({ obsidian: key, settings: value }, at);
  }
  if (!isObject(value)) return fail(`${key}: must be a mapping (source:, settings: …)`);
  return parseBlock({ ...value, plugin: key }, at);
}

/** One entry, in the form `{ plugin: <id>, … }` or `{ obsidian: <what>, settings }`, as a Block. */
function parseBlock(value: unknown, at: EntryAt): Block | BlockError {
  const fail = (message: string): BlockError => ({ at, message });
  const v = toJson(value);
  if (!isObject(v)) return fail("must be a YAML mapping (key: value lines)");
  const settings = v.settings ?? {};
  if (!isObject(settings)) return fail("settings: must be a mapping (key: value lines)");
  if (typeof v.plugin === "string") {
    if (!ID.test(v.plugin)) return fail(`"${v.plugin}" isn't a plugin id`);
    const unknown = Object.keys(v).find(k => !PLUGIN_KEYS.includes(k));
    if (unknown) return fail(`${unknown}: a plugin has ${PLUGIN_KEYS.slice(1).join(", ")}`);
    let only: Only | undefined;
    if (v.only !== undefined) {
      if (v.only !== "desktop" && v.only !== "mobile") return fail("only: desktop or mobile");
      only = v.only;
    }
    let source: Source = { type: "community" };
    if (v.source !== undefined && v.source !== "community") {
      const m = typeof v.source === "string" ? /^github:(.+)$/.exec(v.source) : null;
      if (!m || !REPO.test(m[1])) return fail("source: community, or github:<owner>/<repo>");
      source = { type: "github", repo: m[1] };
    }
    const state = v.state ?? "enabled";
    if (state !== "enabled" && state !== "disabled" && state !== "uninstalled")
      return fail("state: enabled, disabled or uninstalled");
    if (v.version !== undefined && typeof v.version !== "string")
      return fail('version: a release, in quotes ("1.2.3")');
    const ignore = v.ignore ?? [];
    if (!Array.isArray(ignore) || !ignore.every((k): k is string => typeof k === "string"))
      return fail("ignore: a list of settings keys");
    return {
      kind: "plugin",
      id: v.plugin,
      source,
      state,
      ...(typeof v.version === "string" ? { version: v.version } : {}),
      ignore,
      at,
      ...(only ? { only } : {}),
      settings,
    };
  }
  if (typeof v.obsidian === "string") {
    const name = v.obsidian;
    let target: ObsidianBlock["target"];
    if ((OBSIDIAN_TARGETS as readonly string[]).includes(name)) {
      target = name as ObsidianTarget; // checked against OBSIDIAN_TARGETS on the line above
      const err =
        target === "core-plugins"
          ? checkCorePlugins(settings)
          : target === "hotkeys"
            ? checkHotkeys(settings)
            : target === "property-types"
              ? checkTypes(settings)
              : target === "snippets"
                ? checkSnippets(settings)
                : null;
      if (err) return fail(err);
    } else if (ID.test(name) && !isReservedConfig(name)) target = `config:${name}`;
    else return fail(`${OBSIDIAN_TARGETS.join(", ")}, or the name of a config file (canvas…)`);
    return { kind: "obsidian", target, at, settings };
  }
  return fail("not an entry");
}

/** Every entry of the file, checked. An entry that isn't right is an error; the others are used. */
export function readFile(text: string): Note {
  const blocks: Block[] = [];
  const { entries, errors } = readEntries(text);
  for (const e of entries) {
    const b = parseEntry(e.section, e.key, e.value, e.at);
    if ("kind" in b) blocks.push(b);
    else errors.push(b);
  }
  return { blocks, errors };
}

/** Whether an entry applies on this device. */
export function appliesHere(b: Block, isMobile: boolean): boolean {
  return b.kind !== "plugin" || !b.only || (b.only === "mobile") === isMobile;
}

/** The core plugins to keep on or off now: a rule with onlyWith counts only while that plugin is loaded. */
export function wantedCorePlugins(settings: JsonObject, isLoaded: (id: string) => boolean): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [id, v] of Object.entries(settings)) {
    if (typeof v === "boolean") out[id] = v;
    else if (isObject(v) && typeof v.enabled === "boolean") {
      if (typeof v.onlyWith === "string" && !isLoaded(v.onlyWith)) continue;
      out[id] = v.enabled;
    }
  }
  return out;
}

/** Where an entry goes in the file: its section and key. */
export function entryPlace(key: string): { section: Section; name: string } {
  if (key.startsWith("plugin:")) return { section: "plugins", name: key.slice(7) };
  return { section: "obsidian", name: key.replace(/^config:/, "") };
}

/**
 * The value an entry is written as, with new settings: a plugin's where-from, state and settings (key order:
 * source, state, version, ignore, only, settings; `settings` left out when empty), Obsidian's the settings alone.
 */
export function entryValue(b: Block, settings: JsonObject): JsonObject {
  if (b.kind !== "plugin") return settings;
  const out: JsonObject = {};
  out.source = b.source.type === "github" ? `github:${b.source.repo}` : "community";
  if (b.state !== "enabled") out.state = b.state;
  if (b.version) out.version = b.version;
  if (b.ignore.length) out.ignore = b.ignore;
  if (b.only) out.only = b.only;
  if (Object.keys(settings).length) out.settings = settings;
  return out;
}

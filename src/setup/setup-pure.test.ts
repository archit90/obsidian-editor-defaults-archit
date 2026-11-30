import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import { capture, differences, equal, merged, toJson, withoutDefaults } from "./json";
import { formatHotkey, normalHotkeys, parseHotkey } from "./hotkeys";
import { fingerprint, readEntries, setEntry } from "./file";
import { appliesHere, entryPlace, entryValue, readFile, wantedCorePlugins } from "./model";
import BUNDLED from "../vault-settings.yml";

describe("json", () => {
  it("merges objects key by key; lists and values replace", () => {
    expect(merged({ a: 1, b: { c: 1, d: 2 }, l: [1, 2] }, { b: { c: 5 }, l: [3], n: "x" })).toEqual({
      a: 1,
      b: { c: 5, d: 2 },
      l: [3],
      n: "x",
    });
  });
  it("finds differing paths", () => {
    expect(differences({ a: 1, b: { c: 1 }, l: [1] }, { a: 1, b: { c: 2, x: 1 }, l: [1, 2] })).toEqual(["b.c", "l"]);
    expect(differences({ a: 1 }, undefined)).toEqual(["a"]);
    expect(equal({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
  });
  it("captures changed keys, keeps managed sub-objects narrow, drops what is back to default", () => {
    const r = capture(
      { a: 1, nested: { x: 1 }, gone: 5 },
      { a: 1, nested: { x: 1, y: 1 }, b: 0, gone: 5, noise: 1 },
      { a: 2, nested: { x: 3, y: 9 }, b: 7, gone: 0, noise: 2 },
      { ignore: ["noise"], defaults: { gone: 0, b: 0 } },
    );
    expect(r.values).toEqual({ a: 2, nested: { x: 3, y: 9 }, b: 7 });
    expect(r.changed).toEqual(["a", "nested.x"]);
    expect(r.added).toEqual(["nested.y", "b"]);
    expect(r.removed).toEqual(["gone"]);
  });
  it("a key removed from the file leaves the note", () => {
    const r = capture({ a: 1, b: 2 }, { a: 1, b: 2 }, { b: 2 });
    expect(r.values).toEqual({ b: 2 });
    expect(r.removed).toEqual(["a"]);
  });
  it("a new key equal to its default isn't added", () => {
    expect(capture({}, {}, { a: 0 }, { defaults: { a: 0 } }).values).toEqual({});
  });
  it("withoutDefaults keeps only what differs", () => {
    expect(withoutDefaults({ a: 1, b: 2, o: { x: 1, y: 2 } }, { a: 1, o: { x: 1 } })).toEqual({ b: 2, o: { y: 2 } });
    expect(withoutDefaults({ a: 1, b: 2 }, p => (p === "b" ? 2 : undefined))).toEqual({ a: 1 });
  });
});

describe("hotkeys", () => {
  it("parses and formats", () => {
    expect(parseHotkey("Alt+Mod+ArrowLeft")).toEqual({ modifiers: ["Mod", "Alt"], key: "ArrowLeft" });
    expect(parseHotkey("Mod+[")).toEqual({ modifiers: ["Mod"], key: "[" });
    expect(parseHotkey("Mod++")).toEqual({ modifiers: ["Mod"], key: "+" });
    expect(parseHotkey("Hyper+N")).toBeNull();
    expect(parseHotkey("Mod+")).toBeNull();
    expect(formatHotkey({ modifiers: ["Alt"], key: "n" })).toBe("Alt+N");
    expect(normalHotkeys(["alt+n"])).toBeNull();
    expect(normalHotkeys(["Alt+n", "Shift+Mod+K"])).toEqual(["Alt+N", "Mod+Shift+K"]);
  });
});

const FILE = `# head comment

obsidian:
  # why the links
  app:
    newLinkFormat: absolute # inline
    attachmentFolderPath: u

  hotkeys:
    app:go-back: [Mod+Alt+ArrowLeft, "Mod+["]

plugins:
  # Templater: templates in _t/
  templater-obsidian:
    source: community
    settings:
      templates_folder: _t
  dataview:
`;

describe("file", () => {
  it("reads the entries of both sections, with their lines", () => {
    const { entries, errors } = readEntries(FILE);
    expect(errors).toEqual([]);
    expect(entries.map(e => [e.at.name, e.at.line])).toEqual([
      ["obsidian.app", 5],
      ["obsidian.hotkeys", 9],
      ["plugins.templater-obsidian", 14],
      ["plugins.dataview", 18],
    ]);
    expect(entries[3].value).toEqual({});
  });
  it("a YAML error, a duplicate key or another top-level key: the file can't be used", () => {
    expect(readEntries("obsidian:\n  app: [\n").errors[0].message).toMatch(/^YAML: /);
    expect(readEntries("plugins:\n  a: {}\n  a: {}\n").errors[0].message).toMatch(/^YAML: /);
    expect(readEntries("other: 1\n").errors[0]).toEqual({
      at: { line: 1, name: "other" },
      message: "other: the file has only obsidian: and plugins:",
    });
    expect(readEntries("").entries).toEqual([]);
  });
  it("updates an entry in place: comments, blank lines and unchanged keys stay", () => {
    const out = setEntry(FILE, "obsidian", "app", { newLinkFormat: "relative", trashOption: "local" });
    expect(out).toContain("# why the links\n  app:\n    newLinkFormat: relative # inline\n    trashOption: local\n\n");
    expect(out).not.toContain("attachmentFolderPath");
    expect(out.startsWith("# head comment\n\nobsidian:\n")).toBe(true);
    // nothing else moved
    const back = setEntry(out, "obsidian", "app", { newLinkFormat: "absolute", attachmentFolderPath: "u" });
    expect(back).toBe(FILE);
  });
  it("writes lists of plain values in brackets and CSS as a | block; a new entry goes at the end of its section", () => {
    const css = ".a {\n  color: red;\n}\n";
    let out = setEntry(FILE, "obsidian", "snippets", { wide: { enabled: true, css } });
    out = setEntry(out, "obsidian", "hotkeys", { "app:go-back": ["Mod+["], "x:y": ["Alt+N", "Mod+K"] });
    expect(out).toContain('    app:go-back: ["Mod+["]\n    x:y: [Alt+N, Mod+K]\n');
    expect(out).toContain(
      "  snippets:\n    wide:\n      enabled: true\n      css: |\n        .a {\n          color: red;\n        }\n",
    );
    expect(out.indexOf("snippets:")).toBeLessThan(out.indexOf("plugins:"));
    const e = readEntries(out).entries.find(x => x.key === "snippets");
    expect(e?.value).toEqual({ wide: { enabled: true, css } });
    const p = setEntry(out, "plugins", "calendar", { source: "community" });
    expect(p.endsWith("  dataview:\n  calendar:\n    source: community\n")).toBe(true);
    // a plugin's comment stays when its settings change
    const t = setEntry(p, "plugins", "templater-obsidian", {
      source: "community",
      settings: { templates_folder: "t" },
    });
    expect(t).toContain(
      "  # Templater: templates in _t/\n  templater-obsidian:\n    source: community\n    settings:\n      templates_folder: t\n",
    );
  });
  it("a key new in an entry goes where the entry's order puts it", () => {
    const t = setEntry(FILE, "plugins", "templater-obsidian", {
      source: "community",
      state: "disabled",
      settings: { templates_folder: "_t" },
    });
    expect(t).toContain("  templater-obsidian:\n    source: community\n    state: disabled\n    settings:\n");
  });
  it("makes the sections of an empty file, obsidian: first", () => {
    let t = setEntry("# only a comment\n", "plugins", "dataview", { source: "community" });
    t = setEntry(t, "obsidian", "app", { trashOption: "local" });
    expect(t).toBe(
      "# only a comment\n\nobsidian:\n  app:\n    trashOption: local\nplugins:\n  dataview:\n    source: community\n",
    );
  });
  it("never writes into a file with a YAML error", () => {
    expect(() => setEntry("obsidian: [\n", "obsidian", "app", {})).toThrow();
  });
  it("fingerprints the text", () => {
    expect(fingerprint(FILE)).toBe(fingerprint(FILE));
    expect(fingerprint(FILE)).not.toBe(fingerprint(`${FILE} `));
  });
});

describe("model", () => {
  it("reads entries and reports the wrong ones without stopping", () => {
    const text = `obsidian:
  app: { newLinkFormat: absolute }
  hotkeys:
    app:go-back: [Hyper+X]
  canvas: { newFileFolderPath: c }
  workspace: { a: 1 }
  snippets:
    ok: { enabled: true, css: "a {}" }
plugins:
  x: { state: gone }
  typo: { setting: { a: 1 } }
  brat-x: { source: github:o/r, version: "1.0.1" }
  mobile-only: { only: mobile }
`;
    const n = readFile(text);
    expect(n.blocks.map(b => (b.kind === "plugin" ? b.id : b.target))).toEqual([
      "app",
      "config:canvas",
      "snippets",
      "brat-x",
      "mobile-only",
    ]);
    expect(n.errors.map(e => [e.at.name, e.message])).toEqual([
      ["obsidian.hotkeys", 'hotkeys of "app:go-back": a list like [Mod+Alt+ArrowLeft, "Mod+["] ([] for none)'],
      ["obsidian.workspace", expect.stringMatching(/the name of a config file/)],
      ["plugins.x", "state: enabled, disabled or uninstalled"],
      ["plugins.typo", expect.stringMatching(/^setting: a plugin has source, state/)],
    ]);
    const brat = n.blocks[3];
    expect(brat.kind === "plugin" && brat.source).toEqual({ type: "github", repo: "o/r" });
    expect(entryValue(brat, { a: 1 })).toEqual({ source: "github:o/r", version: "1.0.1", settings: { a: 1 } });
    expect(entryValue(brat, {})).toEqual({ source: "github:o/r", version: "1.0.1" });
    expect(entryValue(n.blocks[0], { trashOption: "local" })).toEqual({ trashOption: "local" });
    expect(appliesHere(n.blocks[4], false)).toBe(false);
    expect(appliesHere(n.blocks[4], true)).toBe(true);
    expect(entryPlace("plugin:dataview")).toEqual({ section: "plugins", name: "dataview" });
    expect(entryPlace("config:canvas")).toEqual({ section: "obsidian", name: "canvas" });
  });
  it("a snippet needs its CSS", () => {
    expect(readFile("obsidian:\n  snippets:\n    s: { enabled: true }\n").errors[0].message).toMatch(/^snippet "s"/);
    expect(readFile("obsidian:\n  snippets:\n    ../s: { css: x }\n").errors[0].message).toMatch(/^snippet/);
  });
  it("core plugins with onlyWith count only while that plugin is loaded", () => {
    const s = { bases: true, templates: { enabled: false, onlyWith: "templater-obsidian" } };
    expect(wantedCorePlugins(s, () => false)).toEqual({ bases: true });
    expect(wantedCorePlugins(s, () => true)).toEqual({ bases: true, templates: false });
  });
});

describe("toJson", () => {
  it("leaves out what isn't JSON and parts that refer back to themselves", () => {
    const o: Record<string, unknown> = { a: 1, f: () => 1, m: new Map(), d: { x: [1, "y"] } };
    o.self = o;
    expect(toJson(o)).toEqual({ a: 1, d: { x: [1, "y"] } });
    const shared = { k: 1 };
    expect(toJson({ p: shared, q: shared })).toEqual({ p: { k: 1 }, q: { k: 1 } });
  });
});

describe("the bundled settings file", () => {
  it("parses without errors, with an entry per plugin and Obsidian's settings, comments and all", () => {
    expect(parseDocument(BUNDLED).errors).toEqual([]);
    const n = readFile(BUNDLED);
    expect(n.errors).toEqual([]);
    const plugins = n.blocks.flatMap(b => (b.kind === "plugin" ? [b.id] : []));
    expect(plugins).toContain("editor-defaults-archit");
    expect(plugins).toContain("templater-obsidian");
    expect(plugins).toContain("obsidian42-brat");
    expect(n.blocks.filter(b => b.kind === "obsidian").map(b => (b.kind === "obsidian" ? b.target : ""))).toEqual([
      "app",
      "core-plugins",
      "hotkeys",
      "property-types",
      "snippets",
      "config:canvas",
    ]);
    // rewriting an entry with what it holds changes nothing
    const app = n.blocks[0];
    expect(setEntry(BUNDLED, "obsidian", "app", app.settings)).toBe(BUNDLED);
  });
});

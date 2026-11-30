// The Editor Defaults (Archit) end-to-end catalogue (TEST-CASES.md), against a sandbox Obsidian (e2e/sandbox.sh):
//   node e2e/run.mjs [--filter <id-regex>]      (npm run e2e)
// CDP_PORT: the sandbox's DevTools port (default: cdp.mjs's, sandbox 2). A case that needs another plugin says so
// (`needs`: community plugin ids, or core:<id>) and is skipped without it; E2E_REQUIRE=<id>,<id> turns those skips
// into failures (for runs with the other plugins). A case about life without a plugin (`unless`) is skipped while
// that plugin is loaded. Results go to e2e/results.json; the exit code is 1 when a case fails.
import fs from "node:fs";
import { parse as parseYaml } from "yaml";
import { PATHS, PICK_LINK, PICK_QUERY, SETTINGS_FILE, SETTINGS_TEXT } from "./fixtures.mjs";
import { DEFAULTS as D, PLUGIN_ID, setup, sleep } from "./lib.mjs";

const c = await setup();
const P = `app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]`;
const args = process.argv.slice(2);
const filter = args.includes("--filter") ? new RegExp(args[args.indexOf("--filter") + 1]) : null;
const ev = b => c.ev2(b);
const LANES = ["editor-multiple-lanes"];
const TEMPLATER = ["templater-obsidian"];
const BFV = ["backlinks-full-view"];
const TEMPLATER_NEW = "templater-obsidian:create-new-note-from-template";

// ---------- helpers ----------
const KEYS = {
  "[": [219, "BracketLeft"],
  "]": [221, "BracketRight"],
  ArrowLeft: [37, "ArrowLeft"],
  ArrowRight: [39, "ArrowRight"],
};
async function chord(k, mods) {
  const m = (mods.alt ? 1 : 0) | (mods.ctrl ? 2 : 0) | (mods.meta ? 4 : 0) | (mods.shift ? 8 : 0);
  const [vk, code] = KEYS[k];
  await c.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, modifiers: m, windowsVirtualKeyCode: vk });
  await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, modifiers: m, windowsVirtualKeyCode: vk });
}
async function charKey(ch, code, vk, shift) {
  const base = { key: ch, code, modifiers: shift ? 8 : 0, windowsVirtualKeyCode: vk };
  await c.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, text: ch, unmodifiedText: ch });
  await c.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}
const hash = () => charKey("#", "Digit3", 51, true);
const caret = () => charKey("^", "Digit6", 54, true);
const cfg = () => ev(`return E.cfg()`);
const notices = () =>
  ev(
    `const docs=new Set([document]); if (app.setting.activeTab?.containerEl) docs.add(app.setting.activeTab.containerEl.doc); return [...docs].flatMap(d=>[...d.querySelectorAll(".notice")].map(n=>n.textContent))`,
  );
const clearNotices = () =>
  ev(
    `const docs=new Set([document]); if (app.setting.activeTab?.containerEl) docs.add(app.setting.activeTab.containerEl.doc); docs.forEach(d=>d.querySelectorAll(".notice").forEach(n=>n.remove())); return 1`,
  );
const setPlugin = (k, v) =>
  ev(
    `${P}.settings[${JSON.stringify(k)}]=${JSON.stringify(v)}; await ${P}.${k === "isoDates" ? "isoDatesChanged" : "saveSettings"}(); return 1`,
  );
const readFile = p =>
  ev(`const f=app.vault.getAbstractFileByPath(${JSON.stringify(p)}); return f? await app.vault.read(f) : null`);
/** Polls the page code `body` until it returns something truthy or `ms` have passed; returns its last value. */
async function waitFor(body, ms = 2500) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await ev(body);
    if (v || Date.now() >= end) return v;
    await sleep(150);
  }
}
/** The open prompt modal's placeholder, or null; with `wait`, waits that long for one to open (with other plugins
 *  enabled, Obsidian can take longer than usual to open it). */
const modal = (wait = 0) =>
  waitFor(
    `const m=document.querySelector(".modal-container .prompt"); return m? (m.querySelector(".prompt-input")?.placeholder||"prompt") : null`,
    wait,
  );
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** A console error from this plugin: its log prefix, or a stack through its code (not just the sandbox's path). */
const isMine = e => /\[editor-defaults\]|plugin:editor-defaults-archit/.test(e);
const WANT_HK = Object.fromEntries(D.hotkeys.map(h => [h.command, h.keys]));
/** The core plugin states to keep with these community plugins loaded (an onlyWith rule needs its plugin). */
const wantCore = loaded =>
  Object.fromEntries(
    D.corePlugins.filter(r => !r.onlyWith || loaded.includes(r.onlyWith.id)).map(r => [r.id, r.enabled]),
  );
const okCfg = x =>
  x.link === D.config.newLinkFormat &&
  x.att === D.attachmentFolder &&
  x.trash === D.config.trashOption &&
  Object.entries(wantCore(x.loaded)).every(([id, on]) => x.core[id] === on) &&
  eq(x.hk, WANT_HK);
const restorePlugin = () =>
  ev(
    `await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)}); await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); await E.sleep(800); return 1`,
  );

async function settingsTab(id) {
  await ev(
    `if(!app.setting.isOpen) app.setting.open(); app.setting.openTabById(${JSON.stringify(id)}); await E.sleep(500); return 1`,
  );
}
/** Closes Settings, and waits out the moment after it in which a change still counts as made there (3 s). */
const closeSettings = async () => {
  const open = await ev(`const o=app.setting.isOpen; app.setting.close(); return o`);
  if (open) await sleep(3200);
};
const settingItem = name =>
  `[...app.setting.activeTab.containerEl.querySelectorAll(".setting-item")].find(i=>i.offsetParent && i.querySelector(".setting-item-name")?.textContent===${JSON.stringify(name)})`;

// link picking in the editor: open the surface with `text`, type [[ and run the steps, return the text
async function linkPick(surface, steps, text = "see ") {
  await ev(`return await E.open(${JSON.stringify(surface)}, ${JSON.stringify(text)})`);
  await c.type("[[");
  for (const s of steps) {
    if (typeof s === "function") await s();
    else if (s.k) {
      // a key that takes a suggestion: once the dropdown shows it
      await waitFor(`return E.suggestOpen()`, 2000);
      await c.key(s.k, s.m || {});
    } else await c.type(s);
    await sleep(650);
  }
  await sleep(300);
  const out = await ev(`return E.text()`);
  await c.key("Escape");
  return out;
}
const notePath = s => (s.startsWith("canvas") ? PATHS.card : s === "lanes" ? PATHS.lane : PATHS.tab);
// link picking in a property field
async function propPick(surface, key, steps) {
  await ev(`return await E.open(${JSON.stringify(surface)}, "---\\ned_src: \\ned_org: []\\n---\\nbody")`);
  await sleep(900);
  const r = await ev(
    `const doc=E.cm.dom.ownerDocument; const el=[...doc.querySelectorAll('.metadata-property[data-property-key="${key}"] .metadata-property-value [contenteditable]')].filter(e=>e.isConnected && (E.surface.startsWith("canvas") || E.view.containerEl.contains(e)))[0]; if(!el) return "no field"; el.focus(); return "ok"`,
  );
  if (r !== "ok") return r;
  await c.type("[[");
  for (const s of steps) {
    if (typeof s === "function") await s();
    else if (s.k) await c.key(s.k, s.m || {});
    else await c.type(s);
    await sleep(800);
  }
  await sleep(500);
  await ev(`E.cm.dom.ownerDocument.activeElement?.blur?.(); return 1`);
  await sleep(1300);
  const t = await readFile(notePath(surface));
  return t.split("---")[1].trim();
}
// date fields
const DATE_NOTE = "---\ned_created: 2026-09-10T09:30:00\ned_due: 2026-11-06\n---\nbody";
const dateField = k =>
  `[...E.cm.dom.ownerDocument.querySelectorAll('.metadata-property[data-property-key="${k}"] .metadata-property-value > input:first-child')].filter(e=>e.isConnected && (E.surface.startsWith("canvas") || E.view.containerEl.contains(e)))[0]`;
async function dateType(surface, k, text, end = "Enter") {
  await ev(`const el=${dateField(k)}; el.focus(); el.select(); return 1`);
  await c.key("Backspace");
  if (text) await c.type(text);
  await sleep(200);
  const st = await ev(
    `const el=${dateField(k)}; return {v:el.value, invalid:el.getAttribute("aria-invalid"), outline:el.style.outline}`,
  );
  await clearNotices();
  await c.key(end);
  await sleep(1200);
  const fm = (await readFile(notePath(surface))).split("---")[1].trim();
  const after = await ev(
    `const el=${dateField(k)}; return {v:el?.value, invalid:el?.getAttribute("aria-invalid"), outline:el?.style.outline}`,
  );
  return { st, fm, shown: after.v, after, notices: await notices() };
}
const BASE = `${PATHS.tabFolder}ed.base`;
const BASE_ROW = `${PATHS.tabFolder}b1.md`;
/** A Bases table of one note with both date properties, open in a tab (E.baseLeaf). */
const openBase = () =>
  ev(
    `await E.file(${JSON.stringify(BASE_ROW)},"---\\ned_created: 2026-09-10T09:30:00\\ned_due: 2026-11-06\\n---\\nx"); const f=await E.file(${JSON.stringify(BASE)}, 'filters:\\n  and:\\n    - file.inFolder("_test/ed-tab")\\n    - file.name.startsWith("b1")\\nviews:\\n  - type: table\\n    name: T\\n    order:\\n      - file.name\\n      - ed_created\\n      - ed_due\\n'); let l=app.workspace.getLeavesOfType("bases").find(l=>l.view.file?.path===${JSON.stringify(BASE)}); if(!l){ l=app.workspace.getLeaf("tab"); await l.openFile(f); } app.workspace.setActiveLeaf(l,{focus:true}); E.baseLeaf=l; await E.sleep(1500); return 1`,
  );
const baseCells = (prop = "") =>
  `[...E.baseLeaf.view.containerEl.querySelectorAll(".bases-td[data-property^='note.${prop}'] input:first-child")].map(i=>i.type+":"+i.value)`;

// ---------- the cases ----------
const cases = [];
/** A case; `needs`: plugins it requires (else skipped), `unless`: plugins whose absence it is about (else skipped). */
const T = (id, title, fn, { needs = [], unless = [] } = {}) => cases.push({ id, title, fn, needs, unless });
const SURFACE_NEEDS = { tab: [], "canvas-text": [], "canvas-file": [], lanes: LANES };

// ----- A: load, reload, unload -----
const SF = JSON.stringify(SETTINGS_FILE);
const noteText = () => ev(`return await E.note()`);
const resetNote = () => ev(`return await E.resetNote()`);
/** The suite's settings file, parsed (null when it can't be). */
const fileYaml = async () => {
  try {
    return parseYaml((await noteText()) ?? "") ?? {};
  } catch {
    return null;
  }
};
const at = (o, path) => path.reduce((v, k) => (v && typeof v === "object" ? v[k] : undefined), o);
/** The file's value at a path: inFile("obsidian", "app", "newLinkFormat"). */
const inFile = async (...path) => at(await fileYaml(), path);
/** The suite's settings file changed from outside (as sync or an editor would): `edit` is page code, a function of the text. */
const editFile = (edit, wait = 2000) =>
  ev(
    `const f=app.vault.getAbstractFileByPath(${SF}); await app.vault.process(f, t=>(${edit})(t)); await E.sleep(${wait}); return 1`,
  );
/** "Reload from file", waited for; a dialog it opens is answered with the button `answer`. */
const reload = (answer = null) =>
  ev(
    `let done=false; const r=${P}.setup.reload().then(()=>done=true); for (let i=0; i<1500 && !done; i++) { if (${JSON.stringify(answer)}) E.answerReload(${JSON.stringify(answer)}); await E.sleep(100); } await r; await E.sleep(300); return 1`,
  );
/** Starts "Reload from file" without waiting (a dialog will ask). */
const reloadLater = () => ev(`void ${P}.setup.reload(); return 1`);
const status = () => ev(`return ${P}.setup.status`);
const saved = n => n.some(x => x.includes(`saved to ${SETTINGS_FILE}`));
/** Clicks the "Reload from file" button of the notice that offers it; whether there was one. */
const clickNoticeReload = () =>
  ev(
    `const b=[...document.querySelectorAll(".notice .editor-defaults-reload")].pop(); if(!b) return false; b.click(); return true`,
  );
const restartPlugin = (between = "") =>
  ev(
    `await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)}); ${between}; await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); await E.sleep(2500); await E.idle(); return 1`,
  );
/** Obsidian's settings drifted with the plugin off (as while Obsidian was closed). */
const DRIFT = `app.vault.setConfig("newLinkFormat","shortest"); app.vault.setConfig("trashOption","system"); app.vault.setConfig("attachmentFolderPath","./"); await app.internalPlugins.plugins["zk-prefixer"].enable(true); await app.internalPlugins.plugins.bases.disable(true); app.hotkeyManager.setHotkeys("app:go-back",[]); app.hotkeyManager.removeHotkeys("templater-obsidian:insert-templater"); await app.hotkeyManager.save(); await E.sleep(800)`;

T(
  "A2",
  "Disable, drift everything, enable: nothing is applied by itself; the notice's Reload from file applies the file again",
  async () => {
    await clearNotices();
    await restartPlugin(DRIFT);
    const drifted = await cfg();
    const st = await status();
    const shown = (await notices()).filter(n => /differs from/.test(n) && /Reload from file/.test(n));
    const clicked = await clickNoticeReload();
    await ev(`await E.sleep(1500); await E.idle(); return 1`);
    const after = await cfg();
    return [
      !okCfg(drifted) && st.differences.length > 0 && !st.outside && shown.length === 1 && clicked && okCfg(after),
      { drifted: [drifted.link, drifted.trash, drifted.att], differences: st.differences.length, shown, after },
    ];
  },
);
T("A3", "Reloading when the vault matches the file writes nothing (idempotent)", async () => {
  const r = await ev(
    `const fs=require("fs"), base=app.vault.adapter.basePath+"/.obsidian/"; const m=()=>["app.json","hotkeys.json","core-plugins.json"].map(f=>fs.existsSync(base+f)? fs.statSync(base+f).mtimeMs : null); await E.sleep(1200); const a=m(); const note=await E.note(); await ${P}.setup.reload(); await E.sleep(1500); const b=m(); return {a,b,diff:(await ${P}.setup.plan()).differences, same: note===await E.note()}`,
  );
  return [eq(r.a, r.b) && r.a.some(t => t !== null) && r.diff.length === 0 && r.same, r];
});
T("A4", "Disabling the plugin removes every patch and stops writing the file; enabling brings them back", async () => {
  const coreLinkSuggest = `app.workspace.editorSuggest.suggests.find(s=>s.suggestManager)`;
  await ev(`await E.open("tab", ${JSON.stringify(DATE_NOTE)}); await E.sleep(700); return 1`);
  await ev(`await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)}); await E.sleep(600); return 1`);
  const off = await ev(
    `return {suggestOwn: Object.hasOwn(${coreLinkSuggest},"selectSuggestion"), hmSave: Object.hasOwn(app.hotkeyManager,"save"), due: ${dateField("ed_due")}?.type}`,
  );
  const linkOff = await linkPick("tab", [PICK_QUERY, { k: "Enter" }]);
  await ev(`app.vault.setConfig("newLinkFormat","shortest"); await E.sleep(800); return 1`);
  const linkCfgOff = (await cfg()).link;
  const fileOff = await inFile("obsidian", "app", "newLinkFormat");
  await ev(`await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); await E.sleep(2000); return 1`);
  await reload();
  const on = await ev(
    `await E.open("tab", ${JSON.stringify(DATE_NOTE)}); await E.sleep(700); return {suggestOwn: Object.hasOwn(${coreLinkSuggest},"selectSuggestion"), hmSave: Object.hasOwn(app.hotkeyManager,"save"), due: ${dateField("ed_due")}?.type, link: app.vault.getConfig("newLinkFormat")}`,
  );
  const linkOn = await linkPick("tab", [PICK_QUERY, { k: "Enter" }]);
  const pass =
    !off.suggestOwn &&
    !off.hmSave &&
    off.due === "date" &&
    linkOff.includes(`|Ed pick target]]`) &&
    linkCfgOff === "shortest" &&
    fileOff === "absolute" &&
    on.suggestOwn &&
    on.hmSave &&
    on.due === "text" &&
    on.link === "absolute" &&
    linkOn === `see [[${PICK_LINK}]]`;
  return [pass, { off, linkOff, linkCfgOff, fileOff, on, linkOn }];
});
T(
  "A6",
  "Templater disabled: no errors, its hotkeys stay in hotkeys.json by id; Alt+N back once Templater is on",
  async () => {
    await ev(`E.errs.length=0; await app.plugins.disablePlugin("templater-obsidian"); await E.sleep(1200); return 1`);
    const hk = (await cfg()).hk[TEMPLATER_NEW];
    await ev(`await E.open("tab","abc"); return 1`);
    await c.key("n", { alt: true });
    await sleep(700);
    const m1 = await modal();
    if (m1) await c.key("Escape");
    await ev(
      `await app.plugins.enablePlugin("templater-obsidian"); await E.sleep(1500); await E.open("tab","abc"); return 1`,
    );
    await c.key("n", { alt: true });
    const m2 = await modal(2500);
    if (m2) await c.key("Escape");
    const errs = (await ev(`return E.errs`)).filter(isMine);
    return [eq(hk, WANT_HK[TEMPLATER_NEW]) && !m1 && !!m2 && errs.length === 0, { hk, m1, m2, errs }];
  },
  { needs: TEMPLATER },
);
T(
  "A6b",
  "Templater not installed: its hotkeys are saved by command id; Alt+N runs another command given it, with no clash warning",
  async () => {
    await clearNotices();
    const file = await ev(
      `app.hotkeyManager.setHotkeys("editor:toggle-bold",[{modifiers:["Alt"],key:"N"}]); await app.hotkeyManager.save(); await E.sleep(1200); return JSON.parse(require("fs").readFileSync(app.vault.adapter.basePath+"/.obsidian/hotkeys.json","utf8"))`,
    );
    const warned = (await notices()).filter(n => /Alt\+N/.test(n));
    await ev(`await E.open("tab","abc"); E.editor.setSelection({line:0,ch:0},{line:0,ch:3}); return 1`);
    await c.key("n", { alt: true });
    await sleep(700);
    const text = await ev(`return E.text()`);
    await ev(`app.hotkeyManager.removeHotkeys("editor:toggle-bold"); await app.hotkeyManager.save(); return 1`);
    const errs = (await ev(`return E.errs`)).filter(isMine);
    const templater = Object.fromEntries(
      Object.keys(WANT_HK)
        .filter(id => id.startsWith("templater-obsidian:"))
        .map(id => [id, file[id]]),
    );
    return [
      eq(templater, Object.fromEntries(Object.keys(templater).map(id => [id, WANT_HK[id]]))) &&
        warned.length === 0 &&
        text === "**abc**" &&
        errs.length === 0,
      { templater, warned, text, errs },
    ];
  },
  { unless: TEMPLATER },
);
T(
  "A7",
  "An older data.json (an earlier build's enforce toggles and settings note) is read without them; its other settings stay",
  async () => {
    const r = await ev(
      `const p=${P}; const d=await p.loadData(); await p.saveData({forceTrash:false, attachmentFolder:"x", stripAlias:false, setupNote:"Vault settings.md", settingsFile:d.settingsFile}); await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)}); await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); await E.sleep(1500); const s={...${P}.settings}; await ${P}.saveData(d ?? {}); await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)}); await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); await E.sleep(1500); return s`,
    );
    return [
      r.stripAlias === false &&
        r.isoDates === true &&
        !("forceTrash" in r) &&
        !("attachmentFolder" in r) &&
        !("setupNote" in r) &&
        r.settingsFile === SETTINGS_FILE &&
        r.setupEnabled,
      r,
    ];
  },
);
T("A8", "The plugin's settings changed on disk (another device, through sync) are used at once", async () => {
  const r = await ev(
    `const fs=require("fs"), file=app.vault.adapter.basePath+"/"+${P}.manifest.dir+"/data.json"; const before=fs.readFileSync(file,"utf8"); const cur={...${P}.settings}; fs.writeFileSync(file, JSON.stringify({...cur, stripAlias:false}, null, 2)); for (let i=0; i<40 && ${P}.settings.stripAlias; i++) await E.sleep(250); const off=${P}.settings.stripAlias; fs.writeFileSync(file, before); for (let i=0; i<40 && !${P}.settings.stripAlias; i++) await E.sleep(250); return {off, on: ${P}.settings.stripAlias}`,
  );
  return [r.off === false && r.on === true, r];
});
T(
  "A9",
  "A change made while a reload applies the file (to a setting it didn't write) goes into the file, not lost",
  async () => {
    // Unique note creator, on in the vault while the plugin is off, is turned off by the reload; while that
    // runs, something sets the attachment folder
    await restartPlugin(`await app.internalPlugins.plugins["zk-prefixer"].enable(true)`);
    await ev(
      `const zk=app.internalPlugins.plugins["zk-prefixer"]; zk.disable=async function(...a){ app.vault.setConfig("attachmentFolderPath","ed-att2"); delete zk.disable; return zk.disable(...a); }; return 1`,
    );
    await reload();
    await ev(`await E.sleep(1500); await E.idle(); return 1`);
    const r = {
      zk: await ev(
        `const zk=app.internalPlugins.plugins["zk-prefixer"]; if (Object.hasOwn(zk,"disable")) delete zk.disable; return zk.enabled`,
      ),
      att: (await cfg()).att,
      file: await inFile("obsidian", "app", "attachmentFolderPath"),
      zkFile: await inFile("obsidian", "core-plugins", "zk-prefixer"),
    };
    return [r.zk === false && r.att === "ed-att2" && r.file === "ed-att2" && r.zkFile === false, r];
  },
);

// ----- B: Obsidian's settings (the app entry) -----
/** Picks `value` in the select of Settings → Files and links' item `name`; returns what happened. */
const fileSetting = async (name, value) => {
  await settingsTab("file");
  await clearNotices();
  await ev(
    `const s=${settingItem(name)}.querySelector("select"); s.value=${JSON.stringify(value)}; s.dispatchEvent(new Event("change")); return 1`,
  );
  await sleep(1800);
  const r = {
    cfg: await cfg(),
    app: await inFile("obsidian", "app"),
    text: await noteText(),
    notices: await notices(),
  };
  await closeSettings();
  return r;
};
T(
  "B2",
  "Settings → Files and links: New link format changed to Relative goes into the file, in place, comments kept",
  async () => {
    const r = await fileSetting("New link format", "relative");
    await resetNote();
    const back = (await cfg()).link;
    return [
      r.cfg.link === "relative" &&
        r.app?.newLinkFormat === "relative" &&
        r.text.includes("  # Obsidian's settings the cases check\n  app:\n    newLinkFormat: relative\n") &&
        saved(r.notices) &&
        back === "absolute",
      { link: r.cfg.link, app: r.app, notices: r.notices, back },
    ];
  },
);
T(
  "B2d",
  "Settings → Files and links: New link format back to Obsidian's default (Shortest) is taken out of the file",
  async () => {
    const r = await fileSetting("New link format", "shortest");
    await resetNote();
    return [
      r.cfg.link === "shortest" && r.app && !("newLinkFormat" in r.app) && r.app.trashOption === D.config.trashOption,
      { link: r.cfg.link, app: r.app },
    ];
  },
);
T("B11", "Settings → Files and links: Deleted files → Permanently delete goes into the file", async () => {
  const r = await fileSetting("Deleted files", "none");
  await resetNote();
  return [r.cfg.trash === "none" && r.app?.trashOption === "none", { trash: r.cfg.trash, app: r.app }];
});
T("B3", "app.json changed on disk (sync) goes into the file, silently; the vault keeps it", async () => {
  await clearNotices();
  await sleep(1000);
  // Obsidian's file watcher can miss a write: wait for its raw event on app.json, and write again if none came
  await ev(
    `window.__b3raw = 0; E.b3ref = app.vault.on("raw", p => { if (p === app.vault.configDir + "/app.json") window.__b3raw++; }); return 1`,
  );
  for (let attempt = 0; attempt < 3; attempt++) {
    await ev(
      `const fs=require("fs"), f=app.vault.adapter.basePath+"/.obsidian/app.json"; const a=JSON.parse(fs.readFileSync(f,"utf8")); a.newLinkFormat="relative"; a.attachmentFolderPath="att"; fs.writeFileSync(f, JSON.stringify(a,null,2)); return 1`,
    );
    if (await waitFor(`return window.__b3raw > 0`, 4000)) break;
  }
  await ev(`app.vault.offref(E.b3ref); return 1`);
  await sleep(2500);
  const r = { cfg: await cfg(), app: await inFile("obsidian", "app"), notices: await notices() };
  await resetNote();
  return [
    r.cfg.link === "relative" &&
      r.cfg.att === "att" &&
      r.app?.newLinkFormat === "relative" &&
      r.app?.attachmentFolderPath === "att" &&
      !r.notices.some(n => /Editor Defaults/.test(n)),
    { link: r.cfg.link, att: r.cfg.att, app: r.app, notices: r.notices },
  ];
});
T("B5", "Another plugin changing New link format (Settings closed) goes into the file, silently", async () => {
  await clearNotices();
  await ev(`app.vault.setConfig("newLinkFormat","shortest"); await E.sleep(1200); await E.idle(); return 1`);
  const r = { link: (await cfg()).link, app: await inFile("obsidian", "app"), notices: await notices() };
  await resetNote();
  return [
    r.link === "shortest" && r.app && !("newLinkFormat" in r.app) && !r.notices.some(n => /Editor Defaults/.test(n)),
    r,
  ];
});
T("B6", "New attachments go to the attachment folder", async () => {
  const p = await ev(
    `return await app.fileManager.getAvailablePathForAttachment("ed-test.png", ${JSON.stringify(PATHS.tab)})`,
  );
  return [p === `${D.attachmentFolder}/ed-test.png`, p];
});
T("B10", "Deleting a note moves it to .trash", async () => {
  const r = await ev(
    `const fs=require("fs"), t=app.vault.adapter.basePath+"/.trash/del.md"; if (fs.existsSync(t)) fs.rmSync(t); const p=${JSON.stringify(`${PATHS.tabFolder}del.md`)}; const f=await E.file(p,"x"); await E.sleep(400); await app.fileManager.trashFile(f); await E.sleep(500); return {inVault: !!app.vault.getAbstractFileByPath(p), inTrash: fs.existsSync(t)}`,
  );
  return [!r.inVault && r.inTrash, r];
});
T(
  "B12",
  "The file edited outside Obsidian: nothing is applied; one notice offers Reload from file, which applies it",
  async () => {
    await clearNotices();
    await editFile(`t=>t.replace("trashOption: local","trashOption: system")`);
    await editFile(`t=>t.replace("attachmentFolderPath: u","attachmentFolderPath: ed-u")`);
    const waiting = { trash: (await cfg()).trash, status: await status(), notices: await notices() };
    const offered = waiting.notices.filter(n => /changed outside Obsidian/.test(n));
    const clicked = await clickNoticeReload();
    await ev(`await E.sleep(1500); await E.idle(); return 1`);
    const after = { cfg: await cfg(), status: await status() };
    await resetNote();
    const back = (await cfg()).trash;
    return [
      waiting.trash === "local" &&
        waiting.status.outside &&
        offered.length === 1 &&
        clicked &&
        after.cfg.trash === "system" &&
        after.cfg.att === "ed-u" &&
        !after.status.outside &&
        back === "local",
      { waiting: waiting.trash, outside: waiting.status.outside, offered, after: after.cfg.trash, back },
    ];
  },
);

// ----- C: core plugins -----
const corePlugin = id => `app.internalPlugins.plugins[${JSON.stringify(id)}]`;
const isCore = id => ev(`return ${corePlugin(id)}.enabled`);
const setCore = (id, on) =>
  ev(`await ${corePlugin(id)}.${on ? "enable" : "disable"}(true); await E.sleep(900); await E.idle(); return 1`);
const toggleCore = async name => {
  await settingsTab("plugins");
  await clearNotices();
  await ev(`${settingItem(name)}.querySelector(".checkbox-container").click(); return 1`);
  await sleep(1800);
};
/**
 * Core plugin `id`, which the file keeps off while `partner` is loaded, switched on (in Settings, or outside them
 * with `outside`): the file follows, its onlyWith kept; a notice only for Settings.
 */
const replacedCaptured =
  (id, name, partner, simulated, outside = false) =>
  async () => {
    if (simulated) await ev(`E.simulate(${JSON.stringify(partner)}); return 1`);
    try {
      if (await isCore(id)) await setCore(id, false);
      if (outside) {
        await clearNotices();
        await setCore(id, true);
        await sleep(600);
      } else await toggleCore(name);
      const r = { on: await isCore(id), rule: await inFile("obsidian", "core-plugins", id), notices: await notices() };
      await closeSettings();
      return [
        r.on === true &&
          eq(r.rule, { enabled: true, onlyWith: partner }) &&
          (outside ? !r.notices.some(n => /Editor Defaults/.test(n)) : saved(r.notices)),
        r,
      ];
    } finally {
      await closeSettings();
      await resetNote();
      if (simulated) await ev(`E.unsimulate(${JSON.stringify(partner)}); return 1`);
    }
  };
/** Without `partner` the rule isn't in force: switched on in Settings or outside it stays on, and the file isn't changed. */
const replacedLeftAlone = (id, name) => async () => {
  const was = await isCore(id);
  try {
    if (was) await setCore(id, false);
    const before = await noteText();
    await toggleCore(name);
    const r = { on: await isCore(id), same: before === (await noteText()) };
    await closeSettings();
    await setCore(id, false);
    await setCore(id, true);
    r.outside = await isCore(id);
    r.sameAfter = before === (await noteText());
    return [r.on && r.same && r.outside && r.sameAfter, r];
  } finally {
    await closeSettings();
    await setCore(id, was);
  }
};
T(
  "C2",
  "Settings → Core plugins: Backlinks on while Backlinks Full View is enabled goes into the file (onlyWith kept)",
  replacedCaptured("backlink", "Backlinks", "backlinks-full-view", false),
  { needs: BFV },
);
T(
  "C2s",
  "The same with Backlinks Full View simulated",
  replacedCaptured("backlink", "Backlinks", "backlinks-full-view", true),
  { unless: BFV },
);
T(
  "C2n",
  "Without Backlinks Full View, core Backlinks is left alone: on in Settings or outside, it stays on; the file is unchanged",
  replacedLeftAlone("backlink", "Backlinks"),
  { unless: BFV },
);
T(
  "C3",
  "Settings → Core plugins: Random note on is added to the file; off again (its default) is taken out",
  async () => {
    await toggleCore("Random note");
    const on = { core: await isCore("random-note"), file: await inFile("obsidian", "core-plugins", "random-note") };
    await toggleCore("Random note");
    const off = { core: await isCore("random-note"), file: await inFile("obsidian", "core-plugins") };
    await closeSettings();
    await resetNote();
    return [
      on.core && on.file === true && !off.core && off.file && !("random-note" in off.file),
      { on, off: { core: off.core, file: off.file } },
    ];
  },
);
T(
  "C3t",
  "Core Templates switched on outside Settings while Templater is enabled goes into the file (onlyWith kept), silently",
  replacedCaptured("templates", "Templates", "templater-obsidian", false, true),
  { needs: TEMPLATER },
);
T(
  "C3ts",
  "The same with Templater simulated",
  replacedCaptured("templates", "Templates", "templater-obsidian", true, true),
  { unless: TEMPLATER },
);
T("C3n", "Without Templater, core Templates is left alone", replacedLeftAlone("templates", "Templates"), {
  unless: TEMPLATER,
});
T(
  "C4",
  "Bases switched off outside Settings goes into the file; Daily notes (not in the file) too, unless that's its default; Reload turns Bases on again",
  async () => {
    const daily = await isCore("daily-notes");
    const dflt = id => ev(`return ${corePlugin(id)}.instance?.defaultOn ?? false`);
    const dailyDefault = await dflt("daily-notes");
    const basesDefault = await dflt("bases");
    await ev(
      `await ${corePlugin("bases")}.disable(true); await ${corePlugin("daily-notes")}.${daily ? "disable" : "enable"}(true); await E.sleep(1500); await E.idle(); return 1`,
    );
    const r = { bases: await isCore("bases"), file: await inFile("obsidian", "core-plugins") };
    await resetNote();
    r.after = await isCore("bases");
    await setCore("daily-notes", daily);
    const dailyNow = !daily;
    return [
      r.bases === false &&
        // off is its default: taken out
        (basesDefault === false ? r.file && !("bases" in r.file) : r.file?.bases === false) &&
        (dailyNow === dailyDefault ? !("daily-notes" in r.file) : r.file["daily-notes"] === dailyNow) &&
        r.after === true,
      { ...r, dailyBefore: daily, dailyDefault, basesDefault },
    ];
  },
);

// ----- D: hotkeys -----
T("D1", "Exactly the note's hotkeys, and an explicit [] for the insert template modal", async () => {
  const r = await ev(
    `return JSON.parse(require("fs").readFileSync(app.vault.adapter.basePath+"/.obsidian/hotkeys.json","utf8"))`,
  );
  const pick = Object.fromEntries(Object.keys(WANT_HK).map(k => [k, r[k]]));
  return [eq(pick, WANT_HK), pick];
});

for (const s of ["tab", "lanes", "canvas-text", "canvas-file"])
  T(
    `D2-${s}`,
    `Alt+N opens Templater's create-from-template picker (${s}); Alt+E opens nothing`,
    async () => {
      await ev(`return await E.open(${JSON.stringify(s)}, "abc")`);
      await sleep(300);
      await c.key("n", { alt: true });
      const m = await modal(2500);
      if (m) await c.key("Escape");
      await sleep(300);
      await ev(`E.editor.focus(); return 1`);
      await c.key("e", { alt: true });
      await sleep(700);
      const m2 = await modal();
      if (m2) await c.key("Escape");
      return [/template/i.test(m || "") && !m2, { altN: m, altE: m2, text: await ev(`return E.text()`) }];
    },
    { needs: [...TEMPLATER, ...SURFACE_NEEDS[s]] },
  );
T(
  "D2-explorer",
  "Alt+N works with the file explorer focused (no editor)",
  async () => {
    await ev(
      `const l=app.workspace.getLeavesOfType("file-explorer")[0]; app.workspace.setActiveLeaf(l,{focus:true}); l.view.containerEl.querySelector(".nav-files-container")?.focus(); return 1`,
    );
    await c.key("n", { alt: true });
    const m = await modal(2500);
    if (m) await c.key("Escape");
    return [/template/i.test(m || ""), m];
  },
  { needs: TEMPLATER },
);
for (const s of ["tab", "lanes", "canvas-text"])
  T(
    `D3-${s}`,
    `Alt+N, pick the ed-zettel template: a new note from it; the note you were in is unchanged (${s})`,
    async () => {
      await ev(
        `if(!E.created){E.created=[]; app.vault.on("create", f=>E.created.push(f.path)); app.vault.on("rename", f=>E.created.push(f.path));} E.created.length=0; return await E.open(${JSON.stringify(s)}, "abc")`,
      );
      await c.key("n", { alt: true });
      const picker = await modal(2500);
      if (!picker)
        return [
          false,
          {
            noPicker: await ev(
              `const a=document.activeElement; return {active: a?.tagName+"."+[...(a?.classList||[])].join("."), inFrame: a?.tagName==="IFRAME", hk: app.hotkeyManager.getHotkeys("templater-obsidian:create-new-note-from-template"), cmd: !!app.commands.findCommand("templater-obsidian:create-new-note-from-template"), modals: document.querySelectorAll(".modal-container").length}`,
            ),
          },
        ];
      await c.type("ed-zettel");
      await sleep(500);
      await c.key("Enter");
      const made = `${PATHS.newNotes}/`;
      await waitFor(`return E.created.some(p=>p.startsWith(${JSON.stringify(made)}) && /\\/\\d+\\.md$/.test(p))`, 8000);
      await sleep(800);
      const r = await ev(
        `const made=E.created.filter(p=>p.startsWith(${JSON.stringify(made)}) && /\\/\\d+\\.md$/.test(p)); const f=made[0] && app.vault.getAbstractFileByPath(made[0]); const content = f? await app.vault.read(f) : ""; const orig = await app.vault.read(app.vault.getAbstractFileByPath(${JSON.stringify(s.startsWith("canvas") ? PATHS.canvas : notePath(s))})); for (const p of [...new Set(E.created)]) { const g=app.vault.getAbstractFileByPath(p); if (g && (p.startsWith(${JSON.stringify(made)}) || /^Untitled/.test(p))) { for (const l of app.workspace.getLeavesOfType("markdown")) if (l.view.file===g) l.detach(); await app.vault.delete(g); } } return {made, typeZettel: /type: ed-zettel/.test(content), orig: orig.slice(0,40)}`,
      );
      return [r.made.length === 1 && r.typeZettel && (s.startsWith("canvas") || r.orig === "abc"), r];
    },
    { needs: [...TEMPLATER, ...SURFACE_NEEDS[s]] },
  );
T("D5", "Ctrl+[ / Ctrl+] and Ctrl+Alt+←/→ navigate back and forward, also with the cursor in a list item", async () => {
  const [a, b] = [`${PATHS.tabFolder}navA.md`, `${PATHS.tabFolder}navB.md`];
  await ev(
    `await E.file(${JSON.stringify(a)},"- a\\n  - b"); await E.file(${JSON.stringify(b)},"B"); const l=app.workspace.getLeaf("tab"); E.leafA=l; await l.openFile(app.vault.getAbstractFileByPath(${JSON.stringify(a)})); await E.sleep(400); await l.openFile(app.vault.getAbstractFileByPath(${JSON.stringify(b)})); await E.sleep(400); app.workspace.setActiveLeaf(l,{focus:true}); return 1`,
  );
  const cur = () => ev(`return E.leafA.view.file?.path`);
  const seq = [];
  for (const [k, m] of [
    ["[", { ctrl: true }],
    ["]", { ctrl: true }],
    ["ArrowLeft", { ctrl: true, alt: true }],
    ["ArrowRight", { ctrl: true, alt: true }],
  ]) {
    await ev(
      `app.workspace.setActiveLeaf(E.leafA,{focus:true}); E.leafA.view.editor?.focus(); await E.sleep(100); return 1`,
    );
    await chord(k, m);
    await sleep(600);
    seq.push(await cur());
  }
  await ev(
    `await E.leafA.openFile(app.vault.getAbstractFileByPath(${JSON.stringify(a)})); await E.sleep(400); app.workspace.setActiveLeaf(E.leafA,{focus:true}); const ed=E.leafA.view.editor; ed.focus(); ed.setCursor(1,5); await E.sleep(100); return 1`,
  );
  await chord("[", { ctrl: true });
  await sleep(600);
  seq.push(await cur());
  const text = await readFile(a);
  await ev(`E.leafA.detach(); return 1`);
  return [eq(seq, [a, b, a, b, b]) && text === "- a\n  - b", { seq, text }];
});
T(
  "D6",
  "Settings → Hotkeys: removing Ctrl+[ from Navigate back leaves its default, so it's taken out of the file",
  async () => {
    await settingsTab("hotkeys");
    await clearNotices();
    const r = await ev(
      `const t=app.setting.activeTab; const inp=t.containerEl.querySelector(".search-input-container input"); inp.value="Navigate back"; inp.dispatchEvent(new Event("input")); await E.sleep(400); const row=()=>[...t.containerEl.querySelectorAll(".setting-item")].find(i=>i.offsetParent && i.querySelector(".setting-item-name")?.textContent==="Navigate back"); const hk=[...row().querySelectorAll(".setting-hotkey")].find(h=>/\\[/.test(h.textContent)); hk.querySelector(".setting-hotkey-icon, .setting-delete-hotkey").click(); await E.sleep(1800); return {hk: app.hotkeyManager.getHotkeys("app:go-back"), filter: inp.value}`,
    );
    r.file = await inFile("obsidian", "hotkeys");
    r.notices = await notices();
    await closeSettings();
    await resetNote();
    r.back = (await cfg()).hk["app:go-back"];
    return [
      eq(r.hk, [{ modifiers: ["Mod", "Alt"], key: "ArrowLeft" }]) &&
        r.filter === "Navigate back" &&
        r.file &&
        !("app:go-back" in r.file) &&
        eq(r.file["app:go-forward"], ["Mod+Alt+ArrowRight", "Mod+]"]) &&
        saved(r.notices) &&
        eq(r.back, WANT_HK["app:go-back"]),
      { hk: r.hk, file: r.file, notices: r.notices, back: r.back },
    ];
  },
);
T("D8", "'Restore default' on Alt+N's command outside Settings goes into the file (taken out), silently", async () => {
  await clearNotices();
  await ev(
    `app.hotkeyManager.removeHotkeys(${JSON.stringify(TEMPLATER_NEW)}); await app.hotkeyManager.save(); await E.sleep(1200); await E.idle(); return 1`,
  );
  const r = {
    hk: (await cfg()).hk[TEMPLATER_NEW],
    file: await inFile("obsidian", "hotkeys"),
    notices: await notices(),
  };
  await resetNote();
  return [
    r.hk === undefined && r.file && !(TEMPLATER_NEW in r.file) && !r.notices.some(n => /Editor Defaults/.test(n)),
    r,
  ];
});
T("D7", "hotkeys.json changed on disk (sync) goes into the file", async () => {
  await sleep(1000);
  await ev(
    `const fs=require("fs"), f=app.vault.adapter.basePath+"/.obsidian/hotkeys.json"; const h=JSON.parse(fs.readFileSync(f,"utf8")); h["templater-obsidian:insert-templater"]=[{modifiers:["Alt"],key:"E"}]; h["app:go-forward"]=[]; fs.writeFileSync(f, JSON.stringify(h,null,2)); return 1`,
  );
  await sleep(3500);
  await ev(`await E.idle(); return 1`);
  const r = { mem: (await cfg()).hk, file: await inFile("obsidian", "hotkeys") };
  await resetNote();
  return [
    eq(r.mem["templater-obsidian:insert-templater"], [{ modifiers: ["Alt"], key: "E" }]) &&
      eq(r.file?.["templater-obsidian:insert-templater"], ["Alt+E"]) &&
      eq(r.file?.["app:go-forward"], []),
    r,
  ];
});

/** Toggle bold given Alt+N: one clash warning, not repeated; Toggle bold keeps it; Alt+N runs `check` (). */
const altNClash = async check => {
  await clearNotices();
  await ev(
    `app.hotkeyManager.setHotkeys("editor:toggle-bold",[{modifiers:["Alt"],key:"N"}]); await app.hotkeyManager.save(); await E.sleep(1000); return 1`,
  );
  const first = await notices();
  await clearNotices();
  // another drift check (any hotkey save) must not warn again
  await ev(
    `app.vault.setConfig("trashOption","system"); await E.sleep(1000); app.hotkeyManager.setHotkeys("editor:toggle-italics",[{modifiers:["Alt"],key:"I"}]); await app.hotkeyManager.save(); await E.sleep(1000); return 1`,
  );
  const second = await notices();
  const kept = await ev(`return app.hotkeyManager.getHotkeys("editor:toggle-bold")`);
  await ev(`await E.open("tab","abc"); E.editor.setSelection({line:0,ch:0},{line:0,ch:3}); return 1`);
  await c.key("n", { alt: true });
  await sleep(800);
  const ran = await check();
  const text = await ev(`return E.text()`);
  const warn = first.filter(n => /Alt\+N/.test(n) && /Toggle bold/.test(n) && /Settings → Hotkeys/.test(n));
  return [
    warn.length === 1 &&
      !second.some(n => /Toggle bold/.test(n)) &&
      eq(kept, [{ modifiers: ["Alt"], key: "N" }]) &&
      !!ran &&
      text === "abc",
    { first, second, kept, ran, text },
  ];
};
const clearClash = () =>
  ev(
    `app.hotkeyManager.removeHotkeys("editor:toggle-bold"); app.hotkeyManager.removeHotkeys("editor:toggle-italics"); await app.hotkeyManager.save(); return 1`,
  );
T(
  "D10",
  "Another command given Alt+N: a warning names it once per session; its hotkey stays; Alt+N still runs the enforced command (Templater's simulated)",
  async () => {
    // Templater's command stands in: a clash needs the enforced command to exist
    await ev(
      `window.__edRuns=0; app.commands.addCommand({id:${JSON.stringify(TEMPLATER_NEW)}, name:"Templater: Create new note from template", callback:()=>{window.__edRuns++;}}); return 1`,
    );
    try {
      return await altNClash(() => ev(`return window.__edRuns === 1`));
    } finally {
      await ev(`app.commands.removeCommand(${JSON.stringify(TEMPLATER_NEW)}); return 1`);
      await clearClash();
    }
  },
  { unless: TEMPLATER },
);
T(
  "D10t",
  "Another command given Alt+N, with Templater: one warning; Alt+N still opens Templater's picker",
  async () => {
    try {
      return await altNClash(async () => {
        const m = await modal(2500);
        if (m) await c.key("Escape");
        return m;
      });
    } finally {
      await clearClash();
    }
  },
  { needs: TEMPLATER },
);
T("D10b", "A clash already in hotkeys.json is warned about at load (Ctrl+[ on another command)", async () => {
  await clearNotices();
  const r = await ev(
    `await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)}); app.hotkeyManager.setHotkeys("editor:toggle-italics",[{modifiers:["Ctrl"],key:"["}]); await app.hotkeyManager.save(); await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); await E.sleep(1500); const kept=app.hotkeyManager.getHotkeys("editor:toggle-italics"); app.hotkeyManager.removeHotkeys("editor:toggle-italics"); await app.hotkeyManager.save(); return kept`,
  );
  const n = await notices();
  return [
    n.some(x => /Ctrl\+\[/.test(x) && /Navigate back/.test(x) && /Toggle italic/i.test(x)) &&
      eq(r, [{ modifiers: ["Ctrl"], key: "[" }]),
    { notices: n, kept: r },
  ];
});
// ----- E: link suggest in the editor -----
for (const s of ["tab", "canvas-text", "canvas-file", "lanes"]) {
  T(
    `E1-${s}`,
    `[[ pick with Enter inserts [[path]] (${s})`,
    async () => {
      const t = await linkPick(s, [PICK_QUERY, { k: "Enter" }]);
      return [t === `see [[${PICK_LINK}]]`, t];
    },
    { needs: SURFACE_NEEDS[s] },
  );
  if (s === "lanes") continue; // one lanes-card smoke test per feature
  T(`E2-${s}`, `[[ pick with Tab inserts [[path]] (${s})`, async () => {
    const t = await linkPick(s, [PICK_QUERY, { k: "Tab" }]);
    return [t === `see [[${PICK_LINK}]]`, t];
  });
  T(`E3-${s}`, `[[ note, then # and a heading: [[path#Heading]] (${s})`, async () => {
    const t = await linkPick(s, ["ed-target", hash, "Goa", { k: "Enter" }]);
    return [t === "see [[_test/ed-target#Goals]]", t];
  });
}
T("E4", "[[ note, then ^ and a block: [[path#^id]]", async () => {
  const t = await linkPick("tab", ["ed-target", caret, "second", { k: "Enter" }]);
  return [t === "see [[_test/ed-target#^abc]]", t];
});
T("E5", "Picking one of the note's aliases keeps it ([[path|alias]])", async () => {
  const t = await linkPick("tab", ["Edalias", { k: "Enter" }]);
  return [t === "see [[_test/ed-n/Ed person|Edalias]]", t];
});
T("E6", "A heading typed after the note name gets the full path", async () => {
  const t = await linkPick("tab", ["ed-target#Goa", { k: "Enter" }]);
  return [t === "see [[_test/ed-target#Goals]]", t];
});
T("E7", "Relative and shortest link formats (the vault setup off): only the alias goes", async () => {
  await ev(
    `${P}.settings.forceRootPaths=false; ${P}.settings.setupEnabled=false; await ${P}.saveSettings(); app.vault.setConfig("newLinkFormat","relative"); return 1`,
  );
  const rel = await linkPick("tab", [PICK_QUERY, { k: "Enter" }]);
  const relHead = await linkPick("tab", ["ed-target#Goa", { k: "Enter" }]);
  await ev(`app.vault.setConfig("newLinkFormat","shortest"); return 1`);
  const short = await linkPick("tab", [PICK_QUERY, { k: "Enter" }]);
  await ev(
    `${P}.settings.forceRootPaths=true; ${P}.settings.setupEnabled=true; await ${P}.saveSettings(); await E.sleep(500); return 1`,
  );
  // the setup on again applies nothing by itself: the file's link format comes back with a reload
  await reload();
  return [
    rel === "see [[../ed-z/Ed pick target]]" &&
      relHead === "see [[ed-target#Goals]]" &&
      short === "see [[Ed pick target]]",
    { rel, relHead, short },
  ];
});
T("E9", "Insert without alias off: Obsidian's [[path|name]] stays", async () => {
  await setPlugin("stripAlias", false);
  const t = await linkPick("tab", [PICK_QUERY, { k: "Enter" }]);
  await setPlugin("stripAlias", true);
  return [t === `see [[${PICK_LINK}|Ed pick target]]`, t];
});
T("E10", "Retargeting [[old|my words]] keeps my words", async () => {
  await ev(`await E.open("tab", "see [[old|my words]]"); E.editor.setSelection({line:0,ch:6},{line:0,ch:9}); return 1`);
  await c.type(PICK_QUERY);
  await sleep(800);
  await c.key("Enter");
  await sleep(400);
  const t = await ev(`return E.text()`);
  return [t === `see [[${PICK_LINK}|my words]]`, t];
});
T("E11", "Shift+Enter (keep the typed text) is untouched", async () => {
  const t = await linkPick("tab", [PICK_QUERY, { k: "Enter", m: { shift: true } }]);
  return [t === `see [[${PICK_QUERY}]]`, t];
});
T("E12", "Clicking a suggestion with the mouse inserts [[path]]", async () => {
  const t = await linkPick("tab", [
    PICK_QUERY,
    async () => {
      const r = await ev(
        `const el=document.querySelector(".suggestion-container .suggestion-item.is-selected") || document.querySelector(".suggestion-container .suggestion-item"); const b=el.getBoundingClientRect(); return {x:b.x+b.width/2, y:b.y+b.height/2}`,
      );
      await c.click(r.x, r.y);
    },
  ]);
  return [t === `see [[${PICK_LINK}]]`, t];
});
T("E15", "An ![[ embed pick inserts ![[path]]", async () => {
  const t = await linkPick("tab", [PICK_QUERY, { k: "Enter" }], "see !");
  return [t === `see ![[${PICK_LINK}]]`, t];
});
T(
  "E16",
  "In a table, a pick in a Live Preview cell and in a source-mode row gives [[path]] (no alias, no stray \\)",
  async () => {
    const TABLE = "| a | b |\n| --- | --- |\n| x | y |\n";
    const out = {};
    for (const source of [false, true]) {
      await ev(
        `await E.open("tab", ""); await E.view.setState({...E.view.getState(), mode:"source", source:${source}}, {history:false}); await E.sleep(400); E.editor.setValue(${JSON.stringify(TABLE)}); await E.sleep(300); E.editor.focus(); E.editor.setCursor(2,4); await E.sleep(200); return 1`,
      );
      await c.type(`[[${PICK_QUERY}`);
      await sleep(800);
      await c.key("Enter");
      await sleep(600);
      out[source ? "source" : "live"] = (await ev(`return E.editor.getValue()`)).split("\n")[2];
      await c.key("Escape");
    }
    const ok = l => typeof l === "string" && l.includes(`[[${PICK_LINK}]]`) && !l.includes("\\");
    return [ok(out.live) && ok(out.source), out];
  },
);
T(
  "E17",
  "Another plugin's suggester that inserts [[path|name]] keeps its alias: only Obsidian's [[ suggester is changed",
  async () => {
    await ev(
      `const core=app.workspace.editorSuggest.suggests.find(s=>s.suggestManager); const Base=Object.getPrototypeOf(Object.getPrototypeOf(core)).constructor; class Other extends Base { onTrigger(cursor, editor){ const m=/@@(\\w*)$/.exec(editor.getLine(cursor.line).slice(0,cursor.ch)); return m? {start:{line:cursor.line, ch:cursor.ch-m[1].length}, end:cursor, query:m[1]} : null; } getSuggestions(){ return [{file: app.vault.getAbstractFileByPath(${JSON.stringify(PATHS.pick)}), type:"file"}]; } renderSuggestion(v, el){ el.setText(v.file.basename); } selectSuggestion(v){ const x=this.context; x.editor.replaceRange("[["+v.file.path.slice(0,-3)+"|"+v.file.basename+"]]", {line:x.start.line, ch:x.start.ch-2}, x.end); } } E.other=new Other(app); app.workspace.editorSuggest.addSuggest(E.other); return 1`,
    );
    try {
      // Editor Defaults patches when it loads: load it again with the other suggester there
      await restorePlugin();
      await ev(`return await E.open("tab", "see ")`);
      await c.type("@@x");
      await sleep(700);
      const open = await ev(`return app.workspace.editorSuggest.currentSuggest === E.other`);
      await c.key("Enter");
      await sleep(400);
      const t = await ev(`return E.text()`);
      const own = await ev(
        `return {other: Object.hasOwn(E.other,"selectSuggestion"), core: Object.hasOwn(app.workspace.editorSuggest.suggests.find(s=>s.suggestManager),"selectSuggestion")}`,
      );
      return [open && t === `see [[${PICK_LINK}|Ed pick target]]` && !own.other && own.core, { open, t, own }];
    } finally {
      await ev(`app.workspace.editorSuggest.removeSuggest(E.other); E.other=null; return 1`);
    }
  },
);
// ----- E: properties -----
for (const s of ["tab", "canvas-file", "lanes"])
  for (const key of ["ed_src", "ed_org"]) {
    if (s === "lanes" && key === "ed_org") continue; // one lanes-card smoke test
    T(
      `E13-${s}-${key === "ed_src" ? "src" : "org"}`,
      `Property ${key === "ed_src" ? "text" : "list"} field: [[ pick with Enter, then # and a heading (${s})`,
      async () => {
        const a = await propPick(s, key, [PICK_QUERY, { k: "Enter" }]);
        const b = await propPick(s, key, ["ed-target", hash, "Goa", { k: "Enter" }]);
        const wantA = key === "ed_src" ? `ed_src: "[[${PICK_LINK}]]"` : `ed_org:\n  - "[[${PICK_LINK}]]"`;
        const wantB =
          key === "ed_src" ? 'ed_src: "[[_test/ed-target#Goals]]"' : 'ed_org:\n  - "[[_test/ed-target#Goals]]"';
        return [a.includes(wantA) && b.includes(wantB), { a, b }];
      },
      { needs: SURFACE_NEEDS[s] },
    );
  }
T("E14", "Property field: Tab pick, and the alias kept with Insert without alias off", async () => {
  const a = await propPick("tab", "ed_src", [PICK_QUERY, { k: "Tab" }]);
  await setPlugin("stripAlias", false);
  const b = await propPick("tab", "ed_src", [PICK_QUERY, { k: "Enter" }]);
  await setPlugin("stripAlias", true);
  return [
    a.includes(`ed_src: "[[${PICK_LINK}]]"`) && b.includes(`ed_src: "[[${PICK_LINK}|Ed pick target]]"`),
    { a, b },
  ];
});

// ----- F: dates -----
for (const s of ["tab", "canvas-file", "lanes"])
  T(
    `F1-${s}`,
    `Date and date & time fields are ISO text with seconds and a calendar button (${s})`,
    async () => {
      await ev(`return await E.open(${JSON.stringify(s)}, ${JSON.stringify(DATE_NOTE)})`);
      await sleep(900);
      const r = await ev(
        `const g=k=>{const e=[...E.cm.dom.ownerDocument.querySelectorAll('.metadata-property[data-property-key="'+k+'"] .metadata-property-value > input:first-child')].filter(e=>e.isConnected && (E.surface.startsWith("canvas") || E.view.containerEl.contains(e)))[0]; return e? {type:e.type, value:e.value, ph:e.placeholder, btn: !!e.parentElement.querySelector(".iso-date-picker[role=button][tabindex='0']"), host: getComputedStyle(e.parentElement).position} : null}; return {created:g("ed_created"), due:g("ed_due")}`,
      );
      const pass =
        r.created?.type === "text" &&
        r.created.value === "2026-09-10 09:30:00" &&
        r.created.ph === "YYYY-MM-DD HH:mm:ss" &&
        r.created.btn &&
        r.created.host === "relative" &&
        r.due?.type === "text" &&
        r.due.value === "2026-11-06" &&
        r.due.btn;
      return [pass, r];
    },
    { needs: SURFACE_NEEDS[s] },
  );
T("F1-bases", "Bases table cells for date and date & time are ISO text", async () => {
  await openBase();
  const r = await ev(`return ${baseCells()}`);
  return [eq(r, ["text:2026-09-10 09:30:00", "text:2026-11-06"]), r];
});
T("F1-sidebar", "The File properties side view uses the same ISO fields", async () => {
  const r = await ev(
    `await E.open("tab", ${JSON.stringify(DATE_NOTE)}); await E.sleep(400); app.commands.executeCommandById("properties:open-local"); await E.sleep(1200); const l=app.workspace.getLeavesOfType("file-properties")[0]; if(!l) return "no view"; return [...l.view.containerEl.querySelectorAll('.metadata-property[data-property-key="ed_created"] .metadata-property-value > input:first-child, .metadata-property[data-property-key="ed_due"] .metadata-property-value > input:first-child')].map(i=>i.type+":"+i.value)`,
  );
  return [eq(r, ["text:2026-09-10 09:30:00", "text:2026-11-06"]), r];
});
for (const s of ["tab", "canvas-file"])
  T(
    `F3-${s}`,
    `Typing dates: ISO saved, others outlined and not saved, Escape restores, empty clears, the field shows what is stored (${s})`,
    async () => {
      await ev(`return await E.open(${JSON.stringify(s)}, ${JSON.stringify(DATE_NOTE)})`);
      await sleep(900);
      const steps = [];
      steps.push(["bad date", await dateType(s, "ed_due", "06/11/2026")]);
      steps.push(["good date", await dateType(s, "ed_due", "2026-11-07")]);
      steps.push(["escape", await dateType(s, "ed_due", "2026-12-01", "Escape")]);
      steps.push(["dt no secs", await dateType(s, "ed_created", "2026-11-07 10:00")]);
      steps.push(["dt with T", await dateType(s, "ed_created", "2026-11-07T11:00:15")]);
      steps.push(["dt bad", await dateType(s, "ed_created", "7 Nov 2026")]);
      steps.push(["clear", await dateType(s, "ed_due", "")]);
      const [bad, good, esc, dt1, dt2, dtbad, clr] = steps.map(x => x[1]);
      const reverted = (x, shown) =>
        x.shown === shown &&
        x.after.invalid !== "true" &&
        !x.after.outline &&
        x.notices.some(n => /isn't a valid date/.test(n) && n.includes(`"${shown}"`));
      const pass =
        bad.st.invalid === "true" &&
        /text-error/.test(bad.st.outline) &&
        bad.fm.includes("ed_due: 2026-11-06") &&
        reverted(bad, "2026-11-06") &&
        good.fm.includes("ed_due: 2026-11-07") &&
        good.shown === "2026-11-07" &&
        esc.fm.includes("ed_due: 2026-11-07") &&
        esc.shown === "2026-11-07" &&
        dt1.fm.includes("ed_created: 2026-11-07T10:00:00") &&
        dt1.shown === "2026-11-07 10:00:00" &&
        dt2.fm.includes("ed_created: 2026-11-07T11:00:15") &&
        dt2.shown === "2026-11-07 11:00:15" &&
        dtbad.st.invalid === "true" &&
        dtbad.fm.includes("ed_created: 2026-11-07T11:00:15") &&
        reverted(dtbad, "2026-11-07 11:00:15") &&
        good.notices.length === 0 &&
        dt1.notices.length === 0 &&
        /ed_due:\s*$/m.test(clr.fm) &&
        clr.shown === "";
      return [
        pass,
        Object.fromEntries(
          steps.map(([k, v]) => [
            k,
            {
              shown: v.shown,
              typingInvalid: v.st.invalid,
              after: v.after,
              notices: v.notices,
              fm: v.fm.replace(/\n/g, " | "),
            },
          ]),
        ),
      ];
    },
  );
T("F8", "The calendar picker writes ISO (a time without seconds gets :00); Enter on the button opens it", async () => {
  await ev(`return await E.open("tab", ${JSON.stringify(DATE_NOTE)})`);
  await sleep(800);
  const r = await ev(
    `const el=${dateField("ed_created")}; const p=el.parentElement.querySelector(".iso-date-hidden-picker"); let opened=0; p.showPicker=()=>{opened++}; const b=el.parentElement.querySelector(".iso-date-picker"); b.focus(); b.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true})); const pv=p.value; p.value="2026-01-02T03:04"; p.dispatchEvent(new Event("change")); await E.sleep(1200); const d=${dateField("ed_due")}; const pd=d.parentElement.querySelector(".iso-date-hidden-picker"); pd.value="2026-03-04"; pd.dispatchEvent(new Event("change")); await E.sleep(1200); return {opened, pickerGot: pv, created: ${dateField("ed_created")}.value, fm: (await app.vault.read(app.vault.getAbstractFileByPath(${JSON.stringify(PATHS.tab)}))).split("---")[1].trim()}`,
  );
  return [
    r.opened === 1 &&
      /^2026-09-10T09:30(:00)?$/.test(r.pickerGot) &&
      r.created === "2026-01-02 03:04:00" &&
      r.fm === "ed_created: 2026-01-02T03:04:00\ned_due: 2026-03-04",
    r,
  ];
});
T("F10", "Turning Dates in properties off / on redraws open notes and Bases tabs at once", async () => {
  await openBase();
  await ev(`await E.open("tab", ${JSON.stringify(DATE_NOTE)}); await E.sleep(600); return 1`);
  const look = () =>
    ev(
      `const n=${dateField("ed_created")}?.type; const b=[...E.baseLeaf.view.containerEl.querySelectorAll(".bases-td[data-property='note.ed_created'] input:first-child")].map(i=>i.type).join(","); return n+"/"+b`,
    );
  await ev(`app.workspace.setActiveLeaf(E.baseLeaf,{focus:true}); return 1`);
  await setPlugin("isoDates", false);
  await sleep(1500);
  const off = await look();
  await setPlugin("isoDates", true);
  await sleep(1500);
  const on = await look();
  return [off === "datetime-local/datetime-local" && on === "text/text", { off, on }];
});
T(
  "F10-lanes",
  "Turning Dates in properties off / on redraws a lanes card's date fields at once",
  async () => {
    await ev(`return await E.open("lanes", ${JSON.stringify(DATE_NOTE)})`);
    await sleep(900);
    const look = () => ev(`return ${dateField("ed_created")}?.type ?? null`);
    const before = await look();
    await setPlugin("isoDates", false);
    await sleep(1500);
    const off = await look();
    await setPlugin("isoDates", true);
    await sleep(1500);
    const on = await look();
    return [before === "text" && off === "datetime-local" && on === "text", { before, off, on }];
  },
  { needs: LANES },
);

// ----- S: the vault setup -----
const SYNCED = "editor-defaults-archit:settings-file-synced";
/** The reload dialog's text, once it's open (or null after `ms`). */
const setupDialog = (ms = 5000) =>
  waitFor(
    `const m=[...document.querySelectorAll(".modal")].find(m=>/Reload the settings file/.test(m.innerText)); return m? m.innerText : null`,
    ms,
  );
const dialogButton = text => ev(`return E.answerReload(${JSON.stringify(text)})`);
const HIDER = "obsidian-hider";
/** Hider's entry, put in front of the plugins section's first entry. */
const hiderEntry = (extra = "") =>
  `  ${HIDER}:\n    source: community\n${extra}    settings:\n      hideStatus: true\n`;
/** The suite's file with `entry` at the start of plugins: (text the page code puts in). */
const withPlugin = entry => `t=>t.replace("\\nplugins:\\n", "\\nplugins:\\n"+${JSON.stringify(entry)})`;
/** The file with Hider's entry, reloaded (Hider is installed already; the runner puts the suite's file back after each case). */
const withHider = async () => {
  if (!(await inFile("plugins", HIDER))) await editFile(withPlugin(hiderEntry()), 1500);
  await reload("Apply the settings only");
};
const pluginState = id =>
  ev(
    `return {installed: !!app.plugins.manifests[${JSON.stringify(id)}], enabled: app.plugins.enabledPlugins.has(${JSON.stringify(id)}), loaded: !!app.plugins.plugins[${JSON.stringify(id)}]}`,
  );

T(
  "S1",
  "This plugin's own setting turned off in its tab goes into its entry; on again (its default) is taken out",
  async () => {
    await settingsTab(PLUGIN_ID);
    const click = () =>
      ev(`${settingItem("Insert [[path]] without alias")}.querySelector(".checkbox-container").click(); return 1`);
    await click();
    await sleep(1800);
    const off = { s: await ev(`return ${P}.settings.stripAlias`), entry: await inFile("plugins", PLUGIN_ID) };
    await click();
    await sleep(1800);
    const on = { s: await ev(`return ${P}.settings.stripAlias`), entry: await inFile("plugins", PLUGIN_ID) };
    await closeSettings();
    await resetNote();
    return [
      off.s === false &&
        eq(off.entry, { source: "github:archit90/obsidian-editor-defaults-archit", settings: { stripAlias: false } }) &&
        on.s === true &&
        eq(on.entry, { source: "github:archit90/obsidian-editor-defaults-archit" }),
      { off, on },
    ];
  },
);
T("S2", "A property type set from a note goes into the file (a new entry); unset, it's taken out", async () => {
  await ev(`await app.metadataTypeManager.setType("ed_kind","number"); await E.sleep(1800); await E.idle(); return 1`);
  const set = await inFile("obsidian", "property-types");
  await ev(`await app.metadataTypeManager.unsetType("ed_kind"); await E.sleep(1800); await E.idle(); return 1`);
  const unset = await inFile("obsidian", "property-types");
  await resetNote();
  return [set?.ed_kind === "number" && !!unset && !("ed_kind" in unset), { set, unset }];
});
T(
  "S3",
  "An entry with a wrong value: a notice names its line; Reload applies the other entries; the vault's changes still go into the file",
  async () => {
    await clearNotices();
    await editFile(
      `t=>t.replace("trashOption: local","trashOption: system").replace("\\nplugins:\\n","\\nplugins:\\n  ed-broken: { state: gone }\\n")`,
    );
    await reload();
    const r = {
      trash: (await cfg()).trash,
      notices: await notices(),
      errors: await ev(`return ${P}.setup.status.errors.map(e=>e.at.line+" "+e.at.name+": "+e.message)`),
    };
    await ev(`app.vault.setConfig("attachmentFolderPath","ed-s3"); await E.sleep(1200); await E.idle(); return 1`);
    r.captured = await inFile("obsidian", "app", "attachmentFolderPath");
    r.kept = await inFile("plugins", "ed-broken");
    await resetNote();
    return [
      r.trash === "system" &&
        r.errors.length === 1 &&
        /plugins\.ed-broken: state:/.test(r.errors[0]) &&
        r.notices.some(n => /line \d+ \(plugins\.ed-broken\)/.test(n) && /isn't used/.test(n)) &&
        r.captured === "ed-s3" &&
        eq(r.kept, { state: "gone" }),
      r,
    ];
  },
);
T(
  "S3y",
  "A YAML error: Reload says so and applies nothing; the vault's changes aren't written into it; fixed, Reload works again",
  async () => {
    await clearNotices();
    await editFile(`t=>t.replace("trashOption: local","trashOption: system")+"\\nplugins: [x\\n"`);
    await reload();
    const r = { trash: (await cfg()).trash, notices: await notices() };
    await ev(`app.vault.setConfig("attachmentFolderPath","ed-s3y"); await E.sleep(1200); await E.idle(); return 1`);
    r.sameText = /plugins: \[x\n$/.test(await noteText()) && !(await noteText()).includes("ed-s3y");
    r.notices = await notices();
    await editFile(`t=>t.replace("\\nplugins: [x\\n","")`);
    await reload();
    r.fixed = (await cfg()).trash;
    await resetNote();
    return [
      r.trash === "local" &&
        r.notices.some(n => /can't apply/.test(n) && /YAML/.test(n)) &&
        r.notices.some(n => /can't write the vault's changes/.test(n)) &&
        r.sameText &&
        r.fixed === "system",
      r,
    ];
  },
);
T("S4", "A plugin entry with only: mobile isn't applied on desktop", async () => {
  await editFile(
    `t=>t.replace("    source: github:archit90/obsidian-editor-defaults-archit\\n","    source: github:archit90/obsidian-editor-defaults-archit\\n    only: mobile\\n    settings: { stripAlias: false }\\n")`,
  );
  await reload();
  const r = {
    strip: await ev(`return ${P}.settings.stripAlias`),
    diff: await ev(`return (await ${P}.setup.plan()).differences`),
  };
  await resetNote();
  return [r.strip === true && r.diff.length === 0, r];
});
T(
  "S5",
  "An entry for a core plugin's config file (canvas.json) is written to the file and to core Canvas",
  async () => {
    const before = await ev(
      `const fs=require("fs"), f=app.vault.adapter.basePath+"/.obsidian/canvas.json"; return fs.existsSync(f)? fs.readFileSync(f,"utf8") : null`,
    );
    await editFile(
      `t=>t.replace("\\nplugins:\\n","\\n  canvas:\\n    newFileLocation: folder\\n    newFileFolderPath: _test/ed-c\\nplugins:\\n")`,
    );
    await reload();
    const r = await ev(
      `const a=JSON.parse(require("fs").readFileSync(app.vault.adapter.basePath+"/.obsidian/canvas.json","utf8")); return {file:[a.newFileLocation,a.newFileFolderPath], live: app.internalPlugins.plugins.canvas.instance.options?.newFileFolderPath}`,
    );
    await resetNote();
    await ev(
      `const fs=require("fs"), f=app.vault.adapter.basePath+"/.obsidian/canvas.json"; const b=${JSON.stringify(before)}; if (b===null) fs.rmSync(f,{force:true}); else fs.writeFileSync(f,b); await app.internalPlugins.plugins.canvas.instance.onExternalSettingsChange?.(); await E.sleep(800); await E.idle(); return 1`,
    );
    return [eq(r.file, ["folder", "_test/ed-c"]) && r.live === "_test/ed-c", r];
  },
);
T(
  "S6",
  "No settings file: the plugin's default is made; nothing is applied; a notice offers Reload from file",
  async () => {
    const other = "ed-boot-settings.yml"; // at the vault root, as the default file is
    const before = await cfg();
    await clearNotices();
    await ev(
      `const ed=${P}; ed.settings.settingsFile=${JSON.stringify(other)}; await ed.saveSettings(); await E.sleep(1200); await E.idle(); return 1`,
    );
    const shown = (await notices()).filter(n => /made ed-boot-settings\.yml from its default/.test(n));
    const st = await status();
    const r = await ev(
      `const f=app.vault.getAbstractFileByPath(${JSON.stringify(other)}); const text=f? await app.vault.read(f) : ""; if (f) await app.vault.delete(f); return {templater: text.includes("\\n  templater-obsidian:\\n"), snippets: text.includes("\\n  snippets:\\n")}`,
    );
    const after = await cfg();
    await resetNote();
    return [
      r.templater &&
        r.snippets &&
        shown.length === 1 &&
        st.outside &&
        st.install.length > 0 &&
        after.trash === before.trash &&
        after.link === before.link,
      { shown, outside: st.outside, install: st.install.length, ...r },
    ];
  },
);
/** A new device: nothing applied here yet (no mark), the vault drifted (trash: none) while the plugin was off. */
const newDevice = async () => {
  await clearNotices();
  await restartPlugin(
    `app.vault.setConfig("trashOption","none"); app.saveLocalStorage(${JSON.stringify(SYNCED)}, null)`,
  );
  return { trash: (await cfg()).trash, status: await status(), notices: await notices() };
};
T(
  "S7",
  "A new device: the file waits; a notice says it isn't applied here yet; Update file from vault takes the vault's values",
  async () => {
    const r = await newDevice();
    const shown = r.notices.filter(n => /weren't applied to this vault yet/.test(n));
    await ev(`await ${P}.setup.updateFileFromVault(); await E.sleep(800); return 1`);
    const after = {
      trash: (await cfg()).trash,
      file: await inFile("obsidian", "app", "trashOption"),
      status: await status(),
      marked: await ev(`return !!app.loadLocalStorage(${JSON.stringify(SYNCED)})`),
    };
    await resetNote();
    return [
      r.trash === "none" &&
        r.status.outside &&
        shown.length === 1 &&
        after.trash === "none" &&
        after.file === "none" &&
        !after.status.outside &&
        after.marked,
      { trash: r.trash, outside: r.status.outside, shown, after: { ...after, status: after.status.outside } },
    ];
  },
);
T("S8", "A new device: Reload from file applies the file, and this device counts as set up", async () => {
  const r = await newDevice();
  await reload();
  const after = {
    trash: (await cfg()).trash,
    status: await status(),
    marked: await ev(`return !!app.loadLocalStorage(${JSON.stringify(SYNCED)})`),
  };
  return [
    r.status.outside && after.trash === "local" && !after.status.outside && after.marked,
    { before: r.trash, after: after.trash, outside: after.status.outside, marked: after.marked },
  ];
});
T(
  "S9",
  "Update file from vault writes the whole vault: a hotkey, a property type and an installed plugin the file doesn't list",
  async () => {
    // with the plugin off, so the changes are only in the vault
    await restartPlugin(
      `app.hotkeyManager.setHotkeys("editor:toggle-italics",[{modifiers:["Alt"],key:"I"}]); await app.hotkeyManager.save(); await app.metadataTypeManager.setType("ed_s9","number")`,
    );
    await ev(`await ${P}.setup.updateFileFromVault(); await E.sleep(800); return 1`);
    const y = await fileYaml();
    const installed = await ev(
      `return Object.keys(app.plugins.manifests).filter(id => id !== ${JSON.stringify(PLUGIN_ID)})`,
    );
    await ev(
      `app.hotkeyManager.removeHotkeys("editor:toggle-italics"); await app.hotkeyManager.save(); await app.metadataTypeManager.unsetType("ed_s9"); await E.sleep(1200); return 1`,
    );
    await resetNote();
    return [
      eq(at(y, ["obsidian", "hotkeys", "editor:toggle-italics"]), ["Alt+I"]) &&
        at(y, ["obsidian", "property-types", "ed_s9"]) === "number" &&
        at(y, ["obsidian", "app", "trashOption"]) === D.config.trashOption &&
        installed.every(id => at(y, ["plugins", id, "source"])) &&
        (await noteText()) === SETTINGS_TEXT,
      { hotkeys: at(y, ["obsidian", "hotkeys"]), plugins: Object.keys(at(y, ["plugins"]) ?? {}), installed },
    ];
  },
);
const SNIP = "ed-snip";
const SNIP_CSS = ".ed-snip-test { color: rgb(1, 2, 3); }\n";
const snipState = () =>
  ev(
    `const f=app.vault.configDir+"/snippets/${SNIP}.css"; return {file: await app.vault.adapter.exists(f)? await app.vault.adapter.read(f) : null, on: app.customCss.enabledSnippets.has(${JSON.stringify(SNIP)}), loaded: [...document.head.querySelectorAll("style")].some(s=>s.textContent.includes(".ed-snip-test"))}`,
  );
const dropSnip = () =>
  ev(
    `app.customCss.setCssEnabledStatus(${JSON.stringify(SNIP)}, false); const f=app.vault.configDir+"/snippets/${SNIP}.css"; if (await app.vault.adapter.exists(f)) await app.vault.adapter.remove(f); await E.sleep(1500); await E.idle(); return 1`,
  );
T(
  "S18",
  "A CSS snippet added and turned on (Settings → Appearance) goes into the file with its CSS; turned off, then deleted, it follows",
  async () => {
    await dropSnip();
    await resetNote();
    await ev(
      `const d=app.vault.configDir+"/snippets"; if (!(await app.vault.adapter.exists(d))) await app.vault.adapter.mkdir(d); await app.vault.adapter.write(d+"/${SNIP}.css", ${JSON.stringify(SNIP_CSS)}); await E.sleep(1500); await app.customCss.readSnippets(true); app.customCss.setCssEnabledStatus(${JSON.stringify(SNIP)}, true); await E.sleep(1500); await E.idle(); return 1`,
    );
    const on = { entry: await inFile("obsidian", "snippets", SNIP), text: await noteText(), state: await snipState() };
    await ev(
      `app.customCss.setCssEnabledStatus(${JSON.stringify(SNIP)}, false); await E.sleep(1500); await E.idle(); return 1`,
    );
    const off = await inFile("obsidian", "snippets", SNIP);
    await dropSnip();
    const gone = await inFile("obsidian", "snippets");
    await resetNote();
    return [
      eq(on.entry, { enabled: true, css: SNIP_CSS }) &&
        on.text.includes(`  snippets:\n    ${SNIP}:\n      enabled: true\n      css: |\n        .ed-snip-test`) &&
        on.state.loaded &&
        eq(off, { enabled: false, css: SNIP_CSS }) &&
        !(gone && SNIP in gone),
      { on: on.entry, loaded: on.state.loaded, off, gone },
    ];
  },
);
T(
  "S19",
  "A CSS snippet in the file (an outside edit) is written to snippets/ and turned on by Reload: its CSS is in effect",
  async () => {
    await dropSnip();
    await resetNote();
    const entry = `  snippets:\n    ${SNIP}:\n      enabled: true\n      css: |\n        ${SNIP_CSS}`;
    await editFile(`t=>t.replace("\\nplugins:\\n", ${JSON.stringify(entry)}+"\\nplugins:\\n")`);
    const before = await snipState();
    await reload();
    await sleep(800);
    const after = await snipState();
    const color = await ev(
      `const el=document.body.createDiv({cls:"ed-snip-test"}); const c=getComputedStyle(el).color; el.remove(); return c`,
    );
    await dropSnip();
    await resetNote();
    return [
      before.file === null &&
        !before.on &&
        after.file === SNIP_CSS &&
        after.on &&
        after.loaded &&
        color === "rgb(1, 2, 3)",
      { before, after, color },
    ];
  },
);
T(
  "S20",
  "An outside edit, then a change in Settings: the change goes into the file beside the edit; the edit still waits for Reload",
  async () => {
    await clearNotices();
    await editFile(`t=>t.replace("trashOption: local","trashOption: system")`);
    const r = await fileSetting("New link format", "relative");
    const waiting = { trash: (await cfg()).trash, status: await status() };
    await reload();
    const after = { trash: (await cfg()).trash, link: (await cfg()).link };
    await resetNote();
    return [
      r.app?.newLinkFormat === "relative" &&
        r.app?.trashOption === "system" &&
        waiting.trash === "local" &&
        waiting.status.outside &&
        after.trash === "system" &&
        after.link === "relative",
      { app: r.app, waiting: waiting.trash, outside: waiting.status.outside, after },
    ];
  },
);
T(
  "S21",
  "The file changed while the plugin was off (as while Obsidian was closed): at load it waits, with a notice; Reload applies it",
  async () => {
    await clearNotices();
    await restartPlugin(
      `const f=app.vault.getAbstractFileByPath(${SF}); await app.vault.process(f, t=>t.replace("trashOption: local","trashOption: system"))`,
    );
    const r = {
      trash: (await cfg()).trash,
      status: await status(),
      shown: (await notices()).filter(n => /weren't applied to this vault yet/.test(n)),
    };
    await reload();
    r.after = (await cfg()).trash;
    await resetNote();
    return [r.trash === "local" && r.status.outside && r.shown.length === 1 && r.after === "system", r];
  },
);
T(
  "S10",
  "A plugin in the file that isn't installed: Reload asks once, then installs it from its release, with the file's settings, enabled",
  async () => {
    await ev(
      `if (app.plugins.manifests[${JSON.stringify(HIDER)}]) await app.plugins.uninstallPlugin(${JSON.stringify(HIDER)}); await E.sleep(1500); await E.idle(); return 1`,
    );
    await editFile(withPlugin(hiderEntry()), 1500);
    await reloadLater();
    const dialog = await setupDialog(8000);
    if (dialog) await dialogButton("Apply and install");
    await waitFor(`return !!app.plugins.plugins[${JSON.stringify(HIDER)}]`, 60000);
    await ev(`await E.sleep(1500); await E.idle(); return 1`);
    const r = {
      dialog,
      state: await pluginState(HIDER),
      data: await ev(
        `const m=app.plugins.manifests[${JSON.stringify(HIDER)}]; return m? JSON.parse(await app.vault.adapter.read(m.dir+"/data.json")) : null`,
      ),
      live: await ev(`return app.plugins.plugins[${JSON.stringify(HIDER)}]?.settings?.hideStatus`),
      defaults: await ev(`return !!${P}.setup.defaultsStore[${JSON.stringify(HIDER)}]`),
      entry: await inFile("plugins", HIDER),
    };
    return [
      /Hider|obsidian-hider/.test(dialog ?? "") &&
        r.state.enabled &&
        r.data?.hideStatus === true &&
        r.live === true &&
        r.defaults &&
        eq(r.entry, { source: "community", settings: { hideStatus: true } }),
      r,
    ];
  },
);
T(
  "S11",
  "Its data.json changed on disk (sync) goes into the file: back at its default, the setting is taken out",
  async () => {
    await withHider();
    await ev(
      `const m=app.plugins.manifests[${JSON.stringify(HIDER)}]; const f=m.dir+"/data.json"; const d=JSON.parse(await app.vault.adapter.read(f)); d.hideStatus=false; let seen=0; const ref=app.vault.on("raw", p=>{ if(p===f) seen++; }); for (let i=0;i<3 && !seen;i++){ require("fs").writeFileSync(app.vault.adapter.basePath+"/"+f, JSON.stringify(d,null,2)); await E.sleep(1500); } app.vault.offref(ref); await E.sleep(1200); await E.idle(); return 1`,
    );
    const r = {
      data: await ev(
        `const m=app.plugins.manifests[${JSON.stringify(HIDER)}]; return JSON.parse(await app.vault.adapter.read(m.dir+"/data.json")).hideStatus`,
      ),
      dflt: await ev(`return ${P}.setup.defaultsStore[${JSON.stringify(HIDER)}]?.settings?.hideStatus`),
      entry: await inFile("plugins", HIDER),
    };
    return [
      r.data === false &&
        (r.dflt === false ? eq(r.entry, { source: "community" }) : r.entry?.settings?.hideStatus === false),
      r,
    ];
  },
  { needs: [HIDER] },
);
T(
  "S12",
  "Turned off in Settings → Community plugins: the file says state: disabled; state: enabled in the file and Reload turn it on",
  async () => {
    await withHider();
    await settingsTab("community-plugins");
    await ev(
      `await app.plugins.disablePluginAndSave(${JSON.stringify(HIDER)}); await E.sleep(1800); await E.idle(); return 1`,
    );
    const off = { state: await pluginState(HIDER), entry: await inFile("plugins", HIDER) };
    await closeSettings();
    await editFile(`t=>t.replace("    state: disabled\\n","")`, 1500);
    await reload();
    const on = await pluginState(HIDER);
    return [!off.state.enabled && off.entry?.state === "disabled" && on.enabled, { off, on }];
  },
  { needs: [HIDER] },
);
T(
  "S13",
  "state: disabled in the file and Reload turn it off; state: uninstalled: Reload asks, then removes it",
  async () => {
    await withHider();
    await editFile(
      `t=>t.replace("  ${HIDER}:\\n    source: community\\n","  ${HIDER}:\\n    source: community\\n    state: disabled\\n")`,
      1500,
    );
    await reload();
    const off = await pluginState(HIDER);
    await editFile(`t=>t.replace("state: disabled","state: uninstalled")`, 1500);
    await reloadLater();
    const dialog = await setupDialog(8000);
    if (dialog) await dialogButton("Apply and remove");
    await ev(`await E.sleep(2500); await E.idle(); return 1`);
    const gone = await pluginState(HIDER);
    const entry = await inFile("plugins", HIDER);
    await resetNote();
    return [
      off.installed &&
        !off.enabled &&
        /Plugins to remove/.test(dialog ?? "") &&
        !gone.installed &&
        entry?.state === "uninstalled",
      { off, dialog, gone, entry },
    ];
  },
  { needs: [HIDER] },
);
T(
  "S14",
  "A github: source is added to BRAT's list",
  async () => {
    const r = await ev(`return ${P}.setup.status && app.plugins.plugins["obsidian42-brat"].settings.pluginList`);
    return [Array.isArray(r) && r.includes("archit90/obsidian-editor-defaults-archit"), r];
  },
  { needs: ["obsidian42-brat"] },
);
const BRAT_ID = "obsidian42-brat";
const HIDER_REPO = "kepano/obsidian-hider";
const hiderGithub = `  ${HIDER}:\n    source: github:${HIDER_REPO}\n`;
/** Hider gone from the vault and from BRAT's list. */
const dropHider = () =>
  ev(
    `if (app.plugins.manifests[${JSON.stringify(HIDER)}]) await app.plugins.uninstallPlugin(${JSON.stringify(HIDER)}); const b=app.plugins.plugins[${JSON.stringify(BRAT_ID)}]; if (b) { b.settings.pluginList=b.settings.pluginList.filter(r=>r!==${JSON.stringify(HIDER_REPO)}); b.settings.pluginSubListFrozenVersion=b.settings.pluginSubListFrozenVersion.filter(e=>e.repo!==${JSON.stringify(HIDER_REPO)}); await b.saveSettings(); } await E.sleep(1200); await E.idle(); return 1`,
  );
/** Counts the plugins Obsidian's own installer installs from now on (window.__edInstalls, ids); `false` undoes it. */
const countInstalls = on =>
  ev(
    on
      ? `const pm=app.plugins; window.__edInstalls=[]; window.__edInstallPlugin=pm.installPlugin; pm.installPlugin=function(repo,version,manifest){ window.__edInstalls.push(manifest.id); return window.__edInstallPlugin.call(this,repo,version,manifest); }; return 1`
      : `if (window.__edInstallPlugin) { app.plugins.installPlugin=window.__edInstallPlugin; delete window.__edInstallPlugin; } return 1`,
  );
const bratLists = () =>
  ev(
    `const s=app.plugins.plugins[${JSON.stringify(BRAT_ID)}]?.settings; return s? {list: s.pluginList, frozen: s.pluginSubListFrozenVersion.find(e=>e.repo===${JSON.stringify(HIDER_REPO)})?.version ?? null} : null`,
  );
T(
  "S15",
  "A github: plugin that isn't installed is installed by BRAT (not by Obsidian's installer) and is on BRAT's list",
  async () => {
    await dropHider();
    await resetNote();
    await countInstalls(true);
    await editFile(withPlugin(hiderGithub), 1500);
    await reloadLater();
    const dialog = await setupDialog(8000);
    if (dialog) await dialogButton("Apply and install");
    await waitFor(`return !!app.plugins.plugins[${JSON.stringify(HIDER)}]`, 90000);
    await ev(`await E.sleep(1500); await E.idle(); return 1`);
    const r = {
      dialog,
      state: await pluginState(HIDER),
      brat: await bratLists(),
      obsidianInstalls: await ev(`return window.__edInstalls`),
    };
    await countInstalls(false);
    await resetNote();
    await dropHider();
    return [
      /kepano\/obsidian-hider/.test(dialog ?? "") &&
        r.state.enabled &&
        r.brat?.list.includes(HIDER_REPO) &&
        r.brat?.frozen === "latest" &&
        r.obsidianInstalls.length === 0,
      r,
    ];
  },
  { needs: [BRAT_ID] },
);
T(
  "S16",
  "A github: plugin in a vault without BRAT: BRAT is installed first, gets an entry in the file, and installs it",
  async () => {
    await dropHider();
    await resetNote();
    await countInstalls(true);
    await editFile(withPlugin(hiderGithub), 1500);
    await reloadLater();
    const dialog = await setupDialog(8000);
    if (dialog) await dialogButton("Apply and install");
    await waitFor(`return !!app.plugins.plugins[${JSON.stringify(HIDER)}]`, 120000);
    await ev(`await E.sleep(2500); await E.idle(); return 1`);
    const r = {
      dialog,
      brat: await pluginState(BRAT_ID),
      hider: await pluginState(HIDER),
      lists: await bratLists(),
      obsidianInstalls: await ev(`return window.__edInstalls`),
      entry: await inFile("plugins", BRAT_ID),
    };
    await countInstalls(false);
    await resetNote();
    await dropHider();
    await ev(`await app.plugins.uninstallPlugin(${JSON.stringify(BRAT_ID)}); await E.sleep(800); return 1`);
    await resetNote();
    return [
      /BRAT \(community plugins; it installs the GitHub plugins\)/.test(dialog ?? "") &&
        r.brat.enabled &&
        r.hider.enabled &&
        r.lists?.list.includes(HIDER_REPO) &&
        r.obsidianInstalls.join() === BRAT_ID &&
        r.entry?.source === "community",
      r,
    ];
  },
  { unless: [BRAT_ID] },
);
T(
  "S17",
  "Community plugins are updated: one behind its latest release is updated and restarted by the scheduled check; not with a version:, not with the setting off",
  async () => {
    await dropHider();
    await resetNote();
    const version = () => ev(`return app.plugins.manifests[${JSON.stringify(HIDER)}]?.version ?? null`);
    const update = () => ev(`return await ${P}.setup.updateCommunity(true)`);
    /** The scheduled check, due now instead of a minute after start. */
    const scheduled = auto => ev(`${P}.settings.autoUpdate=${auto}; ${P}.setup.scheduleUpdate(100); return 1`);
    await ev(`${P}.settings.autoUpdate=false; return 1`);
    await editFile(withPlugin(hiderEntry('    version: "1.6.2"\n')), 1500);
    await reloadLater();
    const dialog = await setupDialog(8000);
    if (dialog) await dialogButton("Apply and install");
    await waitFor(`return !!app.plugins.plugins[${JSON.stringify(HIDER)}]`, 60000);
    await ev(`await E.sleep(1500); await E.idle(); return 1`);
    const pinned = { before: await version(), updated: await update(), after: await version() };
    await editFile(`t=>t.replace('    version: "1.6.2"\\n',"")`, 1500);
    await reload();
    await scheduled(false);
    await sleep(4000);
    const off = await version();
    await scheduled(true);
    await waitFor(`return app.plugins.manifests[${JSON.stringify(HIDER)}]?.version !== "1.6.2"`, 60000);
    await ev(`await E.sleep(1500); await E.idle(); return 1`);
    const r = {
      pinned,
      off,
      auto: await version(),
      state: await pluginState(HIDER),
      live: await ev(`return app.plugins.plugins[${JSON.stringify(HIDER)}]?.settings?.hideStatus`),
      again: await update(),
      timer: await ev(`return ${P}.setup.timers.has("update")`),
      entry: await inFile("plugins", HIDER),
    };
    await resetNote();
    await dropHider();
    return [
      pinned.before === "1.6.2" &&
        pinned.updated.length === 0 &&
        pinned.after === "1.6.2" &&
        off === "1.6.2" &&
        r.auto !== "1.6.2" &&
        r.state.enabled &&
        r.state.loaded &&
        r.live === true &&
        r.again.length === 0 &&
        r.timer &&
        r.entry?.settings?.hideStatus === true,
      r,
    ];
  },
);

// ----- G: settings tab -----
const tabItems = () =>
  ev(
    `return [...app.setting.activeTab.containerEl.querySelectorAll(".setting-item")].map(i=>i.querySelector(".setting-item-name").textContent + (i.querySelector(".checkbox-container.is-enabled")?" [on]":i.querySelector("input[type=text]")?" ["+i.querySelector("input[type=text]").value+"]":i.querySelector(".checkbox-container")?" [off]":"") + (i.querySelector(".setting-item-description")?.textContent ? " — "+i.querySelector(".setting-item-description").textContent.slice(0,90) : "") + (i.querySelectorAll("button").length ? " {"+[...i.querySelectorAll("button")].map(b=>b.textContent+(b.classList.contains("mod-cta")?"*":"")).join("|")+"}" : ""))`,
  );
T(
  "G1",
  "The settings tab: five toggles on, the settings file, and the status with Reload from file / Update file from vault / Open the file",
  async () => {
    await settingsTab(PLUGIN_ID);
    const r = await tabItems();
    await closeSettings();
    return [
      r.filter(x => / \[on\]/.test(x)).length === 5 &&
        r.some(x => x.startsWith("Update community plugins automatically [on]")) &&
        r.some(x => x.startsWith(`Settings file [${SETTINGS_FILE}]`)) &&
        r.some(
          x =>
            /^Status — The vault matches the file\./.test(x) &&
            x.endsWith("{Reload from file|Update file from vault|Open the file}"),
        ),
      r,
    ];
  },
);
T(
  "G2",
  "The file edited outside while the tab is open: the status says so at once, Reload from file is highlighted, and clicking it applies the file",
  async () => {
    await settingsTab(PLUGIN_ID);
    await editFile(`t=>t.replace("trashOption: local","trashOption: system")`);
    const shown = (await tabItems()).find(x => x.startsWith("Status"));
    await ev(
      `[...app.setting.activeTab.containerEl.querySelectorAll("button")].find(b=>b.textContent==="Reload from file").click(); await E.sleep(1500); await E.idle(); return 1`,
    );
    const after = { trash: (await cfg()).trash, status: (await tabItems()).find(x => x.startsWith("Status")) };
    await closeSettings();
    await resetNote();
    return [
      /changed outside Obsidian/.test(shown ?? "") &&
        /Reload from file\*/.test(shown ?? "") &&
        after.trash === "system" &&
        /The vault matches the file\./.test(after.status ?? "") &&
        !/changed outside/.test(after.status ?? ""),
      { shown, after },
    ];
  },
);

// ---------- run ----------
const required = new Set(
  (process.env.E2E_REQUIRE ?? "")
    .split(",")
    .map(s => s.trim())
    .filter(Boolean),
);
const results = [];
const skipped = [];
let finalOk = false;
let errs = [];
try {
  await ev(`await E.prepare(); await E.lanesBegin(); E.errs.length=0; return 1`);
  for (const cs of cases) {
    if (filter && !filter.test(cs.id) && !filter.test(cs.title)) continue;
    // what's loaded now: a case may install a plugin later cases need (S10)
    const loaded = new Set(await ev(`return E.loadedIds()`));
    const missing = cs.needs.filter(id => !loaded.has(id));
    const present = cs.unless.filter(id => loaded.has(id));
    if (missing.length && !missing.some(id => required.has(id))) {
      skipped.push({ id: cs.id, needs: missing });
      console.log(`SKIP ${cs.id} (needs ${missing.join(", ")}: not enabled)`);
      continue;
    }
    if (present.length) {
      skipped.push({ id: cs.id, without: present });
      console.log(`SKIP ${cs.id} (runs only without ${present.join(", ")}: enabled)`);
      continue;
    }
    let pass = false;
    let evidence = null;
    if (missing.length) evidence = `needs ${missing.join(", ")}: not enabled (E2E_REQUIRE)`;
    else
      try {
        [pass, evidence] = await cs.fn();
      } catch (e) {
        evidence = "ERROR " + String(e.message || e).split("\n")[0];
      }
    // close what a case left open, so the next case's keys don't go into it: Settings, and every modal, also
    // prompts that have only a Cancel button (a rename prompt); Escape for anything still open
    try {
      await ev(
        `if (app.setting.isOpen) app.setting.close(); document.querySelectorAll(".modal-container").forEach(m=>m.querySelector(".modal-close-button, .mod-cancel")?.click()); return 1`,
      );
      for (let i = 0; i < 3 && (await ev(`return document.querySelectorAll(".modal-container").length`)); i++) {
        await c.key("Escape");
        await sleep(200);
      }
    } catch {}
    try {
      if ((await ev(`return await E.note()`)) !== SETTINGS_TEXT) await ev(`return await E.resetNote()`);
    } catch {}
    results.push({ id: cs.id, title: cs.title, pass, evidence });
    console.log(`${pass ? "PASS" : "FAIL"} ${cs.id} ${cs.title}${pass ? "" : "\n     " + JSON.stringify(evidence)}`);
  }
  errs = (await ev(`return E.errs`)).filter(e => !/MiniSearch|omnisearch/i.test(e));
  finalOk = okCfg(await cfg());
} finally {
  await ev(`await E.lanesEnd(); await E.restoreCore(); return 1`).catch(e => console.log("cleanup failed:", e.message));
}
const mine = errs.filter(isMine);
const byPlugin = {};
for (const s of skipped) for (const id of s.needs ?? s.without) byPlugin[id] = (byPlugin[id] ?? 0) + 1;
console.log(
  `\n${results.filter(r => r.pass).length}/${results.length} passed` +
    (skipped.length
      ? `, ${skipped.length} skipped (${Object.entries(byPlugin)
          .map(([id, n]) => `${id} ×${n}`)
          .join(", ")})`
      : "") +
    `; console errors: ${errs.length} (from Editor Defaults: ${mine.length})`,
);
if (errs.length) console.log(errs.join("\n---\n"));
console.log("final config ok:", finalOk);
fs.writeFileSync(
  new URL("./results.json", import.meta.url),
  JSON.stringify({ date: new Date().toISOString(), results, skipped, errs, finalOk }, null, 1),
);
process.exit(results.some(r => !r.pass) || mine.length || !finalOk ? 1 : 0);

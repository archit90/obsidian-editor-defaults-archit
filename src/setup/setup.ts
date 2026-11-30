// The vault setup: the settings file (`vault-settings.yml` at the vault root) kept in step with the vault. See
// SPEC.md, "The vault setup". The rules:
// - the file follows the vault: every change to a setting it covers (made in Settings, by a plugin, by sync) is
//   written into it at once, keeping only what differs from the defaults;
// - the vault follows the file only when asked: "Reload from file" (or its command) applies the whole file;
// - a change to the file made outside Obsidian is noticed and waits for that reload;
// - installing or removing a plugin waits for one click in a dialog.
import {
  apiVersion,
  App,
  EventRef,
  Notice,
  Platform,
  PluginManifest,
  requestUrl,
  requireApiVersion,
  TFile,
} from "obsidian";
import { around } from "monkey-around";
import { list } from "../defaults";
import { capture, Captured, differences, equal, isObject, JsonObject, toJson, withoutDefaults } from "./json";
import {
  appliesHere,
  Block,
  blockKey,
  BlockError,
  entryPlace,
  entryValue,
  Note,
  PluginBlock,
  PluginState,
  isReservedConfig,
  readFile,
} from "./model";
import { fingerprint, setEntry } from "./file";
import {
  appTarget,
  configFileTarget,
  corePluginsTarget,
  hotkeysTarget,
  pluginTarget,
  propertyTypesTarget,
  readJsonFile,
  snippetsTarget,
  Target,
  writeJsonFile,
} from "./targets";
import { SetupModal } from "./modal";
import { pickVersion, versionLess } from "./versions";
import BUNDLED_FILE from "../vault-settings.yml";

/** What the vault setup needs from the plugin. */
export interface SetupHost {
  app: App;
  manifest: PluginManifest;
  filePath(): string;
  enabled(): boolean;
  /** Whether the file's community plugins are kept up to date ("Update community plugins automatically"). */
  autoUpdate(): boolean;
  /** The plugin's own settings (as its data.json holds them), and how to take new ones. */
  ownDefaults(): JsonObject;
  applyOwnSettings(all: JsonObject): Promise<void>;
  commandName(id: string): string;
  register(cb: () => void): void;
  registerEvent(ref: EventRef): void;
  /** A watched thing (an entry key, or "plugins") was checked after a change. */
  checked?(key: string): void;
  /** The status changed (the settings tab redraws it). */
  statusChanged?(): void;
}

const BRAT = "obsidian42-brat";
/** Keys of a plugin's settings never taken into the file: what the plugin keeps for itself. */
const ALWAYS_IGNORED: Record<string, string[]> = { [BRAT]: ["pluginList", "pluginSubListFrozenVersion", "themesList"] };
/** Keys of any plugin's settings that are its own bookkeeping, not a preference (the last version it saw). */
const IGNORED_EVERYWHERE = ["previousRelease"];
/**
 * This plugin's own settings the file never holds: which file to read, and whether to, are this device's (a file
 * can't say where the file is). `setupNote` is an earlier version's.
 */
export const OWN_LOCAL = ["settingsFile", "setupEnabled", "setupNote"];
/** How long after the Settings window closes a change still counts as made there (plugins save a moment later). */
const SETTINGS_GRACE_MS = 3000;
/**
 * How long after the setup applied something (a reload, an install, an update) changes to the plugins and config
 * files it wrote are only noted, not written into the file: plugins restarted with new settings save them, with
 * their defaults, a moment later. Other settings are written into the file as always.
 */
const QUIET_MS = 3000;
const CHECK_DELAY_MS = 300;
const FILE_DELAY_MS = 1000;
/** The file as this device last applied or wrote it (its path and fingerprint), in the vault's local storage. */
const SYNCED_KEY = "editor-defaults-archit:settings-file-synced";
/** Community plugins are checked for updates a minute after start (as BRAT checks its own), then once a day. */
const UPDATE_START_MS = 60_000;
const UPDATE_EVERY_MS = 24 * 60 * 60_000;
const NOWHERE = { line: 0, name: "" };
/** BRAT when the file has GitHub plugins to install but no entry for BRAT: it's installed first, and gets one. */
const IMPLIED_BRAT: PluginBlock = {
  kind: "plugin",
  id: BRAT,
  source: { type: "community" },
  state: "enabled",
  ignore: [],
  at: NOWHERE,
  settings: {},
};
/** The Obsidian entries "Update file from vault" writes whole (the vault's values that differ from the defaults). */
const WHOLE = ["app", "core-plugins", "hotkeys", "property-types", "snippets"];

/** What the settings tab shows. */
export interface SetupStatus {
  file: "off" | "missing" | "ok";
  /** The file changed outside Obsidian since this device last applied or wrote it. */
  outside: boolean;
  errors: BlockError[];
  install: string[];
  uninstall: string[];
  /** Where the vault doesn't hold the file's values, as notices name them. */
  differences: string[];
  lastRun: number;
}

/** A plugin's defaults as measured when the setup installed it (plugin-defaults.json, next to data.json). */
type DefaultsStore = Record<string, { version: string; settings: JsonObject }>;

export class VaultSetup {
  status: SetupStatus = {
    file: "missing",
    outside: false,
    errors: [],
    install: [],
    uninstall: [],
    differences: [],
    lastRun: 0,
  };
  /** The file's entries as last read or written. */
  private file: Note | null = null;
  /** The file's text as last read or written by the setup: a modify event with other text is an outside change. */
  private fileText: string | null = null;
  private outside = false;
  private snapshots = new Map<string, JsonObject>();
  private states: Record<string, PluginState> = {};
  private queue: Promise<unknown> = Promise.resolve();
  private applying = false;
  /** What the setup wrote while applying, and until when changes to each are only noted (QUIET_MS). */
  private touched = new Set<string>();
  private quiet = new Map<string, number>();
  private dirty = new Set<string>();
  private timers = new Map<string, number>();
  private settingsClosedAt = 0;
  private userTypesUntil = 0;
  private warned = new Set<string>();
  private defaultsStore: DefaultsStore = {};
  private communityRepos: Record<string, string> | null = null;
  private stopped = false;

  constructor(private host: SetupHost) {}

  private get app() {
    return this.host.app;
  }

  async start() {
    this.defaultsStore = await this.loadDefaultsStore();
    this.watch();
    const created = await this.bootstrap();
    await this.queued(() => this.load(created ? "created" : "start"));
    this.scheduleUpdate(UPDATE_START_MS);
  }

  private scheduleUpdate(ms: number) {
    this.later("update", ms, () => {
      this.scheduleUpdate(UPDATE_EVERY_MS);
      if (this.host.autoUpdate()) this.updateCommunity().catch(() => undefined);
    });
  }

  stop() {
    this.stopped = true;
    for (const t of this.timers.values()) window.clearTimeout(t);
  }

  /** One thing at a time: loads, reloads, checks and updates run one after another. */
  private queued<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.queue.then(fn);
    this.queue = r.catch(e => console.error("[editor-defaults] vault setup failed", e));
    return r;
  }

  /** The file's path or the setup's on/off changed: the new file is read (made from the default if missing). */
  moved(): Promise<void> {
    this.file = null;
    this.fileText = null;
    this.outside = false;
    return this.queued(async () => this.load((await this.bootstrap()) ? "created" : "moved"));
  }

  /** Makes a missing file from the default ("Create from the default"). */
  create(): Promise<void> {
    return this.queued(async () => {
      if (await this.bootstrap()) await this.load("created");
    });
  }

  /** The file's hotkeys (for the clash warnings). */
  fileHotkeys(): Record<string, string[]> {
    const b = this.here().find(x => x.kind === "obsidian" && x.target === "hotkeys");
    const out: Record<string, string[]> = {};
    if (!b) return out;
    const want = hotkeysTarget(this.app, id => this.host.commandName(id)).wanted(b.settings);
    for (const [id, keys] of Object.entries(want))
      if (Array.isArray(keys)) out[id] = keys.filter((k): k is string => typeof k === "string");
    return out;
  }

  // ---------- reading the file ----------

  private fileOf(): TFile | null {
    const f = this.app.vault.getAbstractFileByPath(this.host.filePath());
    return f instanceof TFile ? f : null;
  }

  private async readText(): Promise<string | null> {
    const f = this.fileOf();
    return f ? this.app.vault.read(f) : null;
  }

  private async readFileModel(): Promise<Note | null> {
    const text = await this.readText();
    return text === null ? null : readFile(text);
  }

  /** A YAML error or a wrong top level: nothing in the file can be used, and nothing is written into it. */
  private fatal(): BlockError | undefined {
    return this.file?.errors.find(e => !e.at.name.includes("."));
  }

  private here(): Block[] {
    return (this.file?.blocks ?? []).filter(b => appliesHere(b, Platform.isMobile));
  }

  private block(key: string): Block | undefined {
    return this.file?.blocks.find(b => blockKey(b) === key);
  }

  private isLoaded = (id: string) => !!this.app.plugins?.plugins?.[id];

  private target(key: string): Target | null {
    if (key === "app") return appTarget(this.app);
    if (key === "core-plugins") return corePluginsTarget(this.app, this.isLoaded);
    if (key === "hotkeys") return hotkeysTarget(this.app, id => this.host.commandName(id));
    if (key === "property-types") return propertyTypesTarget(this.app);
    if (key === "snippets") return snippetsTarget(this.app);
    if (key.startsWith("config:")) return configFileTarget(this.app, key.slice(7));
    if (key.startsWith("plugin:")) {
      const id = key.slice(7);
      const defaults = id === this.host.manifest.id ? this.host.ownDefaults() : this.defaultsStore[id]?.settings;
      const t = pluginTarget(this.app, id, {
        selfId: this.host.manifest.id,
        ...(defaults ? { defaults } : {}),
        writeSelf: all => this.host.applyOwnSettings(all),
      });
      if (id !== this.host.manifest.id) return t;
      // the file never sets which file to read (OWN_LOCAL)
      const local = (v: JsonObject) => Object.fromEntries(Object.entries(v).filter(([k]) => !OWN_LOCAL.includes(k)));
      return { ...t, read: async () => local(await t.read()), wanted: v => local(t.wanted(v)) };
    }
    return null;
  }

  /** The text this device last applied or wrote, as stored ("<path>|<fingerprint>"). */
  private syncedMark(text: string) {
    return `${this.host.filePath()}|${fingerprint(text)}`;
  }

  private markSynced(text: string) {
    this.app.saveLocalStorage(SYNCED_KEY, this.syncedMark(text));
  }

  /**
   * Reads the file and shows where the vault stands, without applying anything: at start, after the setting
   * moved it, after it was made from the default.
   */
  private async load(why: "start" | "moved" | "created") {
    if (this.stopped) return;
    if (!this.host.enabled()) {
      this.file = null;
      this.fileText = null;
      return this.setStatus("off");
    }
    const text = await this.readText();
    this.fileText = text;
    if (text === null) {
      this.file = null;
      this.warnOnce(
        `missing:${this.host.filePath()}`,
        `Editor Defaults (Archit): there is no settings file at ${this.host.filePath()}. It's made from the default ` +
          'at the next start, or with "Create from the default" in its settings.',
      );
      return this.setStatus("missing");
    }
    this.file = readFile(text);
    this.outside = this.app.loadLocalStorage(SYNCED_KEY) !== this.syncedMark(text);
    await this.refreshSnapshots();
    await this.updateStatus();
    if (this.outside && !this.pending()) {
      // the vault already is what the file says: applied, whatever the mark says (one lost when Obsidian was
      // killed or crashed before the browser stored it)
      this.markSynced(text);
      this.outside = false;
      await this.updateStatus();
    }
    this.warnErrors();
    const path = this.host.filePath();
    if (why === "created")
      this.askReload(
        `Editor Defaults (Archit) made ${path} from its default. Reload it to set this vault up from it, or ` +
          `use "Update file from vault" in its settings to write this vault's own settings into it.`,
      );
    else if (this.outside)
      this.askReload(`Editor Defaults (Archit): ${path} has changes that weren't applied to this vault yet.`);
    else if (this.pending())
      this.askReload(
        `Editor Defaults (Archit): this vault differs from ${path} (${this.pendingSummary()}). Reload the file to ` +
          'apply it, or use "Update file from vault" in its settings.',
      );
  }

  private pending(): boolean {
    const s = this.status;
    return s.differences.length > 0 || s.install.length > 0 || s.uninstall.length > 0;
  }

  private pendingSummary(): string {
    const s = this.status;
    const parts = [];
    if (s.install.length) parts.push(`${s.install.length} to install`);
    if (s.uninstall.length) parts.push(`${s.uninstall.length} to remove`);
    if (s.differences.length) parts.push(`${s.differences.length} settings`);
    return parts.join(", ");
  }

  /**
   * A notice with a "Reload from file" button. A notice opens in the active window: while the Settings window is open
   * (trusting a new vault's plugins opens it, and it can be a window of its own) it would close with it, so it waits
   * until Settings is closed; the plugin's tab shows the same status meanwhile.
   */
  private askReload(text: string) {
    if (this.app.setting?.isOpen) {
      this.later("ask", 500, () => this.askReload(text));
      return;
    }
    const frag = createFragment(f => {
      f.createDiv({ text });
      const b = f.createEl("button", { text: "Reload from file", cls: "mod-cta editor-defaults-reload" });
      b.addEventListener("click", e => {
        e.stopPropagation();
        notice.hide();
        void this.reload();
      });
    });
    const notice = new Notice(frag, 20000);
  }

  private warnErrors() {
    for (const e of this.file?.errors ?? [])
      this.warnOnce(
        `err:${e.at.line}:${e.message}`,
        `Editor Defaults (Archit): ${this.host.filePath()}, line ${e.at.line}${e.at.name ? ` (${e.at.name})` : ""}, ` +
          `isn't used: ${e.message}`,
      );
  }

  private setStatus(file: "off" | "missing") {
    this.status = {
      ...this.status,
      file,
      outside: false,
      errors: [],
      install: [],
      uninstall: [],
      differences: [],
    };
    this.host.statusChanged?.();
  }

  private async updateStatus() {
    const p = await this.plan();
    this.status = {
      file: "ok",
      outside: this.outside,
      errors: this.file?.errors ?? [],
      install: p.install.map(b => this.pluginLabel(b)),
      uninstall: p.uninstall.map(b => this.pluginLabel(b)),
      differences: p.differences,
      lastRun: Date.now(),
    };
    this.host.statusChanged?.();
  }

  // ---------- applying: "Reload from file" ----------

  /** Applies the whole file to the vault ("Reload from file"; installs and removals ask first). */
  reload(): Promise<void> {
    return this.queued(() => this.reloadNow());
  }

  private async reloadNow() {
    if (this.stopped) return;
    if (!this.host.enabled()) {
      new Notice("Editor Defaults (Archit): the vault setup is off, so the file isn't applied.", 6000);
      return;
    }
    await this.bootstrap();
    const text = await this.readText();
    this.fileText = text;
    if (text === null) return this.load("moved");
    this.file = readFile(text);
    const fatal = this.fatal();
    if (fatal) {
      new Notice(
        `Editor Defaults (Archit) can't apply ${this.host.filePath()}: line ${fatal.at.line}: ${fatal.message}`,
        15000,
      );
      return this.updateStatus();
    }
    this.warned = new Set([...this.warned].filter(k => !k.startsWith("err:")));
    this.warnErrors();
    const plan = await this.plan();
    let choice: "apply" | "values" | "cancel" = "apply";
    if (plan.install.length || plan.uninstall.length)
      choice = await new SetupModal(this.app, {
        install: plan.install.map(b => this.pluginLabel(b)),
        uninstall: plan.uninstall.map(b => this.pluginLabel(b)),
        filePath: this.host.filePath(),
      }).choose();
    if (choice === "cancel") return;
    let done: string[] = [];
    let others = new Set<string>();
    this.applying = true;
    try {
      if (choice === "apply") {
        for (const b of plan.install) {
          const ok = await this.install(b).catch(e => {
            console.error(`[editor-defaults] could not install ${b.id}`, e);
            new Notice(`Editor Defaults (Archit) couldn't install ${b.id}: ${String(e)}`, 10000);
            return false;
          });
          if (ok) done.push(`${b.id} installed`);
          if (ok && b === IMPLIED_BRAT) await this.writeEntry(`plugin:${BRAT}`, entryValue(IMPLIED_BRAT, {}));
        }
        for (const b of plan.uninstall)
          await this.uninstall(b).then(
            () => done.push(`${b.id} removed`),
            e => console.error(`[editor-defaults] could not remove ${b.id}`, e),
          );
      }
      done = [...done, ...(await this.applyStates()), ...(await this.applyValues())];
      await this.registerWithBrat();
    } finally {
      this.applying = false;
      others = this.hush();
    }
    // the file as it is now (BRAT's entry may have been added) is what this device applied
    const now = await this.readText();
    this.fileText = now;
    if (now !== null) {
      this.file = readFile(now);
      this.markSynced(now);
    }
    this.outside = false;
    await this.refreshSnapshots(others);
    await this.updateStatus();
    new Notice(
      done.length
        ? `Editor Defaults (Archit) applied ${this.host.filePath()}: ${list(done.slice(0, 8))}${done.length > 8 ? ` and ${done.length - 8} more` : ""}.`
        : `Editor Defaults (Archit): the vault already matches ${this.host.filePath()}.`,
      done.length ? 8000 : 4000,
    );
    this.flushDirty();
  }

  /**
   * The setup is done applying: what it wrote is quiet for QUIET_MS from now. Returns what else changed meanwhile
   * (another plugin, sync), whose snapshots stay as they were so their checks see the change.
   */
  private hush(): Set<string> {
    const until = Date.now() + QUIET_MS;
    // only a plugin (restarted with its new settings) or a core plugin's config file saves again later; Obsidian's
    // own settings are done when the write is
    for (const k of this.touched) if (k.startsWith("plugin:") || k.startsWith("config:")) this.quiet.set(k, until);
    const others = new Set([...this.dirty].filter(k => k !== "plugins" && !this.touched.has(k)));
    this.touched.clear();
    return others;
  }

  private isQuiet(key: string): boolean {
    const until = this.quiet.get(key);
    if (until === undefined) return false;
    if (Date.now() < until) return true;
    this.quiet.delete(key);
    return false;
  }

  /** A change that came in while applying gets a check of its own. */
  private flushDirty() {
    const dirty = [...this.dirty];
    this.dirty.clear();
    for (const k of dirty) this.changed(k);
  }

  private pluginLabel(b: PluginBlock) {
    if (b === IMPLIED_BRAT) return "BRAT (community plugins; it installs the GitHub plugins)";
    const src = b.source.type === "github" ? b.source.repo : "community plugins";
    return `${this.app.plugins?.manifests?.[b.id]?.name ?? b.id} (${src})`;
  }

  /** What reloading the file would do: plugins to install or remove, and values the vault holds differently. */
  async plan(): Promise<{ install: PluginBlock[]; uninstall: PluginBlock[]; differences: string[] }> {
    const manifests = this.app.plugins?.manifests ?? {};
    const install: PluginBlock[] = [];
    const uninstall: PluginBlock[] = [];
    const diffs: string[] = [];
    for (const b of this.here()) {
      if (b.kind === "plugin" && b.id !== this.host.manifest.id) {
        const has = !!manifests[b.id];
        if (b.state === "uninstalled") {
          if (has) uninstall.push(b);
          continue;
        }
        if (!has) {
          install.push(b);
          continue;
        }
        const on = this.app.plugins?.enabledPlugins?.has(b.id) ?? false;
        if (on !== (b.state === "enabled")) diffs.push(`${b.id} ${b.state}`);
      }
      const t = this.target(blockKey(b));
      if (!t) continue;
      const now = await t.read();
      for (const p of differences(t.wanted(b.settings), now)) diffs.push(t.name(p));
    }
    // GitHub plugins are installed by BRAT: it comes first (also when the file doesn't list it), then the other
    // community plugins, then the GitHub ones
    const listsBrat = (this.file?.blocks ?? []).some(b => b.kind === "plugin" && b.id === BRAT);
    if (install.some(b => b.source.type === "github") && !manifests[BRAT] && !listsBrat) install.unshift(IMPLIED_BRAT);
    const rank = (b: PluginBlock) => (b.id === BRAT ? 0 : b.source.type === "community" ? 1 : 2);
    install.sort((a, b) => rank(a) - rank(b));
    return { install, uninstall, differences: diffs };
  }

  private async applyStates(): Promise<string[]> {
    const pm = this.app.plugins;
    const done: string[] = [];
    if (!pm) return done;
    for (const b of this.here()) {
      if (b.kind !== "plugin" || b.id === this.host.manifest.id || !pm.manifests?.[b.id]) continue;
      const on = pm.enabledPlugins?.has(b.id) ?? false;
      if (b.state === "enabled" && !on && (await pm.enablePluginAndSave?.(b.id))) {
        this.touched.add(`plugin:${b.id}`);
        done.push(`${b.id} turned on`);
      }
      if (b.state === "disabled" && on) {
        await pm.disablePluginAndSave?.(b.id);
        done.push(`${b.id} turned off`);
      }
    }
    return done;
  }

  /** Writes every entry's values where the vault differs. Returns what was set, as notices name it. */
  private async applyValues(): Promise<string[]> {
    const done: string[] = [];
    for (const b of this.here()) {
      const key = blockKey(b);
      if (b.kind === "plugin" && b.id !== this.host.manifest.id && !this.app.plugins?.manifests?.[b.id]) continue;
      const t = this.target(key);
      if (!t) continue;
      const want = t.wanted(b.settings);
      const paths = differences(want, await t.read());
      if (!paths.length) continue;
      try {
        this.touched.add(key);
        await t.write(want, paths);
        done.push(...paths.map(p => t.name(p)));
      } catch (e) {
        console.error(`[editor-defaults] could not apply ${key}`, e);
      }
    }
    return done;
  }

  // ---------- installing ----------

  private async repoOf(b: PluginBlock): Promise<string | null> {
    if (b.source.type === "github") return b.source.repo;
    if (!this.communityRepos) {
      try {
        const r = await requestUrl(
          "https://raw.githubusercontent.com/obsidianmd/obsidian-releases/HEAD/community-plugins.json",
        );
        const list: unknown = r.json;
        this.communityRepos = {};
        if (Array.isArray(list))
          for (const e of list)
            if (isObject(toJson(e))) {
              const o = toJson(e);
              if (isObject(o) && typeof o.id === "string" && typeof o.repo === "string")
                this.communityRepos[o.id] = o.repo;
            }
      } catch (e) {
        console.error("[editor-defaults] could not read Obsidian's community plugin list", e);
        return null;
      }
    }
    return this.communityRepos[b.id] ?? null;
  }

  /** A JSON file of a plugin's repo or release; null when it isn't there. */
  private async fetchJson(url: string): Promise<unknown> {
    try {
      const json: unknown = (await requestUrl(url)).json;
      return json;
    } catch {
      return null;
    }
  }

  /**
   * The release of a plugin to install, or why there is none. A community plugin is what its repo's manifest.json
   * names (a repo's latest release can be another plugin's beta), or, when that needs a newer Obsidian, the newest
   * release in its versions.json this Obsidian runs: as Obsidian's own installer and "Check for updates" choose it.
   * A GitHub plugin is its latest release, as BRAT installs it. A pinned version is that release.
   */
  private async release(b: PluginBlock, repo: string): Promise<{ manifest: PluginManifest; version: string } | string> {
    const head = `https://raw.githubusercontent.com/${repo}/HEAD`;
    // a release without a manifest.json (older plugins) has it in the repo
    const released = `https://github.com/${repo}/releases/${b.version ? `download/${b.version}` : "latest/download"}/manifest.json`;
    const community = b.source.type === "community" && !b.version;
    const urls = b.version
      ? [released]
      : community
        ? [`${head}/manifest.json`, released]
        : [released, `${head}/manifest.json`];
    let manifest: PluginManifest | null = null;
    for (const url of urls) {
      const m = await this.fetchJson(url);
      if (isPluginManifest(m)) {
        manifest = m;
        break;
      }
    }
    if (!manifest) return `no manifest.json in ${repo}'s ${b.version ? `release ${b.version}` : "latest release"}`;
    if (manifest.id !== b.id) return `${repo} is the plugin "${manifest.id}"`;
    if (!manifest.minAppVersion || requireApiVersion(manifest.minAppVersion))
      return { manifest, version: manifest.version };
    const version = community
      ? pickVersion(manifest, asRecord(await this.fetchJson(`${head}/versions.json`)), apiVersion)
      : null;
    return version ? { manifest, version } : `it needs Obsidian ${manifest.minAppVersion}`;
  }

  /**
   * BRAT's own installer, when BRAT is running: it downloads a repo's release (`latest`, or a version to stay at)
   * into the plugins folder and puts the repo on BRAT's list, without turning the plugin on.
   */
  private async brat(): Promise<((repo: string, version: string) => Promise<void>) | null> {
    const loaded = () => asRecord(this.app.plugins?.plugins?.[BRAT]);
    // BRAT reads its settings after it loads and adds its settings tab right after: a plugin added before that
    // would be gone from its list when the settings arrive
    const ready = () => this.app.setting?.pluginTabs?.some(t => t.id === BRAT) ?? false;
    for (let i = 0; i < 50 && loaded() && !ready(); i++) await sleep(100);
    const beta = asRecord(loaded()?.betaPlugins);
    const add = beta?.addPlugin;
    if (!beta || typeof add !== "function") return null;
    return async (repo, version) => {
      try {
        // addPlugin(repo, updatePluginFiles, seeIfUpdatedOnly, reportIfNotUpdated, version, forceReinstall,
        // enableAfterInstall): false when it couldn't (its own notice says why)
        await Reflect.apply(add, beta, [repo, false, false, false, version, false, false]);
      } catch (e) {
        console.warn(`[editor-defaults] BRAT couldn't install ${repo}`, e);
      }
    };
  }

  /**
   * Updates the file's community plugins to their newest release for this Obsidian, as "Check for updates" and
   * "Update all" in Settings → Community plugins do (a running plugin is restarted). Not a plugin with a pinned
   * version, and not the GitHub ones: BRAT updates those. `manual`: asked for by the command, so it says when there
   * is nothing to update. Resolves with what was updated.
   */
  updateCommunity(manual = false): Promise<string[]> {
    return this.queued(() => this.updateNow(manual));
  }

  private async updateNow(manual: boolean): Promise<string[]> {
    const pm = this.app.plugins;
    const done: string[] = [];
    const say = (text: string) => {
      if (manual) new Notice(`Editor Defaults (Archit): ${text}`, 6000);
      return done;
    };
    if (this.stopped || typeof pm?.installPlugin !== "function") return done;
    if (!this.host.enabled()) return say("the vault setup is off, so no plugin is updated.");
    // a device where the file was never applied or written is left as it is
    if (!manual && !this.app.loadLocalStorage(SYNCED_KEY)) return done;
    if (!navigator.onLine) return say("no connection, so the community plugins weren't checked.");
    this.file ??= await this.readFileModel();
    let others = new Set<string>();
    this.applying = true;
    try {
      for (const b of this.here()) {
        if (b.kind !== "plugin" || b.source.type !== "community" || b.version || b.state === "uninstalled") continue;
        const have = pm.manifests?.[b.id];
        // this plugin can't replace itself while it runs the update
        if (!have || b.id === this.host.manifest.id) continue;
        const repo = await this.repoOf(b);
        const rel = repo ? await this.release(b, repo) : null;
        if (!repo || !rel || typeof rel === "string" || !versionLess(have.version, rel.version)) continue;
        this.touched.add(`plugin:${b.id}`);
        if (await pm.installPlugin(repo, rel.version, rel.manifest))
          done.push(`${have.name} ${have.version} → ${rel.version}`);
      }
    } finally {
      this.applying = false;
      others = this.hush();
    }
    if (done.length) {
      await this.refreshSnapshots(others);
      new Notice(`Editor Defaults (Archit) updated ${list(done)}.`, 10000);
    } else say("the community plugins are up to date.");
    this.flushDirty();
    return done;
  }

  private async install(b: PluginBlock): Promise<boolean> {
    const pm = this.app.plugins;
    const fail = (why: string) => {
      console.warn(`[editor-defaults] couldn't install ${b.id}: ${why}`);
      new Notice(`Editor Defaults (Archit) couldn't install ${b.id}: ${why}`, 10000);
      return false;
    };
    if (typeof pm?.installPlugin !== "function") return fail("this Obsidian has no plugin installer");
    const repo = await this.repoOf(b);
    if (!repo) return fail("it isn't in Obsidian's community plugin list (or the list couldn't be read)");
    this.touched.add(`plugin:${b.id}`);
    const rel = await this.release(b, repo);
    if (typeof rel === "string") return fail(rel);
    // a GitHub plugin is BRAT's to install: BRAT downloads the release and lists it, and updates it from then on.
    // Without BRAT running (or when BRAT can't), Obsidian's installer does it, and registerWithBrat lists it
    const brat = b.source.type === "github" ? await this.brat() : null;
    if (brat) {
      await brat(repo, b.version ?? "latest");
      await pm.loadManifests?.();
    }
    // a download can fail now and then (GitHub answers 404 for a moment): one more try
    for (let attempt = 0; attempt < 2 && !pm.manifests?.[b.id]; attempt++) {
      if (attempt) await sleep(2000);
      await pm.installPlugin(repo, rel.version, rel.manifest);
      await pm.loadManifests?.();
    }
    const installed = pm.manifests?.[b.id];
    if (!installed) return fail("Obsidian's installer didn't install it");
    const file = `${installed.dir ?? `${this.app.vault.configDir}/plugins/${b.id}`}/data.json`;
    // its defaults: what it holds when loaded once without any settings
    if (!(await this.app.vault.adapter.exists(file)) && (await pm.enablePlugin?.(b.id))) {
      const settings = await this.measureDefaults(b.id, file);
      if (settings) {
        this.defaultsStore[b.id] = { version: installed.version, settings };
        await this.saveDefaultsStore();
      }
      await pm.disablePlugin?.(b.id);
    }
    if (Object.keys(b.settings).length) {
      const t = this.target(`plugin:${b.id}`);
      if (t) await writeJsonFile(this.app, file, { ...(await t.read()), ...structuredClone(b.settings) });
    }
    if (b.state === "enabled") await pm.enablePluginAndSave?.(b.id);
    return true;
  }

  /**
   * A plugin's defaults, just after it loaded without settings: its settings object (some keep it in a settings
   * manager, some fill it a moment after loading), or else the data.json it wrote while loading.
   */
  private async measureDefaults(id: string, file: string): Promise<JsonObject | null> {
    for (let i = 0; i < 20; i++) {
      const p = asRecord(this.app.plugins?.plugins?.[id]);
      const s = asRecord(p?.settings);
      const m = asRecord(p?.settingsManager);
      for (const c of [p?.settings, s?.settings, s?.data, m?.settings]) {
        const j = toJson(c);
        if (isObject(j) && Object.keys(j).length) return j;
      }
      const written = await readJsonFile(this.app, file);
      if (Object.keys(written).length) return written;
      await sleep(100);
    }
    return null;
  }

  private async uninstall(b: PluginBlock) {
    await this.app.plugins?.uninstallPlugin?.(b.id);
  }

  /** Adds the file's GitHub plugins to BRAT's list, so BRAT updates them (a pinned version stays pinned). */
  private async registerWithBrat() {
    const pm = this.app.plugins;
    const wanted = this.here().filter(
      (b): b is PluginBlock & { source: { type: "github"; repo: string } } =>
        b.kind === "plugin" && b.source.type === "github" && b.state !== "uninstalled",
    );
    if (!wanted.length || !pm?.manifests?.[BRAT]) return;
    const brat = asRecord(pm.plugins?.[BRAT]);
    const live = brat && isRecord(brat.settings) ? brat.settings : null;
    const file = `${pm.manifests[BRAT]?.dir ?? `${this.app.vault.configDir}/plugins/${BRAT}`}/data.json`;
    const data: Record<string, unknown> = live ?? (await readJsonFile(this.app, file));
    const listed = Array.isArray(data.pluginList) ? data.pluginList : (data.pluginList = []);
    const frozen = Array.isArray(data.pluginSubListFrozenVersion)
      ? data.pluginSubListFrozenVersion
      : (data.pluginSubListFrozenVersion = []);
    let changed = false;
    for (const b of wanted) {
      const version = b.version ?? "latest";
      if (!listed.includes(b.source.repo)) {
        listed.push(b.source.repo);
        changed = true;
      }
      const entry = frozen.find((e): e is Record<string, unknown> => isRecord(e) && e.repo === b.source.repo);
      if (!entry) {
        frozen.push({ repo: b.source.repo, version });
        changed = true;
      } else if (entry.version !== version) {
        entry.version = version;
        changed = true;
      }
    }
    if (!changed) return;
    const save = brat?.saveSettings;
    if (live && typeof save === "function") await Reflect.apply(save, brat, []);
    else {
      const json = toJson(data);
      if (isObject(json)) await writeJsonFile(this.app, file, json);
    }
  }

  // ---------- watching ----------

  private settingsWindowRecently(): boolean {
    return !!this.app.setting?.isOpen || Date.now() - this.settingsClosedAt < SETTINGS_GRACE_MS;
  }

  private watch() {
    const app = this.app;
    const self = this;
    const cfg = app.vault.configDir;
    const reg = (cb: () => void) => this.host.register(cb);
    const ev = (ref: EventRef) => this.host.registerEvent(ref);
    ev(app.vault.on("config-changed", key => this.changed(key === "enabledCssSnippets" ? "snippets" : "app")));
    const core = app.internalPlugins;
    if (typeof core?.on === "function") ev(core.on("change", () => this.changed("core-plugins")));
    const hm = app.hotkeyManager;
    if (hm && typeof hm.save === "function")
      reg(
        around(hm, {
          save: next =>
            function (this: unknown, ...args: unknown[]) {
              const saved: unknown = next ? Reflect.apply(next, this, args) : undefined;
              void Promise.resolve(saved).then(
                () => self.changed("hotkeys"),
                () => undefined,
              );
              return saved instanceof Promise ? saved : Promise.resolve();
            },
        }),
      );
    const setting = app.setting;
    if (setting && typeof setting.onClose === "function")
      reg(
        around(setting, {
          onClose: next =>
            function (this: unknown, ...args: unknown[]) {
              self.settingsClosedAt = Date.now();
              return next ? Reflect.apply(next, this, args) : undefined;
            },
        }),
      );
    const mtm = app.metadataTypeManager;
    const markTypes = () => {
      if (!self.applying) self.userTypesUntil = Date.now() + SETTINGS_GRACE_MS;
    };
    if (mtm && typeof mtm.setType === "function")
      reg(
        around(mtm, {
          setType: next =>
            async function (this: unknown, ...args: unknown[]) {
              markTypes();
              await (next ? Reflect.apply(next, this, args) : undefined);
              self.changed("property-types");
            },
          unsetType: next =>
            async function (this: unknown, ...args: unknown[]) {
              markTypes();
              await (next ? Reflect.apply(next, this, args) : undefined);
              self.changed("property-types");
            },
        }),
      );
    ev(
      app.vault.on("raw", (path: string) => {
        if (path === this.host.filePath()) return;
        if (!path.startsWith(`${cfg}/`)) return;
        const rel = path.slice(cfg.length + 1);
        if (rel === "hotkeys.json") return this.changed("hotkeys");
        if (rel === "types.json") return this.changed("property-types");
        if (rel === "community-plugins.json") return this.changed("plugins");
        if (/^snippets\/[^/]+\.css$/i.test(rel) || rel === "snippets") return this.changed("snippets");
        const pd = /^plugins\/([^/]+)\/(data\.json|manifest\.json)$/.exec(rel);
        if (pd) {
          if (pd[2] === "manifest.json") return this.changed("plugins");
          const id = this.idOfDir(`${cfg}/plugins/${pd[1]}`);
          if (id) this.changed(`plugin:${id}`);
          return;
        }
        if (/^plugins\/[^/]+$/.test(rel)) return this.changed("plugins");
        const cf = /^([a-z0-9][a-z0-9._-]*)\.json$/i.exec(rel);
        if (cf && !isReservedConfig(cf[1])) this.changed(`config:${cf[1]}`);
      }),
    );
    const onFile = (f: { path: string }, old?: string) => {
      const p = this.host.filePath();
      if (f.path === p || old === p)
        this.later("file", FILE_DELAY_MS, () => void this.queued(() => this.fileChanged()));
    };
    ev(app.vault.on("modify", f => onFile(f)));
    ev(app.vault.on("create", f => onFile(f)));
    ev(app.vault.on("delete", f => onFile(f)));
    ev(app.vault.on("rename", (f, old) => onFile(f, old)));
  }

  /**
   * The file changed on disk. The setup's own writes are recognised by their text; any other change (sync, git,
   * an editor) is read and shown, and waits for "Reload from file".
   */
  private async fileChanged() {
    if (this.stopped || !this.host.enabled()) return;
    const text = await this.readText();
    if (text === this.fileText) return;
    this.fileText = text;
    if (text === null) {
      this.file = null;
      this.outside = false;
      new Notice(
        `Editor Defaults (Archit): ${this.host.filePath()} is gone, so the vault's settings aren't written ` +
          'anywhere. "Create from the default" in its settings makes it again.',
        10000,
      );
      return this.setStatus("missing");
    }
    this.file = readFile(text);
    await this.updateStatus();
    this.noticeOutside();
  }

  /** The file has a change made outside Obsidian: shown once, until it's reloaded. */
  private noticeOutside() {
    const was = this.outside;
    this.outside = true;
    this.status = { ...this.status, outside: true };
    this.host.statusChanged?.();
    this.warnErrors();
    if (!was)
      this.askReload(
        `Editor Defaults (Archit): ${this.host.filePath()} changed outside Obsidian. Reload it to apply it to this vault.`,
      );
  }

  private idOfDir(dir: string): string | null {
    for (const [id, m] of Object.entries(this.app.plugins?.manifests ?? {})) if (m?.dir === dir) return id;
    return null;
  }

  private later(key: string, ms: number, fn: () => void) {
    const t = this.timers.get(key);
    if (t !== undefined) window.clearTimeout(t);
    this.timers.set(
      key,
      window.setTimeout(() => {
        this.timers.delete(key);
        if (!this.stopped) fn();
      }, ms),
    );
  }

  /** Something the setup watches changed: check it shortly, as one check per thing. */
  private changed(key: string) {
    if (this.stopped || !this.file || !this.host.enabled()) return;
    if (this.applying) {
      this.dirty.add(key);
      return;
    }
    const user = key === "property-types" ? Date.now() < this.userTypesUntil : this.settingsWindowRecently();
    this.later(`check:${key}`, CHECK_DELAY_MS, () => {
      this.queue = this.queue
        .then(() => this.check(key, user || this.settingsWindowRecently()))
        .then(() => this.host.checked?.(key))
        .catch(e => console.error(`[editor-defaults] could not check ${key}`, e));
    });
  }

  /** Snapshots of everything the setup watches, but `keep` (changes still to be checked against the old ones). */
  private async refreshSnapshots(keep: ReadonlySet<string> = new Set()) {
    this.states = this.pluginStates();
    const keys = new Set(["app", "core-plugins", "hotkeys", "property-types", "snippets"]);
    for (const id of Object.keys(this.app.plugins?.manifests ?? {})) keys.add(`plugin:${id}`);
    for (const b of this.file?.blocks ?? []) keys.add(blockKey(b));
    try {
      const listing = await this.app.vault.adapter.list(this.app.vault.configDir);
      for (const f of listing.files) {
        const m = /\/([a-z0-9][a-z0-9._-]*)\.json$/i.exec(f);
        if (m && !isReservedConfig(m[1]) && m[1] !== "types" && m[1] !== "community-plugins")
          keys.add(`config:${m[1]}`);
      }
    } catch {
      // no listing: only the entries' files are watched for new settings
    }
    for (const k of keys) {
      const t = this.target(k);
      if (t && !(keep.has(k) && this.snapshots.has(k))) this.snapshots.set(k, await t.read());
    }
  }

  private pluginStates(): Record<string, PluginState> {
    const out: Record<string, PluginState> = {};
    const pm = this.app.plugins;
    for (const id of Object.keys(pm?.manifests ?? {})) out[id] = pm?.enabledPlugins?.has(id) ? "enabled" : "disabled";
    return out;
  }

  /**
   * One watched thing changed: what changed goes into the file, whoever changed it (Settings, a plugin, sync).
   * `user`: made in the Settings window, so a notice says what was saved. Right after the setup wrote something
   * (QUIET_MS) changes to it are only noted: they're the plugins saving what they were just given.
   */
  private async check(key: string, user: boolean) {
    if (this.stopped || !this.file) return;
    if (key === "plugins") return this.checkPlugins(user);
    const t = this.target(key);
    if (!t) return;
    const before = this.snapshots.get(key) ?? {};
    const after = await t.read();
    this.snapshots.set(key, after);
    if (equal(before, after) || this.isQuiet(key)) return;
    await this.captureChange(key, t, before, after, user);
    await this.updateStatus();
  }

  // ---------- taking changes into the file ----------

  /**
   * The file as it is on disk, before the setup writes into it: an outside change not seen yet is taken in first
   * (and waits for a reload). False when there's no file or it can't be read (a YAML error).
   */
  private async freshFile(): Promise<boolean> {
    const text = await this.readText();
    if (text === null) return false;
    if (text !== this.fileText) {
      this.fileText = text;
      this.file = readFile(text);
      this.noticeOutside();
    }
    const fatal = this.fatal();
    if (fatal)
      this.warnOnce(
        `fatal:${fatal.message}`,
        `Editor Defaults (Archit) can't write the vault's changes into ${this.host.filePath()} while it has an ` +
          `error (line ${fatal.at.line}: ${fatal.message}).`,
      );
    return !fatal;
  }

  /** An entry the file has but can't use: left as it is, not overwritten by the vault's values. */
  private unusable(key: string): boolean {
    const { section, name } = entryPlace(key);
    const e = this.file?.errors.find(x => x.at.name === `${section}.${name}`);
    if (e) this.warnOnce(`unusable:${key}`, `Editor Defaults (Archit): ${e.at.name} isn't updated: ${e.message}`);
    return !!e;
  }

  /** Writes a change into the file's entry for it (made when the file has none). */
  private async captureChange(key: string, t: Target, before: JsonObject, after: JsonObject, user: boolean) {
    if (!(await this.freshFile()) || this.unusable(key)) return;
    const b = this.block(key);
    let result: Captured;
    if (key === "core-plugins") result = captureCore(b?.settings ?? {}, before, after, t, this.isLoaded);
    else {
      const ignore = key.startsWith("plugin:") ? this.ignored(key.slice(7), b) : [];
      result = capture(b?.settings ?? {}, before, after, { ignore, ...(t.defaults ? { defaults: t.defaults } : {}) });
    }
    if (!result.added.length && !result.changed.length && !result.removed.length) return;
    const base = b ?? (await this.newBlock(key));
    await this.writeEntry(key, entryValue(base, result.values));
    if (user) {
      const names = [...result.added, ...result.changed, ...result.removed].map(p => t.name(p));
      new Notice(`Editor Defaults (Archit) saved to ${this.host.filePath()}: ${list(names)}.`, 5000);
    }
  }

  /** A plugin's settings keys never taken into the file. */
  private ignored(id: string, b?: Block): string[] {
    return [
      ...(b?.kind === "plugin" ? b.ignore : []),
      ...(ALWAYS_IGNORED[id] ?? []),
      ...IGNORED_EVERYWHERE,
      ...(id === this.host.manifest.id ? OWN_LOCAL : []),
    ];
  }

  private async checkPlugins(user: boolean) {
    const before = this.states;
    const after = this.pluginStates();
    this.states = after;
    const ids = new Set([...Object.keys(before), ...Object.keys(after)]);
    const changes: [string, PluginState][] = [];
    for (const id of ids) {
      const now = after[id] ?? "uninstalled";
      if ((before[id] ?? "uninstalled") !== now) changes.push([id, now]);
    }
    if (!changes.length) return;
    // new plugins' data.json files to diff from now on
    for (const [id] of changes) {
      const t = this.target(`plugin:${id}`);
      if (t && !this.snapshots.has(`plugin:${id}`)) this.snapshots.set(`plugin:${id}`, await t.read());
    }
    if (!(await this.freshFile())) return;
    for (const [id, state] of changes) {
      if (id === this.host.manifest.id || this.unusable(`plugin:${id}`)) continue;
      const b = this.block(`plugin:${id}`);
      const word = state === "uninstalled" ? "uninstalled" : state === "enabled" ? "turned on" : "turned off";
      if (b && b.kind === "plugin") {
        if (b.state === state) continue;
        await this.writeEntry(`plugin:${id}`, entryValue({ ...b, state }, b.settings));
      } else if (state !== "uninstalled") {
        const stub: PluginBlock = {
          kind: "plugin",
          id,
          source: await this.sourceOf(id),
          state,
          ignore: [],
          at: NOWHERE,
          settings: {},
        };
        await this.writeEntry(`plugin:${id}`, entryValue(stub, {}));
      } else continue;
      if (user) new Notice(`Editor Defaults (Archit) saved to ${this.host.filePath()}: ${id} ${word}.`, 5000);
    }
    await this.updateStatus();
  }

  /** Where an installed plugin came from: BRAT's list (GitHub) when a repo there is named after it, else the community. */
  private async sourceOf(id: string): Promise<PluginBlock["source"]> {
    const dir = this.app.plugins?.manifests?.[BRAT]?.dir;
    if (dir) {
      const data = await readJsonFile(this.app, `${dir}/data.json`);
      const repos = Array.isArray(data.pluginList) ? data.pluginList : [];
      for (const repo of repos) {
        if (typeof repo !== "string") continue;
        const name = repo.toLowerCase().split("/")[1] ?? "";
        if (name === id.toLowerCase() || name === `obsidian-${id.toLowerCase()}`) return { type: "github", repo };
      }
    }
    return { type: "community" };
  }

  /**
   * Sets one entry of the file (a new one goes at the end of its section), keeping its comments. The text written
   * is remembered, so the modify event it causes isn't taken for an outside change.
   */
  private async writeEntry(key: string, value: JsonObject) {
    const f = this.fileOf();
    if (!f) return;
    const { section, name } = entryPlace(key);
    let written: string | null = null;
    let outside = false;
    await this.app.vault.process(f, text => {
      if (text !== this.fileText) outside = true;
      try {
        written = setEntry(text, section, name, value);
      } catch (e) {
        this.warnOnce(
          `write:${String(e)}`,
          `Editor Defaults (Archit) can't write into ${this.host.filePath()}: ${String(e)}`,
        );
        return text;
      }
      this.fileText = written;
      return written;
    });
    if (written === null) return;
    this.file = readFile(written);
    if (outside) this.noticeOutside();
    // a file with outside changes not applied yet stays that way at the next start too
    if (!this.outside) this.markSynced(written);
  }

  private async newBlock(key: string): Promise<Block> {
    if (key.startsWith("plugin:")) {
      const id = key.slice(7);
      return {
        kind: "plugin",
        id,
        source: await this.sourceOf(id),
        state: "enabled",
        ignore: [],
        at: NOWHERE,
        settings: {},
      };
    }
    const target =
      key === "app" || key === "core-plugins" || key === "hotkeys" || key === "property-types" || key === "snippets"
        ? key
        : (key as `config:${string}`);
    return { kind: "obsidian", target, at: NOWHERE, settings: {} };
  }

  // ---------- the file from the vault ----------

  /**
   * Writes this vault into the file ("Update file from vault"): Obsidian's settings, hotkeys, property types and
   * CSS snippets whole (what differs from the defaults), every installed plugin (a new entry for one the file
   * doesn't list; `state: uninstalled` for one it lists that isn't installed), a plugin's settings whole when its
   * defaults are known, else the keys the file lists; a config file's, the keys the file lists.
   */
  updateFileFromVault(): Promise<void> {
    return this.queued(async () => {
      if (this.stopped || !this.host.enabled()) return;
      if (!this.fileOf()) {
        try {
          await this.app.vault.create(this.host.filePath(), FILE_HEADER);
        } catch (e) {
          console.error(`[editor-defaults] could not create ${this.host.filePath()}`, e);
          return;
        }
      }
      if (!(await this.freshFile())) {
        new Notice(`Editor Defaults (Archit) couldn't update ${this.host.filePath()}.`, 8000);
        return;
      }
      this.applying = true;
      let n = 0;
      let others = new Set<string>();
      try {
        n = await this.adoptVault();
      } finally {
        this.applying = false;
        others = this.hush();
      }
      const text = await this.readText();
      this.fileText = text;
      if (text !== null) {
        this.file = readFile(text);
        this.markSynced(text);
      }
      this.outside = false;
      await this.refreshSnapshots(others);
      await this.updateStatus();
      this.flushDirty();
      new Notice(
        n
          ? `Editor Defaults (Archit) wrote this vault into ${this.host.filePath()} (${n} entries).`
          : `Editor Defaults (Archit): ${this.host.filePath()} already holds this vault's settings.`,
        5000,
      );
    });
  }

  private async adoptVault(): Promise<number> {
    const pm = this.app.plugins;
    const manifests = pm?.manifests ?? {};
    const keys = new Set([...WHOLE, ...(this.file?.blocks ?? []).map(blockKey)]);
    for (const id of Object.keys(manifests)) keys.add(`plugin:${id}`);
    let n = 0;
    for (const key of keys) {
      if (this.unusable(key)) continue;
      const t = this.target(key);
      const b = this.block(key);
      if (!t) continue;
      const now = await t.read();
      let values: JsonObject;
      const id = key.startsWith("plugin:") ? key.slice(7) : null;
      if (key === "core-plugins") values = adoptCore(b?.settings ?? {}, now, t, this.isLoaded);
      else if (WHOLE.includes(key)) values = t.defaults ? withoutDefaults(now, t.defaults) : now;
      else if (id && t.defaults) {
        const ignore = this.ignored(id, b);
        values = withoutDefaults(
          Object.fromEntries(Object.entries(now).filter(([k]) => !ignore.includes(k))),
          t.defaults,
        );
      } else values = pick(b?.settings ?? {}, now);
      let base: Block = b ?? (await this.newBlock(key));
      if (base.kind === "plugin" && id !== this.host.manifest.id) {
        const state: PluginState = !manifests[base.id]
          ? "uninstalled"
          : pm?.enabledPlugins?.has(base.id)
            ? "enabled"
            : "disabled";
        // an uninstalled plugin keeps what the file says about its settings
        if (state === "uninstalled") values = base.settings;
        base = { ...base, state };
      }
      if (b && equal(values, b.settings) && (b.kind !== "plugin" || base.kind !== "plugin" || b.state === base.state))
        continue;
      if (!b && base.kind === "obsidian" && !Object.keys(values).length) continue;
      await this.writeEntry(key, entryValue(base, values));
      n++;
    }
    return n;
  }

  /**
   * The vault has no settings file (at start, after the setting moved it, or "Create from the default"): it gets the
   * one bundled with the plugin (src/vault-settings.yml, the author's setup). Nothing is applied: a notice offers to
   * reload it. Returns whether it was made.
   */
  async bootstrap(): Promise<boolean> {
    if (this.stopped || !this.host.enabled() || this.fileOf()) return false;
    const path = this.host.filePath();
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    try {
      if (dir && !this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir);
      await this.app.vault.create(path, BUNDLED_FILE);
    } catch (e) {
      console.error(`[editor-defaults] could not create the settings file at ${path}`, e);
      return false;
    }
    return true;
  }

  // ---------- small things ----------

  private warnOnce(key: string, text: string) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    new Notice(text, 10000);
  }

  private defaultsFile() {
    return `${this.host.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.host.manifest.id}`}/plugin-defaults.json`;
  }

  private async loadDefaultsStore(): Promise<DefaultsStore> {
    const raw = await readJsonFile(this.app, this.defaultsFile());
    const out: DefaultsStore = {};
    for (const [id, v] of Object.entries(raw))
      if (isObject(v) && typeof v.version === "string" && isObject(v.settings))
        out[id] = { version: v.version, settings: v.settings };
    return out;
  }

  private async saveDefaultsStore() {
    const json = toJson(this.defaultsStore);
    if (isObject(json)) await writeJsonFile(this.app, this.defaultsFile(), json);
  }
}

/** Core plugins captured into the file: a rule with onlyWith keeps its form; one not in force isn't touched. */
function captureCore(
  settings: JsonObject,
  before: JsonObject,
  after: JsonObject,
  t: Target,
  isLoaded: (id: string) => boolean,
): Captured {
  const values: JsonObject = { ...settings };
  const out: Captured = { values, added: [], changed: [], removed: [] };
  for (const [id, on] of Object.entries(after)) {
    if (typeof on !== "boolean" || before[id] === on) continue;
    const mine = settings[id];
    if (isObject(mine)) {
      if (typeof mine.onlyWith === "string" && !isLoaded(mine.onlyWith)) continue;
      if (mine.enabled !== on) {
        values[id] = { ...mine, enabled: on };
        out.changed.push(id);
      }
      continue;
    }
    const dflt = typeof t.defaults === "function" ? t.defaults(id) : undefined;
    if (dflt === on) {
      if (mine !== undefined) {
        delete values[id];
        out.removed.push(id);
      }
    } else if (mine === undefined) {
      values[id] = on;
      out.added.push(id);
    } else if (mine !== on) {
      values[id] = on;
      out.changed.push(id);
    }
  }
  return out;
}

/**
 * The core plugins of the vault as the file holds them: a rule with onlyWith keeps its form (with the vault's
 * on/off while it's in force), and every other core plugin that isn't at its default.
 */
function adoptCore(rules: JsonObject, now: JsonObject, t: Target, isLoaded: (id: string) => boolean): JsonObject {
  const out: JsonObject = {};
  for (const [id, v] of Object.entries(rules)) {
    if (!isObject(v)) continue;
    const on = now[id];
    const inForce = typeof v.onlyWith !== "string" || isLoaded(v.onlyWith);
    out[id] = inForce && typeof on === "boolean" ? { ...v, enabled: on } : v;
  }
  for (const [id, on] of Object.entries(now)) {
    if (typeof on !== "boolean" || out[id] !== undefined) continue;
    const dflt = typeof t.defaults === "function" ? t.defaults(id) : undefined;
    if (dflt !== on) out[id] = on;
  }
  return out;
}

/** The parts of `have` that `shape` (an object of the file) names. */
function pick(shape: JsonObject, have: JsonObject): JsonObject {
  const out: JsonObject = {};
  for (const [k, v] of Object.entries(shape)) {
    const h = have[k];
    if (h === undefined) continue;
    out[k] = isObject(v) && isObject(h) ? pick(v, h) : h;
  }
  return out;
}

const sleep = (ms: number) => new Promise(r => window.setTimeout(r, ms));

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function asRecord(v: unknown): Record<string, unknown> | null {
  return isRecord(v) ? v : null;
}
function isPluginManifest(v: unknown): v is PluginManifest {
  return isRecord(v) && typeof v.id === "string" && typeof v.version === "string" && typeof v.name === "string";
}

/** A settings file made by "Update file from vault" where there was none. */
const FILE_HEADER =
  "# This vault's plugins and every setting that differs from its default, kept in step with the vault by\n" +
  '# Editor Defaults (Archit). Changed outside Obsidian, it\'s applied with "Reload from file" in its settings.\n';

import { App, Platform, PluginSettingTab, Setting } from "obsidian";
import type EditorDefaultsPlugin from "./main";

export interface Settings {
  forceRootPaths: boolean; // heading and block links picked from [[ get the path from the vault root
  stripAlias: boolean; // drop the |alias the dropdown appends
  isoDates: boolean; // Date / Date & time properties as YYYY-MM-DD text, not the locale-formatted picker
  setupEnabled: boolean; // keep the settings file in step with the vault (and reload it on request)
  settingsFile: string; // the settings file's path
  autoUpdate: boolean; // keep the file's community plugins at their latest release
}

export const DEFAULT_FILE = "vault-settings.yml";

export const DEFAULTS: Settings = {
  forceRootPaths: true,
  stripAlias: true,
  isoDates: true,
  setupEnabled: true,
  settingsFile: DEFAULT_FILE,
  autoUpdate: true,
};

/** Each setting's name in the settings tab. */
export const SETTING_NAMES: Record<keyof Settings, string> = {
  forceRootPaths: "Heading and block links use the path from the vault root",
  stripAlias: "Insert [[path]] without alias",
  isoDates: "Dates in properties as YYYY-MM-DD (date & time with seconds)",
  setupEnabled: "Keep the vault's settings in the settings file",
  settingsFile: "Settings file",
  autoUpdate: "Update community plugins automatically",
};

export type BoolKey = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

const BOOL_KEYS: BoolKey[] = ["forceRootPaths", "stripAlias", "isoDates", "setupEnabled", "autoUpdate"];

/** The saved settings (data.json) over the defaults: unknown keys (an older version's too) and wrong types are ignored. */
export function parseSettings(raw: unknown): Settings {
  const out: Settings = { ...DEFAULTS };
  if (typeof raw !== "object" || raw === null) return out;
  const get = (key: keyof Settings): unknown => (Object.hasOwn(raw, key) ? Reflect.get(raw, key) : undefined);
  for (const key of BOOL_KEYS) {
    const v = get(key);
    if (typeof v === "boolean") out[key] = v;
  }
  const file = get("settingsFile");
  if (typeof file === "string" && isYamlPath(file.trim())) out.settingsFile = file.trim();
  return out;
}

/** A settings file's path: a .yml or .yaml file. */
export function isYamlPath(path: string): boolean {
  return /\.ya?ml$/i.test(path) && !path.startsWith("/") && !path.split("/").includes("..");
}

const logError = (e: unknown) => console.error("[editor-defaults] could not save the settings", e);

export class EditorDefaultsTab extends PluginSettingTab {
  /** The file path as typed: applied when the field loses focus or the tab closes, never half-typed. */
  private fileDraft: string | null = null;
  /** Where the vault setup's status is drawn (redrawn alone when the status changes). */
  private statusEl: HTMLElement | null = null;

  constructor(
    app: App,
    private plugin: EditorDefaultsPlugin,
  ) {
    super(app, plugin);
  }

  private toggle(desc: string, key: BoolKey, el: HTMLElement = this.containerEl) {
    new Setting(el)
      .setName(SETTING_NAMES[key])
      .setDesc(desc)
      .addToggle(t =>
        t.setValue(this.plugin.settings[key]).onChange(v => {
          this.plugin.settings[key] = v;
          const saved = key === "isoDates" ? this.plugin.isoDatesChanged() : this.plugin.saveSettings();
          saved.then(() => this.showStatus()).catch(logError);
        }),
      );
  }

  private commitFile() {
    const draft = this.fileDraft?.trim();
    this.fileDraft = null;
    if (!draft || draft === this.plugin.settings.settingsFile || !isYamlPath(draft)) return;
    this.plugin.settings.settingsFile = draft;
    this.plugin
      .saveSettings()
      .then(() => this.showStatus())
      .catch(logError);
  }

  override hide() {
    this.commitFile();
    this.statusEl = null;
    super.hide();
  }

  override display() {
    const { containerEl } = this;
    containerEl.empty();
    this.toggle(
      "Picking a note from the [[ dropdown inserts only the link target, not [[path|name]]. Works with absolute and relative link formats, in notes and in properties.",
      "stripAlias",
    );
    this.toggle(
      'While "New link format" is "Absolute path in vault", heading and block links picked from the [[ dropdown get the full path too.',
      "forceRootPaths",
    );
    this.toggle(
      "Date and Date & time properties show and take YYYY-MM-DD (date & time: YYYY-MM-DD HH:mm:ss) instead of your system's date format; the calendar button still opens a date picker.",
      "isoDates",
    );

    new Setting(containerEl).setName("Vault setup").setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text:
        "The settings file lists this vault's plugins (where they come from, whether they're on) and every setting " +
        "that differs from its default: Obsidian's, the core plugins', the hotkeys, the property types, the CSS " +
        "snippets and each plugin's. Every change in the vault is written into it at once. When the file is " +
        'changed outside Obsidian (sync, git, an editor), "Reload from file" applies it to the vault. Installing ' +
        "or removing a plugin always asks first.",
    });
    this.toggle("Write the vault's settings into the file, and reload it on request.", "setupEnabled");
    new Setting(containerEl)
      .setName(SETTING_NAMES.settingsFile)
      .setDesc("A .yml file, path from the vault root. Applied when you leave the field.")
      .addText(t => {
        t.setValue(this.fileDraft ?? this.plugin.settings.settingsFile).onChange(v => {
          this.fileDraft = v;
        });
        t.inputEl.addEventListener("blur", () => this.commitFile());
      });
    this.toggle(
      'Plugins the file lists with "source: community" are updated to their latest version a minute after Obsidian ' +
        'starts and once a day, as "Check for updates" and "Update all" under Community plugins do. One with a ' +
        '"version:" in the file stays at it. The file\'s GitHub plugins are installed and updated by BRAT.',
      "autoUpdate",
    );
    this.statusEl = containerEl.createDiv();
    this.showStatus();
  }

  /** Draws the status again (the vault setup calls it when it changes); nothing while the tab isn't shown. */
  showStatus() {
    const el = this.statusEl;
    if (!el?.isConnected) return;
    el.empty();
    const setup = this.plugin.setup;
    const st = setup.status;
    const path = this.plugin.settings.settingsFile;
    const status = new Setting(el).setName("Status");
    const lines: string[] = [];
    if (st.file === "off") lines.push("Off.");
    else if (st.file === "missing") lines.push(`There is no file at ${path}.`);
    else {
      if (st.outside) lines.push(`${path} changed outside Obsidian since it was last applied here.`);
      const d = st.differences;
      lines.push(
        d.length
          ? `The vault differs from the file in ${d.length}: ${d.slice(0, 5).join("; ")}${d.length > 5 ? "…" : ""}`
          : "The vault matches the file.",
      );
      if (st.install.length) lines.push(`To install: ${st.install.join(", ")}.`);
      if (st.uninstall.length) lines.push(`To remove: ${st.uninstall.join(", ")}.`);
      for (const e of st.errors)
        lines.push(`Line ${e.at.line}${e.at.name ? ` (${e.at.name})` : ""} isn't used: ${e.message}`);
    }
    status.setDesc(lines.join("\n"));
    status.descEl.addClass("editor-defaults-status");
    const redraw = () => this.showStatus();
    if (st.file === "missing")
      status.addButton(b =>
        b
          .setButtonText("Create from the default")
          .setCta()
          .onClick(() => void setup.create().then(redraw)),
      );
    else if (st.file === "ok") {
      const pending = st.outside || st.differences.length > 0 || st.install.length > 0 || st.uninstall.length > 0;
      status.addButton(b => {
        b.setButtonText("Reload from file")
          .setTooltip(`Apply ${path} to the vault: its plugins and every setting it lists`)
          .onClick(() => void setup.reload().then(redraw));
        if (pending) b.setCta();
      });
      status.addButton(b =>
        b
          .setButtonText("Update file from vault")
          .setTooltip(`Write this vault's plugins and settings into ${path}`)
          .onClick(() => void setup.updateFileFromVault().then(redraw)),
      );
      if (!Platform.isMobile)
        status.addButton(b => b.setButtonText("Open the file").onClick(() => this.plugin.openSettingsFile()));
    }
  }
}

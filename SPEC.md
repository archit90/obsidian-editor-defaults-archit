# Editor Defaults (Archit): specification

This document describes the plugin as it is now; `README.md` is the user guide and `TEST-CASES.md` the test
catalogue. **Keeping this current:** every change updates this document in the same commit. There is no change
log: git history has the past, this document the present.

Plugin id `editor-defaults-archit` (until 2026-11-08 `obsidian-editor-defaults`, display name Editor Defaults); repo `archit90/obsidian-editor-defaults-archit`. A personal plugin: it keeps the author's vaults' plugins and settings in a settings file and adds a few editor behaviours; it's published only so BRAT can install it.

## Behaviour

Two parts: the **vault setup**, which keeps the vault's plugins and settings in step with a settings file, and three
**editor behaviours** for links and dates.

### The vault setup

The settings file (`vault-settings.yml` at the vault root by default; the "Settings file" setting) says which plugins
the vault has, where each comes from, whether it's on, and every setting that differs from its default: Obsidian's,
the core plugins', the hotkeys, the property types, the CSS snippets, a core plugin's config file and each plugin's.
Comments say why.

- **The file follows the vault, always.** Any change to a setting the file covers is written into it within about a
  second, whoever made it: the Settings window (any tab: Files and links, Appearance, Core plugins, Hotkeys,
  Community plugins, a plugin's own tab), a property type set from a note's property menu, another plugin, a synced
  `app.json` / `hotkeys.json` / `data.json`, a snippet file. A key that's new is added; a setting set back to its
  default is taken out (the file holds only what differs from the defaults). A plugin turned on or off gets
  `state: enabled / disabled`, one uninstalled gets `state: uninstalled`, one installed gets an entry of its own (at
  the end of `plugins:`). Only the values that changed are rewritten: comments, blank lines and key order stay. A
  change made in Settings (or up to 3 s after it closes: plugins save a moment later) gets a notice saying what was
  saved; other changes are written silently.
- **The vault follows the file only when asked.** "Reload from file" (in the plugin's settings, in the notices below,
  or the command "Reload from the settings file") applies the whole file: every entry's values are written where the
  vault differs, plugins are turned on or off, installed or removed. Nothing is applied by itself: not at start, not
  when the file changes.
- **An outside change waits.** When the file changes on disk and the text isn't what the plugin last wrote (sync, git,
  an editor), it's read and the plugin's settings show "changed outside Obsidian" with "Reload from file"
  highlighted; one notice offers the same button (once the Settings window is closed: trusting a new vault's
  plugins opens it, and a notice would close with it). Changes in the vault are still written into the file meanwhile,
  beside the outside change, which keeps waiting. Whether the file has changes this device hasn't applied is kept
  in the vault's local storage (the file's path and a fingerprint of its text, from the last reload or write here),
  so a file changed while Obsidian was closed (or the plugin was off) waits too, with a notice at start.
  A fingerprint that doesn't match while the vault already is what the file says (one lost when Obsidian was
  killed or crashed before the browser stored it) is taken as applied and stored again, silently.
- **At start**, a vault that differs from the file it last applied (changed while Obsidian was closed) gets a notice
  with the same button, and the status lists what differs. "Update file from vault" takes the vault's side instead.
- **Installing and removing ask first.** A reload that would install a plugin the file lists, or remove one with
  `state: uninstalled`, opens a dialog first: "Apply and install" (or "… and remove"), "Apply the settings only", or
  "Cancel".
- **Installing** uses Obsidian's own installer (`installPlugin`, which also checks Obsidian's block list) with the
  plugin's release: for `source: community`, the version in its repo's `manifest.json` (the repo comes from
  Obsidian's `community-plugins.json`), as Obsidian installs it; for `source: github:<owner>/<repo>`, its latest
  release, as BRAT does; `version:` pins one. A download that fails is tried once more. The plugin is then loaded
  once without settings to measure its **defaults** (its settings object, or the `data.json` it writes while
  loading), which are kept in `plugin-defaults.json` next to this plugin's `data.json` so that settings set back to
  the default can be taken out of the file later. Then the file's settings are written and the plugin is enabled
  (or left off, for `state: disabled`).
- **Applying a plugin's settings:** they're merged into its `data.json` (objects key by key; a list or a value
  replaces it; keys the file doesn't list stay as they are). A plugin that's running gets them through its
  `onExternalSettingsChange` if it has one; otherwise it's turned off, written and turned on again, so it can't save
  its old settings over them. One that's installed but off just gets the file. For 3 s after a reload (or an
  install or update) wrote a plugin's settings or a config file, changes to that same file are only noted, not
  written into the file: they're plugins saving what they were just given, often with their defaults. Changes to anything else are written as
  always.
- **CSS snippets:** each `.obsidian/snippets/<name>.css` is `<name>: { enabled, css }` under `snippets:`, its CSS as
  a `|` block. A reload writes the file and turns the snippet on or off through Obsidian's theme manager, so it takes
  effect at once. A snippet the file doesn't list is left alone. `enabledCssSnippets` (in `appearance.json`) belongs
  to `snippets:`, never to `app:`; `cssTheme` in `app:` is applied through the theme manager too.
- **BRAT:** every entry with a `github:` source (also this plugin's) is added to BRAT's list (`pluginList` and
  `pluginSubListFrozenVersion`, version `latest` or the pin), so BRAT updates it. BRAT's own lists are never taken
  into the file. GitHub plugins are installed by BRAT when it runs; a file with GitHub plugins to install and no
  BRAT installs BRAT first and gives it an entry.
- **Community plugins are kept up to date** ("Update community plugins automatically", on by default): a minute
  after start and once a day, the file's `source: community` plugins without a `version:` are updated to their
  newest release for this Obsidian, as "Check for updates" and "Update all" do (a running plugin is restarted).
  Not on a device where the file was never applied or written. The command "Update community plugins now" does it
  at once.
- **One thing at a time:** reloads, checks, updates and writes run one after another; a change that comes in while a
  reload runs gets a check of its own right after (against the vault as it was before the reload).
- **An entry that can't be used** (a wrong value, an unknown key in a plugin's entry, a snippet without CSS) is
  skipped by a reload, the rest still applies, and one notice per error names its line. It's never overwritten by
  the vault's values: it stays as written until it's fixed. **A YAML error** (or a top level other than `obsidian:`
  and `plugins:`) makes the whole file unusable: a reload says so and applies nothing, and the vault's changes
  aren't written into it until it's fixed (one notice). The tab lists the errors.
- **No file: the default is made.** At start, when the "Settings file" setting points somewhere new, or with "Create
  from the default", a vault without the file gets the one bundled with the plugin (`src/vault-settings.yml`: the
  author's setup). Nothing is applied: a notice offers "Reload from file", or "Update file from vault" to make it
  this vault's own. A file deleted while Obsidian runs isn't made again until then; meanwhile nothing is written.
- **"Update file from vault"** (a button, and the command "Update the settings file from this vault") writes the
  vault into the file: `app`, `core-plugins`, `hotkeys`, `property-types` and `snippets` whole (what differs from
  the defaults; a core-plugins rule with `onlyWith` keeps its form); every installed plugin (an entry for one the
  file doesn't list; `state: uninstalled` for a listed one that isn't installed); a plugin's settings whole when its
  defaults are known, else the keys the file lists; a config file's, the keys it lists. The file then counts as
  applied on this device.
- **Ignored keys:** `previousRelease` (a plugin's note of the last version it saw) is never taken into the file; a
  plugin entry's `ignore:` lists more. The file never holds this plugin's `settingsFile` and `setupEnabled`: which
  file to read is each device's own.

### The file's format

```yaml
# Comments say why; they're kept when the plugin writes the file.
obsidian:
  # Links are written as the full path from the vault root.
  app:
    newLinkFormat: absolute
  hotkeys:
    app:go-back: [Mod+Alt+ArrowLeft, "Mod+["]
  snippets:
    wide-tables:
      enabled: true
      css: |
        .markdown-rendered table { width: 100%; }

plugins:
  # Templates live in _t/.
  templater-obsidian:
    source: community
    settings:
      templates_folder: _t
```

| Entry                       | Holds                                                                                                                                                                                                                                            | Its values                                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plugins: <id>:`            | a community plugin: `source` (`community`, default, or `github:<owner>/<repo>`), `state` (`enabled`, default, `disabled`, `uninstalled`), `version` (a pinned release, in quotes), `ignore` (keys never taken in), `only` (`desktop` / `mobile`) | `settings:`, merged into its `data.json` (left out when empty)                                                                                       |
| `obsidian: app:`            | `app.json` and `appearance.json` (but `enabledCssSnippets`)                                                                                                                                                                                      | key: value                                                                                                                                           |
| `obsidian: core-plugins:`   | core plugins on or off                                                                                                                                                                                                                           | `id: true/false`, or `id: { enabled: false, onlyWith: <plugin id> }` for one a community plugin replaces (kept so only while that plugin is enabled) |
| `obsidian: hotkeys:`        | hotkeys by command id                                                                                                                                                                                                                            | `app:go-back: [Mod+Alt+ArrowLeft, "Mod+["]`; `[]` for none. A hotkey for a plugin that isn't installed is saved and works once it is                 |
| `obsidian: property-types:` | `types.json`                                                                                                                                                                                                                                     | `name: date`                                                                                                                                         |
| `obsidian: snippets:`       | the CSS snippets                                                                                                                                                                                                                                 | `<name>: { enabled: true/false, css: \| <its CSS> }`                                                                                                 |
| `obsidian: <name>:`         | `.obsidian/<name>.json`, a core plugin's settings (`canvas`…)                                                                                                                                                                                    | key: value; also given to the running core plugin                                                                                                    |

A plugin entry with `only: desktop` or `only: mobile` applies on that kind of device only. Lists of plain values are
written in brackets, text with line breaks as a `|` block; an entry new to the file goes at the end of its section.

### Editor behaviours

- **`[[path]]` without alias.** Picking a note from Obsidian's `[[` (or `![[`) dropdown, in the editor or in a
  property field, inserts `[[path]]`, not `[[path|name]]`, however the pick is taken (Enter, Tab, click, or `#` / `^`
  to go on to a heading or block). Only the alias Obsidian adds itself (the note name) is removed; an alias you
  typed, or one of the note's aliases you picked, stays (decision 1). Works with absolute and relative link formats,
  and in tables (Live Preview cells and source-mode rows). Other suggesters (tags, slash commands, every plugin's)
  are never changed.
- **Heading and block links use the path from the vault root** while "New link format" is "Absolute path in vault"
  (Obsidian keeps the note name as typed for those; decision 4).
- **Dates in properties as `YYYY-MM-DD`.** Date properties show and take `YYYY-MM-DD`, Date & time properties
  `YYYY-MM-DD HH:mm:ss`, instead of the system's locale format. The note keeps Obsidian's stored format
  (`YYYY-MM-DDTHH:mm:ss`), which Dataview and Bases read. Text that isn't strictly that format is outlined red while
  you type; when you leave the field it isn't saved, the field goes back to the stored value, and a notice says the
  text wasn't a valid date (decision 2). A calendar button (keyboard-accessible) opens the native picker next to the
  field and writes ISO back; a time picked without seconds gets `:00`. After a value is saved, the field shows it as
  stored (decision 5). At start the fields are drawn this way from the first; turning the setting (or the plugin) on
  or off while Obsidian runs redraws the date fields of open notes, cards, the File properties view and Bases tabs at
  once (Bases embedded in a note: on reopening).
- **Hotkey clashes** are warned about, never fixed: when another command has one of the hotkeys the settings file
  sets (its own or its default; Mod is Ctrl, Cmd on macOS and iOS), a notice names both and points to Settings →
  Hotkeys, at load and when hotkeys change, once per clash per session (decision 3). Two commands that both have it
  in the file are one clash.

## Settings

| Setting                                                  | Effect                                                                                                                                                                                                                       |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Insert `[[path]]` without alias                          | The first behaviour above. On by default.                                                                                                                                                                                    |
| Heading and block links use the path from the vault root | The second. On by default.                                                                                                                                                                                                   |
| Dates in properties as YYYY-MM-DD                        | The third. On by default.                                                                                                                                                                                                    |
| Keep the vault's settings in the settings file           | The vault setup. On by default; off, nothing is written into the file or reloaded from it.                                                                                                                                   |
| Settings file                                            | The file's path (`vault-settings.yml`, at the vault root; a `.yml` or `.yaml` file in the vault), applied when you leave the field. Per device: never in the file. An earlier build's `setupNote` in `data.json` is ignored. |
| Update community plugins automatically                   | See "Community plugins are kept up to date". On by default.                                                                                                                                                                  |

Below them, **Status** says whether the file changed outside Obsidian since it was last applied here, whether the
vault matches it (or what differs), what a reload would install or remove, and which entries aren't used, with
"Reload from file" (highlighted when there's something to apply), "Update file from vault" and, on desktop, "Open the
file" (in the system's app for YAML: Obsidian has no editor for it); "Create from the default" when there is no file.
It's redrawn as soon as anything changes. These settings are this plugin's `data.json`; when it changes on disk
(another device, through sync) the new settings are used at once. The first three, and the updates, can also be set
in the file (`plugins: editor-defaults-archit: settings:`).

**Commands:** Reload from the settings file (also makes a missing file from the default) · Show what differs from the
settings file · Update the settings file from this vault · Update community plugins now · Open the settings file.

## Working with other plugins

None is needed, and none is imported or called. The vault setup acts on other plugins only through Obsidian (its
installer, enabling and disabling, their `data.json`, an `onExternalSettingsChange` they have) and BRAT through its
settings; the editor behaviours act on Obsidian's own editors and property fields.

- **Any community plugin** the file lists: installed, turned on or off, and given its settings as above. A plugin
  that keeps a setting outside `data.json` (in local storage or a file of its own) isn't covered there.
- **BRAT** (`obsidian42-brat`): GitHub entries are added to its lists, and it installs them when it runs. Without
  it, a reload installs it first.
- **Templater** (`templater-obsidian`): `templates: { enabled: false, onlyWith: templater-obsidian }` keeps core
  Templates off only while Templater is enabled; its hotkeys are written by command id whether it's installed or not.
  Tests with it: A6, C3t, D2, D3, D10t; without it: A6b, C3n, C3ts, D10.
- **Backlinks Full View** (`backlinks-full-view`): the same for core Backlinks (`onlyWith: backlinks-full-view`).
  Tests: C2 (with it), C2s (simulated), C2n (without).
- **Editor Multiple Lanes** (`editor-multiple-lanes`): its cards are ordinary MarkdownViews in a lanes tab, so `[[`
  picks, property picks and date fields work there as in a tab, and Alt+N reaches Obsidian's hotkeys from a card. The
  e2e suite keeps its "tab" cases in normal tabs with one routing exception (Lanes' test API:
  `settings.routeExceptions`, then `settingsChanged("routing")`), saved before and put back after. Tests with it:
  E1-lanes, E13-lanes-src, F1-lanes, F10-lanes, D2-lanes and D3-lanes.
- **Editor Outliner** (`editor-outliner`): nothing in common. Its keys are a CodeMirror keymap, not Obsidian hotkeys.
- **Core plugins:** Bases (Bases tables' date cells get the ISO fields), Properties (the File properties view gets
  them), Canvas (its cards work as in a tab; `obsidian: canvas:` sets its config file). Themes and snippets go through
  Obsidian's theme manager (`app.customCss`).
- **Patches:** Editor Defaults (Archit) patches only Obsidian's own objects, and undoes it on unload: the `[[` link
  suggester's `selectSuggestion`, the property-value link suggester's prototype, the date / date & time property
  widgets' `render`, `hotkeyManager.save` (to see hotkey changes), the Settings window's `onClose` (to know a change
  came from there, for its notice) and `metadataTypeManager.setType` / `unsetType` (a property type set from a note).
- **Sync** (Obsidian Sync, Self-hosted LiveSync, git): the file syncs like any file, so a change on one device
  reaches the others through it, where it waits for "Reload from file". Config files that change on disk are written
  into the file like any other change.

## Decisions

Numbered so `TEST-CASES.md` can cite them ("decision 3").

- **1. Only Obsidian's own alias goes.** "Insert `[[path]]` without alias" removes an alias only on a note pick (not
  on heading, block or alias picks) and only when it is the note's name, which is what Obsidian adds.
- **2. Strict ISO dates.** Anything but `YYYY-MM-DD` (date & time: `YYYY-MM-DD HH:mm` or `HH:mm:ss`, with a space or
  `T`) is outlined red while typed and isn't saved.
- **3. Hotkey clashes are warned about, never fixed.**
- **4. Heading and block paths follow the link format:** only while new links use absolute paths.
- **5. Date & time fields show seconds.**
- **6. Core plugins with a replacement** are kept off only while the replacing plugin is loaded (`onlyWith`).
- **7. Nothing is put back.** The file follows every change in the vault, whoever made it, so there's nothing to
  fight over (an earlier version put changes made outside Settings back, within fight limits).
- **8. The vault follows the file only on "Reload from file".** An outside change to the file (sync, git, an editor)
  is shown and waits; installs and removals ask on top.
- **9. Only what differs from the defaults** is in the file: a setting set back to its default leaves it.
- **10. The file's location is per device:** `settingsFile` and `setupEnabled` are never in it.
- **11. The plugin carries the default file** (`src/vault-settings.yml`), so a vault without one starts from the
  author's setup; changing the default means changing that file and releasing the plugin.
- **12. YAML, with comments kept.** The file is plain YAML (`vault-settings.yml`, read and written with the `yaml`
  package, bundled), so it can be edited and diffed outside Obsidian; the plugin rewrites only the values that
  changed. An earlier version's settings note (`Vault settings.md`) isn't read or converted.

## Known limits

- **Plugins that keep state in `data.json`** (counters, recent lists, a library) have it written into the file too,
  each time they save it, unless their entry's `ignore:` names those keys.
- **Who made a change** only decides whether a notice says it was saved: during or up to 3 s after the Settings
  window, or a property type set from a note.
- **Right after a reload** (3 s), a change to a plugin's settings or a config file the reload itself wrote isn't
  written into the file (it's taken for the plugin saving what it was given).
- **Defaults are known** for plugins the setup installed (measured then) and for this plugin. For one installed
  another way, a setting set back to its default stays in the file with its default value, and "Update file from
  vault" takes only the keys its entry lists. Tasks and Style Settings keep their settings where the measurement
  can't see them.
- **Deleting an entry from the file** doesn't remove or reset anything at the next reload (an installed plugin with
  no entry, a snippet the file doesn't list are left alone); `state: uninstalled` removes a plugin. A theme
  (`cssTheme`) is applied by name: installing the theme itself isn't covered.
- **A plugin turned off and on** to get new settings (one without `onExternalSettingsChange`) closes its views for a
  moment.
- **Core plugins' `core-plugins.json` changed on disk** is applied at the next start (Obsidian doesn't reload it).
- **BRAT names repositories, not ids:** a plugin installed with BRAT outside the file is recognised as `github:` only
  when its repository is named `<id>` or `obsidian-<id>`; otherwise its new entry says `community`.
- A pick from the `[[` dropdown is two undo steps (Obsidian's insertion, then the fix).
- Bases embedded in a note redraw their date cells on reopening. The OS date picker popup (F9) is checked by hand.

## Development

- **Repository:** this folder is the whole repo. `package.json` (scripts and tool versions), `tsconfig.json`
  (strict, `noImplicitOverride`, `noUnusedLocals`), `eslint.config.mjs`, `.prettierrc`, `.editorconfig`,
  `.gitattributes`, `esbuild.config.mjs` (`src/main.ts` → `main.js`, not minified; `npm run dev` rebuilds on save
  with an inline source map) and `vitest.config.mts`. `main.js` is built, never committed.
- **`npm run check`:** format check, lint, typecheck, unit tests (vitest, including `test/typing.test.ts`), build,
  and a smoke load of the bundle (`test/smoke.cjs`, with stubs for `obsidian` and `@codemirror/language`). It must
  pass before a commit or a release; CI (`.github/workflows/ci.yml`) runs it on every push.
- **Typing:** no untyped code. `noImplicitAny` (strict) in TypeScript; ESLint fails any explicit `any` (tests
  included) and `@ts-ignore` / `@ts-nocheck` / an undescribed `@ts-expect-error`. Obsidian internals are typed
  in `src/types/*.d.ts` or taken as `unknown` and narrowed. An `any` that can't be avoided carries
  `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- <reason>`; `test/typing.test.ts` fails
  any `eslint-disable` without its rules and a reason after `--`.
- **Code layout:** source in `src/` modules, with the pure logic kept free of Obsidian imports so it can be
  unit-tested (`test/obsidian-stub.ts` stands in for `obsidian`). Patches of Obsidian methods use
  `monkey-around` and are registered with the plugin, so they come off on unload. The vault setup is in `src/setup/`: `file.ts` (the
  file's entries as text, and edits that keep comments, with the `yaml` package), `model.ts` (the entries checked and
  typed), `json.ts` (merge, diff, capture), `hotkeys.ts`, `versions.ts`,
  all pure; `src/vault-settings.yml` is the bundled default file (esbuild's text loader; vitest loads it the same way, and a
  unit test checks it parses without errors); `targets.ts` (where each kind of block lives in the vault), `setup.ts` (applying, watching, taking changes
  in) and `modal.ts` use Obsidian. `styles.css` holds the date fields' picker layout and the status line.
- **Internals:** every Obsidian internal used was checked against Obsidian 1.15.0's `app.js` and `app.css`; the
  theme manager (`app.customCss`: `enabledSnippets`, `setCssEnabledStatus`, `readSnippets`, `setTheme`) and
  `app.openWithDefaultApp` against 1.15.1's. `minAppVersion` is 1.15.0. A new Obsidian version means re-checking them.
- **Versions and releases:** the version is 0.1.0, and releases bump the patch version only (0.1.0 → 0.1.1 …);
  the minor and major stay. `npm run release` (= `npm version patch`) bumps `package.json`, then
  `scripts/version-bump.mjs` copies the version into `manifest.json` and `versions.json`; npm commits and tags it
  (tag = the version, no `v`, `.npmrc`). `scripts/version-bump.mjs` refuses a new minor or major version (and puts
  `package.json` back) unless it's asked for with `ALLOW_MINOR_BUMP=1 npm version minor|major`. `git push
--follow-tags` runs `.github/workflows/release.yml`: `npm run check`, a check that the tag is the manifest
  version, then a GitHub release with `main.js`, `manifest.json` and `styles.css`, which BRAT installs.
  `isDesktopOnly` is false.
- **Trying a build in a vault:** `npm run deploy -- <vault> …` (or `OBSIDIAN_VAULTS`) builds and copies `main.js`,
  `manifest.json` and `styles.css` into each vault that already has the plugin (`--install` adds it); `data.json`
  is never touched. Reload the plugin in Obsidian afterwards.
- **End-to-end tests:** `e2e/sandbox.sh start|stop|restart|reset|deploy|shot|status <n>` runs a throwaway Obsidian
  (`OBS_APP`, default the 1.15.0 AppImage) on its own Xvfb display `:110+n` (never on your screen), with its own
  profile, its own vault in `.sandbox/sb<n>/` (git-ignored) and the DevTools port `9310+n`. The vault is a fresh
  empty one with only this plugin, plus any plugins in `OBS_PLUGINS` (built folders or GitHub releases, separated by
  `:`) to test them together; or a copy of `OBS_VAULT` (e.g. a big test vault). Every start installs the current
  build; `stop` closes the window as a user quits (killed after 8 s), so the browser keeps its local storage. The
  suite in `e2e/` drives it over the DevTools protocol (`e2e/cdp.mjs`) with real key and mouse input.
  Needs Xvfb, rsync, curl, node and ImageMagick.
  - This plugin's sandbox is 2 (port 9312). `npm run e2e` (`e2e/run.mjs [--filter <id-regex>]`) runs the catalogue;
    `npm run e2e:restart` (`e2e/restart.sh`) the restart case A1, and `npm run e2e:fresh` the fresh-vault case A1b
    (it resets the sandbox). `e2e/a1-check.mjs` checks them, console errors included (`Runtime.enable` replays the
    ones logged before it connected).
  - Fixtures (`e2e/fixtures.mjs`, all under `_test/`) are written on disk by `e2e/make-vault.mjs` when the sandbox
    makes its vault (with their property types, and Templater's templates folder when it's installed without
    settings), and created if missing by the runner's prepare step. A copy of a real vault only gains these paths.
    Among them is the suite's settings file, `_test/ed-settings.yml` (the plugin's "Settings file" in the sandbox),
    which the runner writes back and reloads after any case that changed it.
  - A case that needs another plugin says so (`needs`) and is skipped without it; `E2E_REQUIRE=<id>,<id>` makes that
    a failure. A case about life without a plugin (`unless`) is skipped while it's loaded. The runner exits 1 on a
    failed case, a console error from this plugin, or a vault left out of its defaults.

## Verification status

- **End-to-end, alone** (2026-11-29, a fresh vault with only this plugin and the suite's settings file:
  `npm run build && e2e/sandbox.sh reset 2 && npm run e2e`): 83 of the 101 cases run, all pass, no console error;
  the 18 others need Templater, Backlinks Full View, Editor Multiple Lanes or BRAT. The restart A1 (drift while
  closed: nothing applied, the notice's Reload from file puts it back) and the fresh vault A1b (the notice, then
  nothing changed at the next start) pass. The S cases install, turn off and remove a real community plugin (Hider)
  from its GitHub release, and BRAT for a GitHub one.
- **End-to-end, together:** not run since the settings file replaced the note (last together run, 2026-11-09, was
  of the note version).
- **Unit tests** (`npm run check`): 63, for the pure logic (the file's entries and comment-keeping edits, the entry
  checks, JSON merge / diff / capture, hotkey strings and clashes, link fixes, ISO dates, versions, settings).
- **By hand:** the OS date picker popup (F9).

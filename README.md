# Editor Defaults (Archit)

> **This is a personal plugin.** It enforces the conventions of my own vaults and is published only so I can
> install it with BRAT on my devices. It's built around my own setup and note system, so it may not suit
> anyone else, and I don't take feature requests for it.

It does two things.

**It keeps the vault's setup in a settings file** (`vault-settings.yml` at the vault root): which plugins the vault
has, where each comes from, whether it's on, and every setting that differs from its default (Obsidian's, the core
plugins', the hotkeys, the property types, the CSS snippets and each plugin's), with the reasons in comments:

```yaml
obsidian:
  # Attachments go to u/.
  app:
    attachmentFolderPath: u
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

- **The file always matches the vault.** Every change (in Settings, by another plugin, through sync) is written
  into it at once; a setting set back to its default leaves it. Comments are kept.
- **Changed outside Obsidian** (sync, git, an editor), the file waits: the plugin's settings say so, and **Reload
  from file** applies all of it to the vault: settings, snippets, plugins turned on or off. A plugin the file lists
  that isn't installed is installed from its release after one click (a GitHub one through BRAT, which keeps it
  updated); community plugins are kept at their latest release.
- **Update file from vault** does the opposite: the file takes this vault's plugins and settings.
- No file yet? The plugin makes its default one (my setup, bundled in the plugin); nothing is applied until you
  reload it.

**And three editor behaviours** (each can be turned off):

- Picking a note from `[[` inserts `[[path]]` without Obsidian's `|name` alias.
- Heading and block links get the path from the vault root too, while links use absolute paths.
- Date properties show and take `YYYY-MM-DD` (and `YYYY-MM-DD HH:mm:ss`) instead of the system's locale format.

`SPEC.md` has the details: the entries, the rules, the limits.

## Sample vault

`sample-vaults/sample-vault.zip` is a new vault of my note system, with one sample note of each kind and only this
plugin installed. Unzip it and open "Sample vault" in Obsidian: after you trust its plugins, this plugin writes its
`vault-settings.yml`; "Reload from file" in its notice (or its settings) installs the other plugins and applies
their settings.

## Install with BRAT

BRAT → **Add beta plugin** → `archit90/obsidian-editor-defaults-archit` → Add plugin, then enable **Editor Defaults (Archit)** in Community plugins.

## Building

```sh
npm install
npm run build                    # main.js
npm test                         # unit tests
npm run check                    # format, lint, typecheck, unit tests, build, smoke load: before every commit
npm run deploy -- <vault> …      # build and copy into vaults that have the plugin installed (--install adds it)
```

Releasing: `npm run release` bumps the patch version only (0.1.0 → 0.1.1 …) in `package.json`, `manifest.json`
and `versions.json` and tags the commit with it; `git push --follow-tags` then runs the release workflow, which
checks, builds and publishes the GitHub release BRAT installs from. A new minor or major version is a deliberate
choice: `ALLOW_MINOR_BUMP=1 npm version minor`.

End-to-end tests run in a throwaway Obsidian (sandbox 2: `e2e/sandbox.sh`, see `SPEC.md`, Development):
`npm run build && e2e/sandbox.sh reset 2 && npm run e2e`, then `npm run e2e:restart`. The cases are in `TEST-CASES.md`.

## Licence

MIT

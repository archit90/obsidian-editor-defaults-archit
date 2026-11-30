import { describe, expect, it } from "vitest";
import { DEFAULTS, parseSettings, SETTING_NAMES } from "./settings";

describe("parseSettings (data.json)", () => {
  it("gives the defaults for nothing saved or something that isn't an object", () => {
    for (const raw of [null, undefined, "x", 3, []]) expect(parseSettings(raw)).toEqual(DEFAULTS);
  });
  it("takes the saved values over the defaults (an older data.json with fewer keys)", () => {
    expect(parseSettings({ stripAlias: false })).toEqual({ ...DEFAULTS, stripAlias: false });
    expect(DEFAULTS.autoUpdate).toBe(true);
    expect(parseSettings({ autoUpdate: false }).autoUpdate).toBe(false);
    expect(parseSettings({ settingsFile: "x/setup.yaml", isoDates: false })).toEqual({
      ...DEFAULTS,
      settingsFile: "x/setup.yaml",
      isoDates: false,
    });
  });
  it("ignores unknown keys and values of the wrong type", () => {
    expect(parseSettings({ stripAlias: "no", settingsFile: 5, other: true })).toEqual(DEFAULTS);
    // an older version's settings (the enforce toggles, the settings note) are ignored
    expect(parseSettings({ forceTrash: false, attachmentFolder: "u" })).toEqual(DEFAULTS);
    expect(parseSettings({ setupNote: "x/Setup.md" })).toEqual(DEFAULTS);
    expect(DEFAULTS.settingsFile).toBe("vault-settings.yml");
    // the file must be YAML, inside the vault
    for (const bad of ["x/Setup.md", "x/setup", "/etc/x.yml", "../x.yml"])
      expect(parseSettings({ settingsFile: bad }).settingsFile).toBe(DEFAULTS.settingsFile);
  });
});

describe("setting names", () => {
  it("name every setting", () => {
    expect(Object.keys(SETTING_NAMES).sort()).toEqual(Object.keys(DEFAULTS).sort());
  });
});

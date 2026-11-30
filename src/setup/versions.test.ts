import { describe, expect, it } from "vitest";
import { pickVersion, versionLess } from "./versions";

describe("versionLess", () => {
  it("compares the numbers, not the text", () => {
    expect(versionLess("2.26.0", "2.27.0")).toBe(true);
    expect(versionLess("2.9.0", "2.10.0")).toBe(true);
    expect(versionLess("1.5", "1.5.1")).toBe(true);
    expect(versionLess("2.27.0", "2.27.0")).toBe(false);
    expect(versionLess("2.27.0", "2.26.9")).toBe(false);
    expect(versionLess("1.0", "1.0.0")).toBe(false);
  });
  it("puts a pre-release before its release, and text that isn't a version before any version", () => {
    expect(versionLess("1.2.0-beta.1", "1.2.0")).toBe(true);
    expect(versionLess("1.2.0", "1.2.0-beta.1")).toBe(false);
    expect(versionLess("", "0.0.1")).toBe(true);
    expect(versionLess("1.0.0", "next")).toBe(false);
  });
});

describe("pickVersion", () => {
  it("takes the manifest's version when this Obsidian runs it", () => {
    expect(pickVersion({ version: "2.27.0", minAppVersion: "1.5.0" }, null, "1.15.0")).toBe("2.27.0");
    expect(pickVersion({ version: "2.27.0", minAppVersion: "1.15.0" }, null, "1.15.0")).toBe("2.27.0");
    expect(pickVersion({ version: "0.3.0" }, null, "1.15.0")).toBe("0.3.0");
  });
  it("falls back to the newest release in versions.json this Obsidian runs", () => {
    const versions = { "1.0.0": "0.15.0", "1.9.0": "1.4.0", "1.10.0": "1.12.0", "2.0.0": "1.16.0", odd: 5 };
    expect(pickVersion({ version: "2.0.0", minAppVersion: "1.16.0" }, versions, "1.15.0")).toBe("1.10.0");
    expect(pickVersion({ version: "2.0.0", minAppVersion: "1.16.0" }, versions, "1.3.0")).toBe("1.0.0");
  });
  it("gives nothing when no release runs here", () => {
    expect(pickVersion({ version: "2.0.0", minAppVersion: "1.16.0" }, null, "1.15.0")).toBeNull();
    expect(pickVersion({ version: "2.0.0", minAppVersion: "1.16.0" }, { "2.0.0": "1.16.0" }, "1.15.0")).toBeNull();
  });
});

// Plugin versions as Obsidian's "Check for updates" reads them: which release of a community plugin this Obsidian
// can run, and whether it's newer than the installed one. Pure.

/** A version's numbers and whether it has a pre-release suffix (`1.2.0-beta.1`). Null for text that isn't a version. */
function parse(v: string): { nums: number[]; pre: boolean } | null {
  const m = /^v?(\d+(?:\.\d+)*)(.*)$/.exec(v.trim());
  if (!m) return null;
  return { nums: (m[1] ?? "").split(".").map(Number), pre: /^-/.test(m[2] ?? "") };
}

/** Whether version `a` is older than `b`. Something that isn't a version is older than any version. */
export function versionLess(a: string, b: string): boolean {
  const x = parse(b);
  if (!x) return false;
  const y = parse(a);
  if (!y) return true;
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (y.nums[i] ?? 0) - (x.nums[i] ?? 0);
    if (d) return d < 0;
  }
  return y.pre && !x.pre;
}

/**
 * The release of a plugin to install on Obsidian `appVersion`: the one its `manifest.json` names, or, when that one
 * needs a newer Obsidian, the newest in its `versions.json` (release → the Obsidian it needs) that this one can run.
 * Null when there is none.
 */
export function pickVersion(
  manifest: { version: string; minAppVersion?: string },
  versions: Record<string, unknown> | null,
  appVersion: string,
): string | null {
  if (!manifest.minAppVersion || !versionLess(appVersion, manifest.minAppVersion)) return manifest.version;
  let best: string | null = null;
  for (const [release, needs] of Object.entries(versions ?? {})) {
    if (typeof needs !== "string" || versionLess(appVersion, needs)) continue;
    if (!best || versionLess(best, release)) best = release;
  }
  return best;
}

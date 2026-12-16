import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/main/settings";
import {
  PREFERENCES_FORMAT,
  PREFERENCE_KEYS,
  buildPreferencesExport,
  defaultPreferences,
  parsePreferencesImport,
  pickPreferences,
  readPreferencesFile,
} from "../src/main/preferences";

const dirs: string[] = [];

function writeTempPrefs(payload: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-prefs-telemetry-"));
  dirs.push(dir);
  const file = join(dir, "prefs.json");
  writeFileSync(file, JSON.stringify(payload), "utf8");
  return file;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("preferences telemetry guard", () => {
  it("excludes telemetry from PREFERENCE_KEYS, pickPreferences, defaultPreferences, and exports", () => {
    expect((PREFERENCE_KEYS as readonly string[])).not.toContain("telemetry");
    const picked = pickPreferences({ ...DEFAULT_SETTINGS, telemetry: true }) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(picked, "telemetry")).toBe(false);

    const defaults = defaultPreferences() as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(defaults, "telemetry")).toBe(false);

    const exported = buildPreferencesExport({ ...DEFAULT_SETTINGS, telemetry: true }, "0.2.0", "2026-12-16T00:00:00.000Z");
    expect(Object.prototype.hasOwnProperty.call(exported.preferences, "telemetry")).toBe(false);
  });

  it("rejects a backup that only contains telemetry: true", () => {
    const parsed = parsePreferencesImport({
      format: PREFERENCES_FORMAT,
      appVersion: "0.1.0",
      exportedAt: "2026-10-30T00:00:00.000Z",
      preferences: { telemetry: true },
    });
    expect(parsed).toEqual({ ok: false, error: "备份里没有可导入的偏好" });
  });

  it("ignores telemetry: true in mixed legacy backups and never sets patch.telemetry", () => {
    const parsed = parsePreferencesImport({
      format: PREFERENCES_FORMAT,
      appVersion: "0.1.0",
      exportedAt: "2026-10-30T00:00:00.000Z",
      preferences: {
        theme: "dark",
        telemetry: true,
        autoMemory: false,
      },
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.ignored).toContain("telemetry");
      expect(Object.prototype.hasOwnProperty.call(parsed.patch, "telemetry")).toBe(false);
      expect((parsed.patch as Record<string, unknown>).telemetry).toBeUndefined();
      expect(parsed.patch.theme).toBe("dark");
      expect(parsed.patch.autoMemory).toBe(false);
    }
  });

  it("ignores even invalid telemetry values without failing valid preference imports", () => {
    const parsed = parsePreferencesImport({
      format: PREFERENCES_FORMAT,
      appVersion: "0.1.0",
      exportedAt: "2026-10-30T00:00:00.000Z",
      preferences: {
        theme: "light",
        telemetry: "always",
      },
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.ignored).toEqual(["telemetry"]);
      expect(Object.prototype.hasOwnProperty.call(parsed.patch, "telemetry")).toBe(false);
    }
  });

  it("blocks telemetry: true when reading a legacy preferences file from disk", async () => {
    const file = writeTempPrefs({
      format: PREFERENCES_FORMAT,
      appVersion: "0.1.0",
      exportedAt: "2026-10-30T00:00:00.000Z",
      preferences: {
        telemetry: true,
        notifyOnComplete: false,
      },
    });
    const result = await readPreferencesFile(file);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.ignored).toEqual(["telemetry"]);
      expect(Object.prototype.hasOwnProperty.call(result.patch, "telemetry")).toBe(false);
      expect(result.patch.notifyOnComplete).toBe(false);
    }
  });
});

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PERMISSION_MODES } from "../src/permissions";
import {
  SESSION_SURFACE_MODES,
  isSessionSurfaceMode,
  permissionModeForSurface,
} from "../src/surface-mode";
import {
  readSessionPreferences,
  sessionPreferencesPath,
  writeSessionPreferences,
} from "../src/main/session-preferences";
import { SessionMetadataRepository } from "../src/main/session-metadata";

let root = "";
let logPath = "";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cairn-surface-mode-"));
  logPath = join(root, "same.jsonl");
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("session surface mode policy", () => {
  it("accepts exactly the persisted Claude/Code values", () => {
    expect(SESSION_SURFACE_MODES).toEqual(["claude", "code"]);
    expect(isSessionSurfaceMode("claude")).toBe(true);
    expect(isSessionSurfaceMode("code")).toBe(true);
    for (const value of ["verbose", "", null, undefined, 1, {}]) {
      expect(isSessionSurfaceMode(value)).toBe(false);
    }
  });

  it("maps every Claude permission input to read-only", () => {
    for (const mode of PERMISSION_MODES) {
      expect(permissionModeForSurface(mode, "claude")).toBe("read-only");
    }
  });

  it("preserves every Code permission input", () => {
    for (const mode of PERMISSION_MODES) {
      expect(permissionModeForSurface(mode, "code")).toBe(mode);
    }
  });
});

describe("surface-mode preference sidecar", () => {
  it("round-trips a mode beside model/thinking and clears only the mode", async () => {
    await writeSessionPreferences(logPath, { model: "model-a", thinking: "high", surfaceMode: "claude" });
    expect(await readSessionPreferences(logPath)).toEqual({ model: "model-a", thinking: "high", surfaceMode: "claude" });
    await writeSessionPreferences(logPath, { surfaceMode: null });
    expect(await readSessionPreferences(logPath)).toEqual({ model: "model-a", thinking: "high" });
  });

  it("reads legacy absence and normalizes an invalid stored mode without losing valid siblings", async () => {
    await writeFile(sessionPreferencesPath(logPath), '{"version":1,"model":"legacy"}\n');
    expect(await readSessionPreferences(logPath)).toEqual({ model: "legacy" });
    await writeFile(sessionPreferencesPath(logPath), '{"version":1,"model":"legacy","thinking":"low","surfaceMode":"verbose"}\n');
    expect(await readSessionPreferences(logPath)).toEqual({ model: "legacy", thinking: "low" });
  });

  it("keeps malformed JSON and invalid existing model/thinking fields strict", async () => {
    await writeFile(sessionPreferencesPath(logPath), "{broken\n");
    await expect(readSessionPreferences(logPath)).rejects.toThrow("会话偏好损坏");
    await writeFile(sessionPreferencesPath(logPath), '{"version":1,"model":42,"surfaceMode":"claude"}\n');
    await expect(readSessionPreferences(logPath)).rejects.toThrow("model 非法");
    await writeFile(sessionPreferencesPath(logPath), '{"version":1,"thinking":"","surfaceMode":"claude"}\n');
    await expect(readSessionPreferences(logPath)).rejects.toThrow("thinking 非法");
  });

  it("inherits a legacy mode on first write and rejects invalid mode patches", async () => {
    await writeSessionPreferences(logPath, { thinking: "high" }, { surfaceMode: "claude" });
    expect(await readSessionPreferences(logPath)).toEqual({ thinking: "high", surfaceMode: "claude" });
    await expect(writeSessionPreferences(logPath, { surfaceMode: "verbose" as never })).rejects.toThrow("surfaceMode 非法");
    expect(JSON.parse(await readFile(sessionPreferencesPath(logPath), "utf8"))).toEqual({
      version: 1, thinking: "high", surfaceMode: "claude",
    });
  });
});

describe("surface-mode metadata", () => {
  it("normalizes invalid stored mode while preserving strict existing preference validation", async () => {
    const file = join(root, "metadata.json");
    const record = {
      id: "same", title: "Same", pinned: false, archived: false,
      createdAt: "2026-11-25T00:00:00.000Z", updatedAt: "2026-11-25T00:00:00.000Z",
    };
    await writeFile(file, JSON.stringify({ version: 1, sessions: { same: { ...record, surfaceMode: "verbose" } } }));
    expect((await new SessionMetadataRepository(file).find("same"))?.surfaceMode).toBeUndefined();
    await writeFile(file, JSON.stringify({ version: 1, sessions: { same: { ...record, model: 42, surfaceMode: "claude" } } }));
    await expect(new SessionMetadataRepository(file).list()).rejects.toThrow("model 非法");
  });

  it("preserves the mode through metadata rename and drops it with deletion", async () => {
    const repository = new SessionMetadataRepository(join(root, "metadata.json"));
    await repository.setPrefs("same", { surfaceMode: "claude" });
    expect((await repository.rename("same", "renamed"))?.surfaceMode).toBe("claude");
    expect((await repository.find("renamed"))?.surfaceMode).toBe("claude");
    expect(await repository.remove("renamed")).toBe(true);
    expect((await repository.find("renamed"))?.surfaceMode).toBeUndefined();
  });

  it("sets, preserves and clears the mode through metadata patches", async () => {
    const repository = new SessionMetadataRepository(join(root, "metadata.json"));
    await repository.setPrefs("same", { model: "model-a", thinking: "high", surfaceMode: "claude" });
    expect(await repository.find("same")).toMatchObject({ model: "model-a", thinking: "high", surfaceMode: "claude" });
    await repository.setPrefs("same", { thinking: "low" });
    expect((await repository.find("same"))?.surfaceMode).toBe("claude");
    await repository.setPrefs("same", { surfaceMode: null });
    expect((await repository.find("same"))?.surfaceMode).toBeUndefined();
    await expect(repository.setPrefs("same", { surfaceMode: "verbose" as never })).rejects.toThrow("surfaceMode 非法");
  });
});

// 任务级权限覆盖 + 生效档单一出口（2026-12-06 业主裁定）。
//
// 三条不变量，每条都能单独被推翻：
//   ① 生效档只有一条规则：对话 → 只读；否则 任务覆盖 ?? 默认档。
//   ② 「完全允许」写不进 sidecar ⇒ 重开应用后该任务回到覆盖前的安全档。
//   ③ 任务 A 的覆盖不影响任务 B（按 runKey 存，不是全局一份）。
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { effectivePermissionMode, permissionDeviatesFromDefault } from "../src/permissions/effective";
import { isDefaultPermissionMode, type PermissionMode } from "../src/permissions/modes";
import { readSessionPreferences, sessionPreferencesPath, writeSessionPreferences } from "../src/main/session-preferences";

const dirs: string[] = [];
async function logPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "cairn-task-override-"));
  dirs.push(dir);
  return join(dir, "session.jsonl");
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("生效档单一出口", () => {
  it("工作区表面：任务覆盖优先于默认档", () => {
    expect(effectivePermissionMode({ surface: "code", override: "auto", defaultMode: "default" })).toBe("auto");
    expect(effectivePermissionMode({ surface: "code", override: "read-only", defaultMode: "auto" })).toBe("read-only");
  });

  it("工作区表面：没有覆盖就跟随默认档", () => {
    expect(effectivePermissionMode({ surface: "code", defaultMode: "auto" })).toBe("auto");
    expect(effectivePermissionMode({ surface: "code", override: undefined, defaultMode: "read-only" })).toBe("read-only");
  });

  it("对话表面恒只读——覆盖和默认档都改不动它", () => {
    expect(effectivePermissionMode({ surface: "claude", override: "full-access", defaultMode: "auto" })).toBe("read-only");
    expect(effectivePermissionMode({ surface: "claude", override: "auto", defaultMode: "default" })).toBe("read-only");
    expect(effectivePermissionMode({ surface: "claude", defaultMode: "full-access" })).toBe("read-only");
  });

  it("完全允许只能经任务覆盖生效，永远不是默认档能给出来的", () => {
    expect(effectivePermissionMode({ surface: "code", override: "full-access", defaultMode: "default" })).toBe("full-access");
    expect(isDefaultPermissionMode("full-access")).toBe(false);
  });

  it("偏离标识：相等不渲染，对话强制只读也算偏离", () => {
    expect(permissionDeviatesFromDefault({ surface: "code", defaultMode: "default" })).toBe(false);
    expect(permissionDeviatesFromDefault({ surface: "code", override: "default", defaultMode: "default" })).toBe(false);
    expect(permissionDeviatesFromDefault({ surface: "code", override: "auto", defaultMode: "default" })).toBe(true);
    expect(permissionDeviatesFromDefault({ surface: "claude", defaultMode: "default" })).toBe(true);
    expect(permissionDeviatesFromDefault({ surface: "claude", defaultMode: "read-only" })).toBe(false);
  });
});

describe("sidecar 拒收完全允许", () => {
  it("写 full-access 当场抛错，不是静默丢弃", async () => {
    const log = await logPath();
    await expect(writeSessionPreferences(log, { mode: "full-access" })).rejects.toThrow(/不可落盘/);
  });

  it("写 full-access 失败后，盘上不留任何权限覆盖", async () => {
    const log = await logPath();
    await writeSessionPreferences(log, { mode: "auto" });
    await expect(writeSessionPreferences(log, { mode: "full-access" })).rejects.toThrow();
    expect((await readSessionPreferences(log))?.mode).toBe("auto");
  });

  it("三档覆盖照常持久化，重开同一个任务能读回来", async () => {
    for (const m of ["read-only", "default", "auto"] as const) {
      const log = await logPath();
      await writeSessionPreferences(log, { mode: m });
      expect((await readSessionPreferences(log))?.mode).toBe(m);
    }
  });

  it("null 摘掉覆盖 ⇒ 回到跟随默认档", async () => {
    const log = await logPath();
    await writeSessionPreferences(log, { mode: "auto" });
    await writeSessionPreferences(log, { mode: null });
    expect((await readSessionPreferences(log))?.mode).toBeUndefined();
  });

  it("手改出来的 full-access 读不进来（方向只会更严）", async () => {
    const log = await logPath();
    await writeFile(sessionPreferencesPath(log), JSON.stringify({ version: 1, mode: "full-access" }) + "\n", "utf8");
    expect((await readSessionPreferences(log))?.mode).toBeUndefined();
  });

  it("权限覆盖与模型/思考/表面模式互不干扰", async () => {
    const log = await logPath();
    await writeSessionPreferences(log, { model: "some-model", thinking: "high", surfaceMode: "claude", mode: "auto" });
    const prefs = await readSessionPreferences(log);
    expect(prefs?.model).toBe("some-model");
    expect(prefs?.thinking).toBe("high");
    expect(prefs?.surfaceMode).toBe("claude");
    expect(prefs?.mode).toBe("auto");
    const raw = JSON.parse(await readFile(sessionPreferencesPath(log), "utf8")) as Record<string, unknown>;
    expect(raw.version).toBe(1);
  });

  it("旧 sidecar（没有 mode 字段）原样读回，不补默认值", async () => {
    const log = await logPath();
    await writeFile(sessionPreferencesPath(log), JSON.stringify({ version: 1, model: "m" }) + "\n", "utf8");
    const prefs = await readSessionPreferences(log);
    expect(prefs?.model).toBe("m");
    expect(prefs?.mode).toBeUndefined();
  });
});

describe("任务之间互不影响", () => {
  it("两条任务各写各的覆盖", async () => {
    const a = await logPath();
    const b = await logPath();
    await writeSessionPreferences(a, { mode: "auto" });
    await writeSessionPreferences(b, { mode: "read-only" });
    expect((await readSessionPreferences(a))?.mode).toBe("auto");
    expect((await readSessionPreferences(b))?.mode).toBe("read-only");
    expect(effectivePermissionMode({ surface: "code", override: (await readSessionPreferences(a))?.mode as PermissionMode, defaultMode: "default" })).toBe("auto");
    expect(effectivePermissionMode({ surface: "code", override: (await readSessionPreferences(b))?.mode as PermissionMode, defaultMode: "default" })).toBe("read-only");
  });
});
// 默认权限档不得为「完全允许」（2026-12-06 业主裁定）+ 存量迁移。
//
// 为什么值得专门判：默认档是**每一条新任务的起点**，也是 IM 渠道 / 团队成员这些
// **非输入框入口**唯一读得到的档。把最松档放在那里，等于让一次临时放宽变成全局常驻。
// 本文件把三件事变成红：
//   ① 默认档集合里混进 full-access；
//   ② 存量 full-access 只夹在读端不写盘（文件与生效值两个真相，下次 patch 又写回去）；
//   ③ 迁移静默发生（降档不通知）。
// 另钉一条边界：迁移**不得放宽**——旧值 guided 的风险线比 auto 严，不许被顺手归并进 auto。
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PERMISSION_MODES,
  PERMISSION_MODES,
  clampDefaultPermissionMode,
  type PermissionMode,
} from "../src/permissions/modes";
import { SettingsStore, validateSettings } from "../src/main/settings";

const dirs: string[] = [];
async function profile(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "cairn-perm-default-"));
  dirs.push(path);
  return path;
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("默认档集合", () => {
  it("完全允许不在可持久化的默认档里", () => {
    expect(DEFAULT_PERMISSION_MODES).toEqual(["read-only", "default", "auto"]);
    expect(DEFAULT_PERMISSION_MODES).not.toContain("full-access");
  });

  it("默认档集合是档位全集的子集（不是另抄一份字面量）", () => {
    for (const m of DEFAULT_PERMISSION_MODES) expect(PERMISSION_MODES).toContain(m);
  });
});

describe("clampDefaultPermissionMode", () => {
  it("只把完全允许降到需要审批", () => {
    expect(clampDefaultPermissionMode("full-access")).toBe("default");
  });

  it("三个合法默认档逐字不变", () => {
    expect(clampDefaultPermissionMode("read-only")).toBe("read-only");
    expect(clampDefaultPermissionMode("default")).toBe("default");
    expect(clampDefaultPermissionMode("auto")).toBe("auto");
  });

  it("旧值 guided 不被放宽成 auto（迁移不得改变决策语义）", () => {
    expect(clampDefaultPermissionMode("guided")).toBe("guided");
  });

  it("夹取结果永远落在默认档集合或旧值 guided 里", () => {
    for (const m of PERMISSION_MODES) {
      const out = clampDefaultPermissionMode(m as PermissionMode);
      expect([...DEFAULT_PERMISSION_MODES, "guided"]).toContain(out);
    }
  });
});

describe("settings 校验", () => {
  it("盘上的 full-access 读进来就是需要审批", () => {
    expect(validateSettings({ mode: "full-access" }).mode).toBe("default");
  });

  it("合法档与非法档的既有口径不变", () => {
    expect(validateSettings({ mode: "auto" }).mode).toBe("auto");
    expect(validateSettings({ mode: "read-only" }).mode).toBe("read-only");
    expect(validateSettings({ mode: "不是档位" }).mode).toBe("default");
  });
});

describe("存量迁移（首读一次，写回 + 出声）", () => {
  it("full-access 默认档：读回需要审批、写回盘、并记一条可通知的降档事实", async () => {
    const dir = await profile();
    const file = join(dir, "settings.json");
    await writeFile(file, JSON.stringify({ mode: "full-access", theme: "light" }), "utf8");
    const store = new SettingsStore(file);
    const s = await store.get();
    expect(s.mode).toBe("default");
    expect(store.loadWarnings().permissionDefaultDowngraded).toBe(true);
    // 写回是异步排在写队列里的。**不能用 set() 排空队列**——set 自己就会把夹取后的
    // 值写盘，那样即使写回整段删掉本条照样绿（实测过的假测试）。
    // reload() 同样排在 writes 后面，但它只读不写 ⇒ 排空后盘上的值只能来自写回。
    await store.reload();
    const onDisk = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    expect(onDisk.mode).toBe("default");
    // 无关字段不许被迁移顺手改掉。
    expect(onDisk.theme).toBe("light");
  });

  it("合法默认档：不记降档、不改盘上原文", async () => {
    const dir = await profile();
    const file = join(dir, "settings.json");
    const raw = JSON.stringify({ mode: "auto", theme: "dark" });
    await writeFile(file, raw, "utf8");
    const store = new SettingsStore(file);
    const s = await store.get();
    expect(s.mode).toBe("auto");
    expect(store.loadWarnings().permissionDefaultDowngraded).toBe(false);
    expect(await readFile(file, "utf8")).toBe(raw);
  });

  it("坏文件不写回：不能拿回退值覆盖用户原文", async () => {
    const dir = await profile();
    const file = join(dir, "settings.json");
    const broken = '{"mode": "full-access", ';
    await writeFile(file, broken, "utf8");
    const store = new SettingsStore(file);
    await store.get();
    expect(store.loadIssue()).not.toBeNull();
    expect(await readFile(file, "utf8")).toBe(broken);
  });

  it("迁移后再写一笔设置，full-access 不会从盘上原文复活", async () => {
    const dir = await profile();
    const file = join(dir, "settings.json");
    await writeFile(file, JSON.stringify({ mode: "full-access" }), "utf8");
    const store = new SettingsStore(file);
    await store.get();
    await store.set({ locale: "en-US" });
    const onDisk = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    expect(onDisk.mode).toBe("default");
    expect(onDisk.locale).toBe("en-US");
  });

  it("显式写 full-access 当默认档也落不下去（写端结构性保证）", async () => {
    const dir = await profile();
    const file = join(dir, "settings.json");
    const store = new SettingsStore(file);
    const s = await store.set({ mode: "full-access" });
    expect(s.mode).toBe("default");
    const onDisk = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    expect(onDisk.mode).toBe("default");
  });
});
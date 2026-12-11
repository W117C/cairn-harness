import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { remember, REMEMBER_DESCRIPTION } from "../src/tools/remember";
import { MEMORY_INDEX, MemoryError, initMemoryHome, projectMemoryDir, projectMemoryWriteDir, globalMemoryDir, rootFilePath, ROOT_FILES, writeStats, writeTopic } from "../src/agent/memory/store";
import * as atomicWrite from "../src/atomic-write";
import { createGatedRemember } from "../src/main/agent-runner";
import type { PermissionMode } from "../src/permissions";
import type { ToolContext } from "../src/tools";

let ws: string;
let home: string;
beforeEach(() => {
  ws = mkdtempSync(join(tmpdir(), "m2d-remember-ws-"));
  home = mkdtempSync(join(tmpdir(), "m2d-remember-home-"));
  process.env.M2D_MEMORY_HOME = home;
  initMemoryHome(home);
});
afterEach(() => {
  rmSync(ws, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});
const ctx = (): ToolContext => ({ workspace: ws });
const read = (p: string): string => readFileSync(p, "utf8");

describe("remember：三种 kind 各写对文件（任务2）", () => {
  it("architecture/decision/preference 映射 .agent/ 根三文件", async () => {
    await remember.run({ scope: "project", kind: "architecture", op: "append", content: "A" }, ctx());
    await remember.run({ scope: "project", kind: "decision", content: "D" }, ctx());
    await remember.run({ scope: "project", kind: "preference", op: "append", content: "P" }, ctx());
    expect(read(join(ws, ".agent", ROOT_FILES.architecture))).toContain("A");
    expect(read(join(ws, ".agent", ROOT_FILES.decision))).toContain("D");
    expect(read(join(ws, ".agent", ROOT_FILES.preference))).toContain("P");
    expect(rootFilePath(ws, "decision").endsWith("DECISIONS.md")).toBe(true);
  });

  it("memory kind 按 scope 写对应目录 + 索引 upsert", async () => {
    await remember.run({ scope: "project", kind: "memory", type: "project", topic: "note", content: "N1" }, ctx());
    await remember.run({ scope: "global", kind: "memory", type: "user", topic: "pref", content: "U1" }, ctx());
    expect(read(join(ws, ".agent", "memory", "note.md"))).toContain("N1");
    expect(read(join(ws, ".agent", "memory", "MEMORY.md"))).toContain("note");
    expect(read(join(globalMemoryDir(), "pref.md"))).toContain("U1");
    expect(read(join(globalMemoryDir(), "MEMORY.md"))).toContain("pref");
    expect(projectMemoryDir(ws).endsWith(join(".agent", "memory"))).toBe(true);
  });
});

describe("remember：scope 只认顶层参数（任务2，mem0 三次越权同构）", () => {
  it("metadata 里的 scope 被忽略", async () => {
    await remember.run({ scope: "project", kind: "memory", type: "user", topic: "hijack", content: "探针", metadata: { scope: "global" } } as Record<string, unknown>, ctx());
    expect(read(join(ws, ".agent", "memory", "hijack.md"))).toContain("探针");
    expect(existsSync(join(home, "hijack.md"))).toBe(false);
  });
  it("缺 scope / 非法 scope → call_failed", async () => {
    await expect(remember.run({ kind: "memory", type: "user", topic: "x", content: "c" }, ctx())).rejects.toThrow("顶层参数");
    await expect(remember.run({ scope: "workspace", kind: "memory", type: "user", topic: "x", content: "c" }, ctx())).rejects.toThrow("顶层参数");
  });
});

it("project memory never resolves a write through a directory alias", async () => {
  mkdirSync(join(ws, ".agent"));
  symlinkSync(home, projectMemoryDir(ws), "dir");
  await expect(projectMemoryWriteDir(ws, "note")).rejects.toThrow(/符号链接/);
});

describe("remember：权限门（任务2 无权限不落盘）", () => {
  // 项目层自 2026-10-15 第十一遍裁决起免批（见下方「default 档项目层免批直写」那一格）⇒
  // 「审批拒绝 ⇒ 不落盘」这一格改在**全局层**上断言：全局层仍逐次问人，那里才是它还成立的地方。
  it("default 档全局层审批拒绝 → ok:false 且不落盘", async () => {
    const gated = createGatedRemember({ getMode: () => "default", isPlanBlocked: () => false, getAsk: () => async () => false });
    const r = await gated.run({ scope: "global", kind: "memory", type: "user", topic: "denied", content: "x" }, ctx());
    expect(r.ok).toBe(false);
    expect(existsSync(join(globalMemoryDir(), "denied.md"))).toBe(false);
  });
  it("read-only 档一律拒；auto 档放行", async () => {
    const ro = createGatedRemember({ getMode: () => "read-only", isPlanBlocked: () => false, getAsk: () => undefined });
    const r1 = await ro.run({ scope: "project", kind: "memory", type: "user", topic: "ro", content: "x" }, ctx());
    expect(r1.ok).toBe(false);
    const auto = createGatedRemember({ getMode: () => "auto", isPlanBlocked: () => false, getAsk: () => undefined });
    const r2 = await auto.run({ scope: "project", kind: "memory", type: "user", topic: "auto-ok", content: "x" }, ctx());
    expect(r2.ok).toBe(true);
  });
  it("方案门写禁（plan 未批准）", async () => {
    const gated = createGatedRemember({ getMode: () => "auto", isPlanBlocked: () => true, getAsk: () => undefined });
    const r = await gated.run({ scope: "project", kind: "memory", type: "user", topic: "plan-blocked", content: "x" }, ctx());
    expect(r.ok).toBe(false);
    expect(r.output).toContain("方案门");
  });

  // 2026-10-15 第十一遍业主裁决在沉淀轮那一侧先落了地（项目层免批、全局层一轮一张合并卡），
  // 但**手动** remember 这条路仍按整族 ask ⇒ 实测代价：桌面端会话里 agent 两次想把
  // 「本仓 verify 全量 219s 跑不进 60s 帽」写进项目记忆，两次都被挡，下一场从零踩坑。
  // 这一格把两条口径对齐：项目层免批，全局层照旧问人。
  it("default 档项目层免批直写（与沉淀轮的分层裁决同一条口径）", async () => {
    const ask = vi.fn(async () => true);
    const gated = createGatedRemember({ getMode: () => "default", isPlanBlocked: () => false, getAsk: () => ask });
    const r = await gated.run({ scope: "project", kind: "memory", type: "user", topic: "proj-free", content: "x" }, ctx());
    expect(r.ok).toBe(true);
    expect(read(join(ws, ".agent", "memory", "proj-free.md"))).toContain("x");
    expect(ask, "项目层不该为它烧一张卡").not.toHaveBeenCalled();
  });

  it("default 档全局层照旧逐次审批（跨项目回注，不许无声写）", async () => {
    const ask = vi.fn(async () => false);
    const gated = createGatedRemember({ getMode: () => "default", isPlanBlocked: () => false, getAsk: () => ask });
    const r = await gated.run({ scope: "global", kind: "memory", type: "user", topic: "glob", content: "x" }, ctx());
    expect(r.ok).toBe(false);
    expect(ask).toHaveBeenCalledTimes(1);
    // 全局层落在 M2D_MEMORY_HOME 下（测试里是临时 home），不在工作区
    expect(existsSync(join(globalMemoryDir(), "glob.md"))).toBe(false);
  });

  // 回归（2026-10-21 独立评审）：remember 的审批口此前不带 ctx.signal ⇒ run 取消后
  // 这张卡仍驻留到 60s 看门狗，会话在中间一直挂着。信号必须从工具上下文原样递到 ask。
  it("审批等待带上运行取消信号（取消不再等 60s 超时）", async () => {
    const abort = new AbortController();
    let seen: AbortSignal | undefined;
    const gated = createGatedRemember({
      getMode: () => "default",
      isPlanBlocked: () => false,
      getAsk: () => async (_args, signal) => { seen = signal; return false; },
    });
    await gated.run(
      { scope: "global", kind: "memory", type: "user", topic: "sig", content: "x" },
      { workspace: ws, signal: abort.signal },
    );
    expect(seen).toBe(abort.signal);
  });

  it("read-only 档项目层也拒（免批只放宽 default/guided 的卡，不放宽只读禁写）", async () => {
    const ro = createGatedRemember({ getMode: () => "read-only", isPlanBlocked: () => false, getAsk: () => undefined });
    const r = await ro.run({ scope: "project", kind: "memory", type: "user", topic: "ro-proj", content: "x" }, ctx());
    expect(r.ok).toBe(false);
    expect(existsSync(join(ws, ".agent", "memory", "ro-proj.md"))).toBe(false);
  });
  it("guided 档放行记忆写入（粗档表里它与 auto 同列）", async () => {
    const gated = createGatedRemember({ getMode: () => "guided", isPlanBlocked: () => false, getAsk: () => undefined });
    const r = await gated.run({ scope: "project", kind: "memory", type: "user", topic: "guided-ok", content: "x" }, ctx());
    expect(r.ok).toBe(true);
  });
  it("表外档位不落盘：走 ask，无审批口即 fail-closed（旧 if 链在这里静默放行）", async () => {
    // 项目层照样免批（第十一遍裁决只对全局层问人）——这一格钉的就是「免批的边界画在 scope 上，
    // 不画在档位上」：表外档位是未知数，全局层仍然不许它无声落盘。
    const ro = createGatedRemember({ getMode: () => "yolo-ish" as PermissionMode, isPlanBlocked: () => false, getAsk: () => undefined });
    await ro.run({ scope: "project", kind: "memory", type: "user", topic: "ghost-proj", content: "x" }, ctx());
    expect(existsSync(join(ws, ".agent", "memory", "ghost-proj.md"))).toBe(true);

    const ask = vi.fn(async () => false);
    const noAsk = createGatedRemember({ getMode: () => "yolo-ish" as PermissionMode, isPlanBlocked: () => false, getAsk: () => undefined });
    // 全局层：表外档位 ⇒ 表里查不到 ⇒ `?? "ask"` ⇒ 无审批口 fail-closed。
    // （项目层那一支现在免批，所以「表外不放行」这一格必须落在全局层上，否则它测不到判据。）
    const r1 = await noAsk.run({ scope: "global", kind: "memory", type: "user", topic: "ghost-noask", content: "x" }, ctx());
    expect(r1.ok).toBe(false);
    const withAsk = createGatedRemember({ getMode: () => "yolo-ish" as PermissionMode, isPlanBlocked: () => false, getAsk: () => ask });
    const r2 = await withAsk.run({ scope: "global", kind: "memory", type: "user", topic: "ghost-ask", content: "x" }, ctx());
    expect(ask).toHaveBeenCalledTimes(1);
    expect(r2.ok).toBe(false);
    expect(existsSync(join(ws, ".agent", "memory", "ghost-ask.md"))).toBe(false);
  });
});

describe("remember：操作集与分型（任务3）", () => {
  it("append 正常 / replace 精确命中改写", async () => {
    await remember.run({ scope: "project", kind: "memory", type: "reference", topic: "s", content: "v1" }, ctx());
    const body = readFileSync(join(ws, ".agent", "memory", "s.md"), "utf8");
    const fm = /^---\n[\s\S]*?\n---\n([\s\S]*)$/.exec(body);
    const r = await remember.run({ scope: "project", kind: "memory", type: "reference", topic: "s", op: "replace", old_content: fm![1], content: "v2" }, ctx());
    expect(r.ok).toBe(true);
    expect(read(join(ws, ".agent", "memory", "s.md"))).toContain("v2");
  });
  it("replace 不命中 → old_content_mismatch（消息可区分）", async () => {
    await remember.run({ scope: "project", kind: "memory", type: "reference", topic: "s", content: "v1" }, ctx());
    const err = await remember.run({ scope: "project", kind: "memory", type: "reference", topic: "s", op: "replace", old_content: "不存在", content: "v2" }, ctx()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MemoryError);
    expect((err as MemoryError).code).toBe("old_content_mismatch");
    expect((err as Error).message).toContain("不精确匹配");
  });
  it("空变更：空白 content 与 old_content===content 都报 empty_change（无内容可沉淀）", async () => {
    const e1 = await remember.run({ scope: "project", kind: "memory", type: "user", topic: "e", content: "  \n  " }, ctx()).catch((e: unknown) => e);
    expect((e1 as MemoryError).code).toBe("empty_change");
    expect((e1 as Error).message).toContain("无内容可沉淀");
    await remember.run({ scope: "project", kind: "memory", type: "user", topic: "e", content: "same" }, ctx());
    const e2 = await remember.run({ scope: "project", kind: "memory", type: "user", topic: "e", op: "replace", old_content: "same", content: "same" }, ctx()).catch((e: unknown) => e);
    expect((e2 as MemoryError).code).toBe("empty_change");
  });
  it("调用失败与无内容可沉淀错误码可区分", async () => {
    const e1 = await remember.run({ kind: "memory" } as Record<string, unknown>, ctx()).catch((e: unknown) => e);
    expect((e1 as MemoryError).code).toBe("call_failed");
    const e2 = await remember.run({ scope: "project", kind: "memory", type: "user", topic: "e", content: " " }, ctx()).catch((e: unknown) => e);
    expect((e2 as MemoryError).code).toBe("empty_change");
    expect((e1 as MemoryError).code).not.toBe((e2 as MemoryError).code);
  });
  it("DECISIONS 追加式：replace 被拒（修订=新条目「取代」）", async () => {
    const e = await remember.run({ scope: "project", kind: "decision", op: "replace", old_content: "x", content: "y" }, ctx()).catch((e: unknown) => e);
    expect((e as Error).message).toContain("追加式");
  });

  // 上面那条只钉到「追加式」三个字，而表里已有一根锚点指着它（第 320 页规则 402：一根锚点一个唯一指向），
  // 所以这里另开一条，钉**拒因里的出路**——模型只有知道"修订=新条目写取代、旧条保留"才知道下一步该怎么写。
  it("DECISIONS 的拒因要带出路：光说「追加式」，模型不知道下一次该怎么写", async () => {
    const e = await remember.run({ scope: "project", kind: "decision", op: "replace", old_content: "x", content: "y" }, ctx()).catch((e: unknown) => e);
    const msg = (e as Error).message;
    expect(msg).toContain("DECISIONS 为追加式日志");
    expect(msg, "拒因必须给出出路，不然模型只剩试错").toContain("取代 <旧条引用>");
    expect(msg).toContain("旧条保留");
  });
});

describe("remember：生命周期与删除权（任务7）", () => {
  it("kind/操作集里不存在 delete", async () => {
    expect("delete" in remember).toBe(false);
    expect(typeof (remember as unknown as Record<string, unknown>).delete).toBe("undefined");
    const e = await remember.run({ scope: "project", kind: "memory", type: "user", topic: "d", content: "x", op: "delete" }, ctx()).catch((e: unknown) => e);
    expect((e as Error).message).toContain("op 必须是 append|replace");
  });
  it("修订=新条目「取代 <旧条引用>」，旧条保留且取代关系可查", async () => {
    await remember.run({ scope: "project", kind: "decision", content: "决策1：选 A 方案" }, ctx());
    await remember.run({ scope: "project", kind: "decision", content: "决策2：取代 决策1（选 A 方案），改选 B 方案" }, ctx());
    const doc = read(join(ws, ".agent", "DECISIONS.md"));
    expect(doc).toContain("选 A 方案"); // 旧条保留
    expect(doc).toContain("取代 决策1"); // 取代关系可查（grep-able）
  });
  it("topic 更新走 replace + modified 落账更新", async () => {
    await remember.run({ scope: "project", kind: "memory", type: "project", topic: "t", content: "v1" }, ctx());
    const raw1 = read(join(ws, ".agent", "memory", "t.md"));
    const m1 = /modified: (.+)/.exec(raw1)![1];
    await remember.run({ scope: "project", kind: "memory", type: "project", topic: "t", op: "replace", old_content: "v1", content: "v2" }, ctx());
    const raw2 = read(join(ws, ".agent", "memory", "t.md"));
    expect(/modified: (.+)/.exec(raw2)![1] >= m1).toBe(true);
    expect(raw2).toContain("v2");
  });
});

describe("remember：卫生与索引（任务5/8）", () => {
  it("描述明文：密钥入库禁止 + skip 纪律 + 唯一写入口", () => {
    expect(REMEMBER_DESCRIPTION).toContain("密钥");
    expect(REMEMBER_DESCRIPTION).toContain("skip");
    expect(REMEMBER_DESCRIPTION).toContain("唯一写入口");
  });
  it("索引硬上限：超限写入被拒且提示改写（不静默截断）", async () => {
    const { checkIndexLimit } = await import("../src/agent/memory/store");
    const big = Array.from({ length: 201 }, (_, i) => "- t" + String(i)).join("\n");
    expect(() => checkIndexLimit(big)).toThrow(/索引超硬上限[\s\S]*改写索引/);
    expect(() => checkIndexLimit("- a\n- b")).not.toThrow();
  });
  it("全局层 + 根三文件 kind → 拒绝；非法 topic → 拒绝", async () => {
    await expect(remember.run({ scope: "global", kind: "architecture", content: "x" }, ctx())).rejects.toThrow("全局层只有记忆笔记");
    await expect(remember.run({ scope: "project", kind: "memory", type: "user", topic: "../x", content: "x" }, ctx())).rejects.toThrow("topic 必须是");
    await expect(remember.run({ scope: "project", kind: "memory", topic: "x", content: "x" }, ctx())).rejects.toThrow("type");
  });
});

describe("remember：根三文件 replace 守卫（补齐）", () => {
  it("topic 空串/非串由工具层先拦（必带 topic，先于 store 层格式校验）", async () => {
    const e1 = await remember.run({ scope: "project", kind: "memory", type: "user", topic: "", content: "x" }, ctx()).catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(MemoryError);
    expect((e1 as Error).message).toContain("必带 topic");
    const e2 = await remember.run({ scope: "project", kind: "memory", type: "user", topic: 42, content: "x" } as Record<string, unknown>, ctx()).catch((e: unknown) => e);
    expect((e2 as Error).message).toContain("必带 topic");
  });
  it("根三文件 replace 不命中 → old_content_mismatch，原文不被静默改写", async () => {
    await remember.run({ scope: "project", kind: "architecture", op: "append", content: "v1" }, ctx());
    const e = await remember.run({ scope: "project", kind: "architecture", op: "replace", old_content: "不存在", content: "v2" }, ctx()).catch((e: unknown) => e);
    expect(e).toBeInstanceOf(MemoryError);
    expect((e as MemoryError).code).toBe("old_content_mismatch");
    expect(read(join(ws, ".agent", ROOT_FILES.architecture))).toContain("v1"); // 未被改写
  });
  it("根三文件 replace 的空变更同样报 empty_change（与 topic 分支是两道独立闸）", async () => {
    await remember.run({ scope: "project", kind: "architecture", op: "append", content: "v1" }, ctx());
    const cur = read(join(ws, ".agent", ROOT_FILES.architecture));
    const e = await remember.run({ scope: "project", kind: "architecture", op: "replace", old_content: cur, content: cur }, ctx()).catch((e: unknown) => e);
    expect((e as MemoryError).code).toBe("empty_change");
  });
});


describe("remember：replace 的缓存告警必须走到回执", () => {
  it("正文成功但 stats 缓存写入失败 ⇒ ok:true，同时确认正文写入并显式告警", async () => {
    const dir = projectMemoryDir(ws);
    const oldTime = "2026-01-01T00:00:00.000Z";
    await writeTopic(dir, "cached", "project", "旧正文", oldTime);
    await writeStats(dir, { cached: { topic: "cached", hits: 2, lastRetrieved: oldTime, strength: 0.1, dormant: true } });
    const actual = atomicWrite.writeFileAtomic;
    const spy = vi.spyOn(atomicWrite, "writeFileAtomic").mockImplementation(async (path, data, opts) => {
      if (String(path).endsWith("memory-stats.json")) throw new Error("模拟缓存盘故障");
      return await actual(path, data, opts);
    });
    try {
      const r = await remember.run({
        scope: "project", kind: "memory", type: "project", topic: "cached",
        op: "replace", old_content: "旧正文", content: "新正文",
      }, ctx());
      expect(r.ok).toBe(true);
      expect(r.output).toContain("已写入");
      expect(r.output).toContain("[warning]");
      expect(r.output).toContain("memory-stats.json");
      expect(r.output).toContain("正文");
      // 正文与索引仍然落盘（缓存告警不能把已成功的写入改报成失败）
      expect(read(join(dir, "cached.md"))).toContain("新正文");
      expect(read(join(dir, MEMORY_INDEX))).toContain("新正文");
    } finally {
      spy.mockRestore();
    }
  });

  it("stats 缓存正常时 replace 不应出现任何警告", async () => {
    const dir = projectMemoryDir(ws);
    const oldTime = "2026-01-01T00:00:00.000Z";
    await writeTopic(dir, "quiet", "project", "旧正文", oldTime);
    await writeStats(dir, { quiet: { topic: "quiet", hits: 1, lastRetrieved: oldTime, strength: 0.5 } });
    const r = await remember.run({
      scope: "project", kind: "memory", type: "project", topic: "quiet",
      op: "replace", old_content: "旧正文", content: "新正文",
    }, ctx());
    expect(r.ok).toBe(true);
    expect(r.output).not.toContain("[warning]");
  });
});
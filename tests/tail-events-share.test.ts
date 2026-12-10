// 收尾阶段同一份事件流只读一次盘（2026-12-10）。
//
// 速度审计：`replay` 对 61,649 事件的真实会话实测 55–65ms/次，而 `runAgent` 收束路径上
// 同一份日志此前被读 4 次（solpi.finish / 收尾读数 / 返回值 / 收尾后重读）。
// 上一轮把「读数 + 返回值」合并成一次；这一轮把 solpi 那一支也接进来（它在 log.close() 之后、
// 读数块之前，同一个函数作用域 ⇒ 谁先读到就填 tailEvents，后一个直接用）。
//
// 判卷方式：不测「读了几次」这种实现细节（那是形状，不是行为），而是测**语义等价**——
// 传入的事件流与读盘必须给出同一份结果，且「读盘失败」不能被当成「日志为空」。
import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "../src/events";
import { emitPostRunReadings } from "../src/main/post-run-readings";

const workspaces: string[] = [];
async function setup(events: AgentEvent[]): Promise<{ workspace: string; logPath: string; warnings: string[] }> {
  const workspace = await mkdtemp(join(tmpdir(), "tail-share-"));
  workspaces.push(workspace);
  const logPath = join(workspace, "events.jsonl");
  await writeFile(logPath, events.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
  const warnings: string[] = [];
  vi.spyOn(console, "warn").mockImplementation((m) => { warnings.push(String(m)); });
  return { workspace, logPath, warnings };
}

describe("收尾事件流的复用", () => {
  it("preloadedEvents 与读盘给出同一份读数（等价，不是「跳过」）", async () => {
    const events: AgentEvent[] = [
      { type: "user_message", content: "修复问题并验证" },
      { type: "assistant_delta", callId: "a1", text: "I will run the checks." },
    ];
    const viaDisk = await setup(events);
    await expect(emitPostRunReadings({ workspace: viaDisk.workspace, logPath: viaDisk.logPath })).resolves.toBeUndefined();

    const viaMemory = await setup(events);
    await expect(emitPostRunReadings({ workspace: viaMemory.workspace, logPath: viaMemory.logPath, preloadedEvents: events })).resolves.toBeUndefined();

    // 两支的 [acceptance] 行必须逐字相同 —— 否则「复用」改变了语义，那就不是优化。
    const pick = (w: string[]): string[] => w.filter((m) => m.startsWith("[acceptance]") || m.startsWith("[goal-drift]") || m.startsWith("[cost-per-progress]"));
    expect(pick(viaMemory.warnings)).toEqual(pick(viaDisk.warnings));
    vi.restoreAllMocks();
    await Promise.all(workspaces.splice(0).map((w) => rm(w, { recursive: true, force: true })));
  });

  it("空日志与读盘失败必须分开：空数组是合法输入，不是「没读到」", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tail-empty-"));
    workspaces.push(dir);
    const warnings: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((m) => { warnings.push(String(m)); });
    // 盘上根本不存在这份日志；但调用方显式传了空数组 ⇒ 应当按「空事件流」处理，不报读盘失败。
    await expect(emitPostRunReadings({ workspace: dir, logPath: join(dir, "missing.jsonl"), preloadedEvents: [] })).resolves.toBeUndefined();
    expect(warnings.filter((m) => m.includes("读数失败"))).toHaveLength(0);
    vi.restoreAllMocks();
    await Promise.all(workspaces.splice(0).map((w) => rm(w, { recursive: true, force: true })));
  });
});

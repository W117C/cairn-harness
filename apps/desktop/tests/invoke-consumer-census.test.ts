// invoke 通道的「消费面」人口普查（2026-10-23）。
//
// 既有 channels.test.ts 的 wired 守卫只查主进程 index.ts 里有没有一行 handler——那证明
// 「通道接得通」，不证明「有人调」。第 642 页点名的 createProject / cardAction 就是这种形状：
// 主进程齐全、渲染层零调用点，功能在 UI 上不可达。
// 本判卷扫渲染层源码，要求 INVOKE_CHANNELS 的每个键至少有一个 `<key>(` 调用点；
// 例外必须写进 ALLOW 并给出理由：主进程生成页面的调用，以及明确保留的旧 IPC 兼容入口。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { INVOKE_CHANNELS } from "../src/main/channels";

const ROOT = fileURLToPath(new URL("../src/renderer", import.meta.url));

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/u.test(p)) out.push(p);
  }
  return out;
}

describe("invoke 通道消费面：每个通道至少有一个渲染层调用点", () => {
  it("invoke 通道均有消费者或明确的兼容保留原因", () => {
    const text = walk(ROOT).map((p) => readFileSync(p, "utf8")).join("\n");
    const allow = new Map<string, string>([
      // 预览页的「停止」由主进程生成的页面脚本调用（apps/desktop/src/main/index.ts 里那段
      // window.agent.previewStop(...)），不是渲染层代码。
      ["previewStop", "主进程生成的预览页脚本调用"],
      ["getOnboarding", "首启引导已由用户要求移除；旧 IPC 客户端兼容保留，新界面不得再调用"],
      // gitStatus（分支 + 未提交计数）：旧空屏的 git/README 面板消费（P1 Task 7 整体退役，
      // 见 plans/2026-11-25-claude-parity-p1-shell-home.md「删除 QuickStarts/branch/git/package
      // README IO」）；主进程通道与 CLI 复用面保留，渲染层不再调用。
      ["gitStatus", "P1 Task 7 退役空屏 git/README 面板；通道兼容保留（主进程与 CLI 侧仍用）"],
    ]);
    const missing = Object.keys(INVOKE_CHANNELS).filter((key) => {
      if (allow.has(key)) return false;
      return !new RegExp(`\\b${key}\\s*\\(`, "u").test(text);
    });
    expect(missing, "没有渲染层消费者的 invoke 通道（主进程接了也没人调）").toEqual([]);
    // 反向：allowlist 不许空转——写进去的键必须真的没有渲染层调用点。
    const stale = [...allow.keys()].filter((key) => new RegExp(`\\b${key}\\s*\\(`, "u").test(text));
    expect(stale, "allowlist 里的通道已经有渲染层调用点，删掉这条豁免").toEqual([]);
  });
});

// 2026-12-03 业主第 2 条：设置页顶部的错误横幅必须跟着**页面归属**走。
// 事故形态（业主截图）：「供应商列表读取失败」出现在任意设置页顶部——
// 它说的是模型供应商的事，读者在「渠道」页看到只会以为渠道坏了。
//
// 判据抽成纯函数 errorVisibleOn，这里直接钉行为，不再只靠源码哨兵。
import { describe, expect, it } from "vitest";
import { errorVisibleOn } from "../src/renderer/components/SettingsPanel";

describe("设置页错误的可见范围", () => {
  it("scope=provider 只出现在「模型与 Provider」", () => {
    expect(errorVisibleOn("provider", "provider")).toBe(true);
    for (const section of ["general", "team", "channels", "permissions", "network", "shortcuts", "about"]) {
      expect(errorVisibleOn("provider", section), section).toBe(false);
    }
  });

  it("scope 未设 = 全局（读盘失败这类影响整份设置）", () => {
    for (const section of ["general", "provider", "team", "channels"]) {
      expect(errorVisibleOn(undefined, section), section).toBe(true);
    }
  });

  it("scope=capability 只在能力类页面（能力 / 子 Agent）", () => {
    expect(errorVisibleOn("capability", "capabilities")).toBe(true);
    expect(errorVisibleOn("capability", "subagents")).toBe(true);
    expect(errorVisibleOn("capability", "general")).toBe(false);
  });
});

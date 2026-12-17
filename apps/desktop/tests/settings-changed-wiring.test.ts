// v58：设置变更推送的接线（SettingsStore.subscribe → main 广播 → preload → 弹出窗跟主题）。
// 为什么要有这一格：`SettingsStore.subscribe()` 是 ADR 0010 的「配置热加载」那半；
// 它此前只有单测、没有生产消费者 —— 属本仓点名过的「存在 ≠ 接线」。这里钉四格接线事实。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { PUSH_CHANNELS } from "../src/main/channels";

const repo = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

it("通道与协议面：onSettingsChanged 是 v58 的推送通道", () => {
  expect(PUSH_CHANNELS.onSettingsChanged).toBe("agent:settings-changed");
  expect(repo("../../../src/main/ipc-protocol.ts")).toContain("onSettingsChanged(cb: (p: SettingsChangedPayload) => void)");
  expect(repo("../../../src/main/ipc-protocol.ts")).toContain("interface SettingsChangedPayload");
});

it("main：订阅 SettingsStore 的写路径通知并广播（不 fs.watch）", () => {
  const main = repo("../src/main/index.ts");
  expect(main).toContain("store().subscribe(");
  expect(main).toContain("PUSH_CHANNELS.onSettingsChanged");
  expect(main).not.toMatch(/fs\.watch\([^)]*settings/);
});

it("preload 透传 + 弹出窗只在 theme 变时重读设置（行为开关不越权重载）", () => {
  expect(repo("../src/preload/index.ts")).toContain("PUSH_CHANNELS.onSettingsChanged");
  const popout = repo("../src/renderer/components/PopoutApp.tsx");
  expect(popout).toContain("window.agent.onSettingsChanged");
  expect(popout).toContain('changed.includes("theme")');
});

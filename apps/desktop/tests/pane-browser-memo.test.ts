// 第 1099 页：PaneDock 的事件流父渲染不应带着 BrowserPane（不接 events）一起跑。
// BrowserPane 的 props 只有 active/openTarget/pickSignal/回调，memo 后父级 events 变化直接跳过。
import { describe, expect, it } from "vitest";
import { readAppSurface, readRendererFile } from "./helpers/app-surface";

const src = readAppSurface();
const browser = readRendererFile("components/BrowserPane.tsx");

describe("BrowserPane memo（第 1099 页）", () => {
  it("BrowserPane 是 memo 组件，且不由事件流 props 驱动", () => {
    expect(browser).toContain("const BrowserPane = memo(function BrowserPane(props: {");
    expect(browser).toMatch(/\n\}\);\n$/);
    // 反面对照：旧的裸 function 形态不许回来
    expect(src).not.toContain("\nfunction BrowserPane(props: {");
    expect(src).toContain("const PlanPane = memo(function PlanPane(props: { events: readonly AgentEvent[] }): React.JSX.Element {");
    // 第 1213 页：TasksPane 增 workspace（worker 改动的 diff 要读会话自己的工作区），仍是 memo。
    expect(src).toContain("const TasksPane = memo(function TasksPane(props: { events: readonly AgentEvent[]; workspace: string | null }): React.JSX.Element {");
  });
});

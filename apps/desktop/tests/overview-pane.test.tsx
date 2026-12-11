// 原「右侧概览页」判卷。概览页已按 ADR 0021 下架（每类信息只留一个主场），
// 本文件改写为**它的旧职责现在归谁**的断言——不是把用例删掉换成空断言。
//
// 逐条对应（旧 → 新）：
//   · projectSessionOverview 的统计（文件/子 Agent/技能/工具调用/用时/进度）
//     → 投影已随页面一起删除；这些数字现在只有两个来源：事件流（详情弹窗）
//       与 WorkProgressStrip（todo/运行读数）。判卷改钉「投影模块不存在」+
//       「每个数字的主场在用」。
//   · OverviewPane 的中英文渲染（审查/子智能体/已修改文件/已用技能/任务进度）
//     → 中英文键仍在词典里（详情弹窗读同一批键），判卷改钉词典可得 + 右栏没有概览页。
//   · 「无数据时不画伪计数」→ 改钉 WorkProgressStrip：没有 todo 时整条不渲染。
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentEvent } from "../../../src/main/ipc-protocol";
import { WorkProgressStrip } from "../src/renderer/components/WorkProgressStrip";
import { ContextEnvironment } from "../src/renderer/components/context/ContextEnvironment";
import { SessionDetailsDialog } from "../src/renderer/components/SessionDetailsDialog";
import { sessionActivitySummary } from "../src/renderer/derived/context-data";
import { RIGHT_FIXED_TABS, RIGHT_TEMP_TABS } from "../src/renderer/derived/skeleton";
import { rightTabForContextTab, rightTabForPane } from "../src/renderer/derived/context-pane";
import { getStrings, setLocale } from "../src/renderer/state/locale";
import { readAppSurface } from "./helpers/app-surface";
import { render } from "./helpers/render";

afterEach(() => setLocale("zh-CN"));

const RENDERER = join(__dirname, "..", "src", "renderer");

describe("概览页下架（ADR 0021）", () => {
  it("页面、投影与样式都已移除，不留空壳", () => {
    expect(existsSync(join(RENDERER, "components", "context", "OverviewPane.tsx"))).toBe(false);
    expect(existsSync(join(RENDERER, "derived", "session-overview.ts"))).toBe(false);
    expect(existsSync(join(RENDERER, "components", "context", "overview-pane.css"))).toBe(false);
  });

  it("应用面里不再有概览页的入口或锚点", () => {
    const surface = readAppSurface();
    expect(surface).not.toContain("OverviewPane");
    expect(surface).not.toContain("projectSessionOverview");
    expect(surface).not.toContain("data-overview-pane");
    expect(surface).not.toContain("contextPane.overview");
  });

  it("右栏页签集合里没有概览，默认页落在改动", () => {
    expect(RIGHT_FIXED_TABS as readonly string[]).not.toContain("overview");
    expect(RIGHT_TEMP_TABS as readonly string[]).not.toContain("overview");
    expect(rightTabForContextTab("environment", "timeline")).toBe("changes");
    expect(rightTabForContextTab("connectors", "usage")).toBe("changes");
  });

  it("右栏不再为任何窗格回落到概览页", () => {
    expect(rightTabForPane("changes")).toBe("changes");
    expect(rightTabForPane("file")).toBe("files");
    expect(rightTabForPane("browser")).toBe("browser");
    // 方案/任务继续走详情弹窗，不占右栏页签。
    expect(rightTabForPane("plan")).toBeNull();
    expect(rightTabForPane("tasks")).toBeNull();
  });
});

describe("概览页的旧职责各自有主场", () => {
  it("文件清单归右栏「文件」页：改动页的文件列表不再由概览承担", () => {
    // 概览页曾自己列「已修改文件」并给每条路径；现在路径只从改动页/文件页出。
    const surface = readAppSurface();
    expect(surface).toContain("ChangesPane");
    expect(surface).toContain("FilePane");
  });

  it("todo / 运行读数归进度条；没有 todo 时整条不渲染（不画伪计数）", () => {
    const idle = renderToStaticMarkup(
      <WorkProgressStrip
        running={false}
        elapsedSec={0}
        steps={0}
        todos={null}
        goalVisible={false}
        goalTrace={null}
        onPauseGoal={() => undefined}
        onResumeGoal={() => undefined}
        onClearGoal={() => undefined}
        onDismissGoal={() => undefined}
      />,
    );
    expect(idle).toBe("");
  });

  it("进度条读的是同一份 todo 投影，不再是概览页自己算一遍", () => {
    const html = renderToStaticMarkup(
      <WorkProgressStrip
        running
        elapsedSec={64}
        steps={2}
        todos={{ done: 1, total: 2, items: [{ text: "更新右侧概览", state: "done" }, { text: "跑通全部门禁", state: "pending" }] }}
        goalVisible={false}
        goalTrace={null}
        onPauseGoal={() => undefined}
        onResumeGoal={() => undefined}
        onClearGoal={() => undefined}
        onDismissGoal={() => undefined}
      />,
    );
    expect(html).toContain("1/2");
    expect(html).toContain("跑通全部门禁");
    expect(html).toContain("64s");
  });

  it("技能与子 Agent 数归详情弹窗：词典键仍在，环境页真实展示技能名与子 Agent 计数", () => {
    expect(getStrings().contextPane.skillsUsed).toBe("已用技能");
    expect(getStrings().contextPane.subagents).toBe("子智能体");
    expect(getStrings().contextPane.modifiedFiles).toBe("已修改文件");
    const sampleEvents = [
      { type: "user_message", content: "先审查", skill: { invoke: "/review" } },
      { type: "agent_spawned", agent_id: "a1" },
      { type: "agent_spawned", agent_id: "a1" },
      { type: "agent_spawned", agent_id: "a2" },
      { type: "agent_spawned" },
      { type: "user_message", content: "再测", skill: { invoke: "/test" } },
      { type: "user_message", content: "重复", skill: { invoke: "/review" } },
    ] as unknown as AgentEvent[];
    const summary = sessionActivitySummary(sampleEvents);
    expect(summary).toEqual({ subagentCount: 3, skillsUsed: ["/review", "/test"] });
    const envHtml = renderToStaticMarkup(
      <ContextEnvironment workspace="/workspace/a" isolated={false} skillsUsed={summary.skillsUsed} subagentCount={summary.subagentCount} />,
    );
    expect(envHtml).toContain("已用技能");
    expect(envHtml).toContain("/review, /test");
    expect(envHtml).toContain("子智能体");
    expect(envHtml).toContain(">3<");
    const previousAgent = (window as unknown as { agent: unknown }).agent;
    Object.defineProperty(window, "agent", {
      configurable: true,
      value: { getState: () => Promise.resolve({}), pluginsInstalled: () => Promise.resolve([]), imList: () => Promise.resolve([]) },
    });
    try {
      const host = document.createElement("div");
      render(
        <SessionDetailsDialog
          sessionKey="ws::s1"
          initialSubTab="environment"
          events={sampleEvents}
          usage={{ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, usageCount: 0, lastInputTokens: 0 }}
          steps={0}
          workspace="/workspace/a"
          isolated={false}
          onJump={() => undefined}
          onOpenPane={() => undefined}
          onRestore={() => undefined}
          onCompact={() => undefined}
          onClose={() => undefined}
        />,
        host,
      );
      expect(host.querySelector("[data-context-skills]")?.textContent).toContain("/review, /test");
      expect(host.querySelector("[data-context-subagents]")?.textContent).toContain("3");
    } finally {
      Object.defineProperty(window, "agent", { configurable: true, value: previousAgent });
    }
    setLocale("en-US");
    expect(getStrings().contextPane.skillsUsed).toBe("Skills used");
    expect(getStrings().contextPane.subagents).toBe("Subagents");
    expect(getStrings().contextPane.modifiedFiles).toBe("Modified files");
  });

  it("中英文都不再出现「概览」这一页名", () => {
    expect("overview" in getStrings().contextPane).toBe(false);
    setLocale("en-US");
    expect("overview" in getStrings().contextPane).toBe(false);
  });
});

describe("右栏仍然读同一份词典", () => {
  it("固定三页的中文标签不受概览下架影响", () => {
    const zh = getStrings().contextPane;
    expect(zh.changes).toBe("改动");
    expect(zh.files).toBe("文件");
    expect(zh.browser).toBe("浏览器");
    const source = readFileSync(join(RENDERER, "components", "context", "ContextPane.tsx"), "utf8");
    expect(source).toContain("RIGHT_FIXED_TABS");
  });
});

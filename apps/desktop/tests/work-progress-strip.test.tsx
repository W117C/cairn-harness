import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkProgressStrip } from "../src/renderer/components/WorkProgressStrip";

describe("WorkProgressStrip（输入框上方流式折叠条）", () => {
  it("无清单且无目标时（即使 running=true）不渲染空占位", () => {
    const html = renderToStaticMarkup(
      <WorkProgressStrip
        running
        elapsedSec={5}
        steps={1}
        todos={null}
        goalVisible={false}
        goalTrace={null}
        onPauseGoal={() => undefined}
        onResumeGoal={() => undefined}
        onClearGoal={() => undefined}
        onDismissGoal={() => undefined}
      />,
    );
    expect(html).toBe("");
  });

  it("有清单时渲染单行折叠条（done/total + 当前步骤 + aria-expanded=false）", () => {
    const html = renderToStaticMarkup(
      <WorkProgressStrip
        running
        elapsedSec={12}
        steps={3}
        todos={{
          done: 1,
          total: 2,
          items: [
            { text: "分析现状并移除右侧详情 Tab", state: "done" },
            { text: "把进程进度迁到输入区上方折叠条", state: "pending" },
          ],
        }}
        goalVisible={false}
        goalTrace={null}
        onPauseGoal={() => undefined}
        onResumeGoal={() => undefined}
        onClearGoal={() => undefined}
        onDismissGoal={() => undefined}
      />,
    );
    expect(html).toContain('data-work-progress-strip="true"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("1/2");
    expect(html).toContain("把进程进度迁到输入区上方折叠条");
    expect(html).toContain("运行 12s · 3 步");
  });

  it("有目标时同步渲染 GoalChip", () => {
    const html = renderToStaticMarkup(
      <WorkProgressStrip
        running={false}
        elapsedSec={0}
        steps={0}
        todos={null}
        goalVisible
        goalTrace={{
          spec: { objective: "完成界面精简", maxTurns: 8, maxUsd: 0 },
          turn: 2,
          paused: null,
          stopped: null,
          at: 5,
        }}
        onPauseGoal={() => undefined}
        onResumeGoal={() => undefined}
        onClearGoal={() => undefined}
        onDismissGoal={() => undefined}
      />,
    );
    expect(html).toContain('data-work-progress-strip="true"');
    expect(html).toContain("完成界面精简");
    expect(html).toContain("2/8 轮");
  });
});

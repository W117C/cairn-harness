// 运行状态条（2026-10-18；2026-12-18 业主裁：输入框不摆等待秒数）：
// 只留阶段人话 + 本轮步数；seconds 不再出现（也就没有每秒重渲染）。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const src = readFileSync(fileURLToPath(new URL("../src/renderer/components/Composer.tsx", import.meta.url)), "utf8");

describe("运行状态条", () => {
  it("正文开始后不再叫「思考中」：生成中 → 收尾中（run 未完但正文已停）", () => {
    const app = readAppSurface();
    expect(app).toContain("hasAssistantTextThisRun(events)");
    expect(app).toContain("lastDeltaAt.current.set");
    expect(app).toContain("answerQuiet");
    // 2026-10-20：文案口径搬进 projections.runPhaseLabel（纯函数）——
    // 这里钉的是**接线**（App 用的是那一个函数），文案本身的行为判据在 tests/phase-label.test.ts。
    expect(app).toContain("runPhaseLabel({ phase, stopped, running: runningActive, hasAnswerText, answerQuiet })");
    expect(app, "App 里不该再留一份自己的文案三元链").not.toContain('finishing ? "收尾中"');
  });

  it("仅运行/已停时出现，读 phaseLabel + 本轮步数；不摆等待秒数", () => {
    expect(src).toContain("{(props.running || props.stopped) && (");
    expect(src).toContain('className="cc-phase"');
    expect(src).toContain('<span role="status" aria-live="polite">{props.phaseLabel}</span>');
    // 2026-12-18 业主：输入框等待时间不需要——源码里不许再出现 elapsedSec 秒数。
    expect(src).not.toContain("elapsedSec");
    // 2026-10-24 业主：输入框不放加载动效（只有呼吸点）；动效在对话流的助手行标记上（Stream .spark）。
    expect(src).toContain('<span className="cc-phase-dot" data-running={props.running ? "true" : "false"} aria-hidden="true" />');
    expect(src).not.toContain("CairnLoader");
    expect(src).toContain("{props.phaseLabel}");
    expect(src).toContain("{(props.runSteps ?? 0) > 0 &&");
    expect(src).toContain("{String(props.runSteps)} 步");
  });
});

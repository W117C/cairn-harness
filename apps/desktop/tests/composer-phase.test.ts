// 运行状态条（2026-10-18）：Composer 一直收着 phaseLabel/elapsedSec/steps 三个 prop 却从不渲染——
// 用户只看得到停止键，看不到“等待审批/思考中/已停止”和跑了多久。这条钉住状态条的接线与口径：
// 步数是**会话累计**（countToolSteps 全事件流），所以标“共 N 步”，不冒充本轮步数。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const src = readFileSync(fileURLToPath(new URL("../src/renderer/components/Composer.tsx", import.meta.url)), "utf8");

describe("运行状态条", () => {
  it("正文开始后不再叫「思考中」：生成中 → 收尾中（run 未完但正文已停）", () => {
    const app = readAppSurface();
    expect(app).toContain("hasAssistantTextThisRun(events)");
    // 2026-12-07：最后活动时间已收进 run-store（noteActivity 是唯一写入口，watchdog 同源）。
    expect(app).toContain("runStore.noteActivity");
    expect(app).toContain("answerQuiet");
    // 2026-10-20：文案口径搬进 projections.runPhaseLabel（纯函数）——
    // 这里钉的是**接线**（App 用的是那一个函数），文案本身的行为判据在 tests/phase-label.test.ts。
    expect(app).toContain("runPhaseLabel({ phase, stopped, running: runningActive, hasAnswerText, answerQuiet })");
    expect(app, "App 里不该再留一份自己的文案三元链").not.toContain('finishing ? "收尾中"');
  });

  it("仅保留读屏相位播报，移除输入框顶部可见状态条与已停止占位", () => {
    const css = readFileSync(fileURLToPath(new URL("../src/renderer/styles.css", import.meta.url)), "utf8");
    const app = readAppSurface();
    expect(src).toContain("{(props.running || props.stopped) && (");
    expect(src).toContain('className="cc-phase-sr"');
    expect(src).toContain('<span className="cc-phase-sr" role="status" aria-live="polite">{props.phaseLabel}</span>');
    // 位置敏感：CairnLoader 仍在 Stream/ThinkingLive 合法（对话流标记），这里钉的是输入框不带它。
    expect(src).not.toContain("CairnLoader");
    expect(css).toContain(".cc-phase-sr");
    expect(css).toContain("clip-path: inset(50%);");
    expect(css).not.toContain(".cc-phase-dot");
    expect(app).not.toContain('className="cc-phase"');
    expect(app).not.toContain("cc-phase-dot");
    expect(app).not.toContain("placeholderStopped");
    expect(app).not.toContain("已停止 · 可继续派活");
  });
});

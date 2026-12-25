import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkbenchGate } from "../src/renderer/panes/workbench-gate";
import { pendingClarifyOf } from "../src/renderer/derived/run";
import type { AgentEvent } from "../../../src/main/ipc-protocol";
import { readAppSurface } from "./helpers/app-surface";

describe("含糊需求的澄清卡", () => {
  it("clarify_requested 会投影成待答问题", () => {
    const events = [
      { type: "user_message", content: "做个东西" },
      { type: "clarify_requested", callId: "q1", questions: [{ question: "做网页还是文档？" }] },
    ] as AgentEvent[];
    expect(pendingClarifyOf(events)).toEqual({
      callId: "q1",
      questions: [{ question: "做网页还是文档？" }],
    });
  });

  it("工作台门闩会渲染澄清卡", () => {
    const html = renderToStaticMarkup(
      <WorkbenchGate
        askForActive={null}
        pendingClarify={{ callId: "q1", questions: [{ question: "做网页还是文档？" }] }}
        pendingPlan={null}
        setMode={() => undefined}
        setLastNotice={() => undefined}
        setLastError={() => undefined}
      />,
    );
    expect(html).toContain("做网页还是文档？");
  });

  it("产品界面接着澄清提交通道", () => {
    const surface = readAppSurface();
    expect(surface).toContain("<ClarifyCard");
    expect(surface).toContain("window.agent.submitClarify");
    expect(surface).toContain("pendingClarify={pendingClarify}");
  });
});

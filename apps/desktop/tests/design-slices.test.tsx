import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Command } from "cmdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../../../src/events";
import type { AskPayload } from "../../../src/main/ipc-protocol";
import { ApprovalCard } from "../src/renderer/components/ApprovalCard";
import { ChangesPane } from "../src/renderer/components/ChangesPane";
import { ClarifyCard } from "../src/renderer/components/ClarifyCard";
import { PaletteContent } from "../src/renderer/components/CommandPalette";
import { STR } from "../src/renderer/strings";

const readSrc = (rel: string): string =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("design slices targeted checks", () => {
  it("CommandPalette splits slash commands and plugin skills and deduplicates overlaps", () => {
    const html = renderToStaticMarkup(
      <Command>
        <PaletteContent
          sessions={[]}
          projects={[]}
          activeSessionId={null}
          commands={[
            { invoke: "/review", description: "审查当前改动", trust: "trusted" },
            { invoke: "/dup", description: "命令版本", trust: "trusted" },
          ]}
          skills={[
            { invoke: "/dup", description: "技能版本", trust: "trusted" },
            { invoke: "/deploy", description: "部署流程", trust: "trusted" },
          ]}
          onUseSkill={() => undefined}
          onOpenSession={() => undefined}
          onSwitchWorkspace={() => undefined}
          onOpenSettings={() => undefined}
          onOpenDestination={() => undefined}
          onAction={() => undefined}
        />
      </Command>,
    );

    expect(html).toContain("斜杠命令");
    expect(html).toContain("插件技能");
    expect(html).toContain("/review");
    expect(html).toContain("/deploy");
    expect(html.match(/>\/dup</g)).toHaveLength(1);
    expect(html).toContain("命令版本");
    expect(html).not.toContain("技能版本");
  });

  it("ApprovalCard renders always-allow as a Radix DropdownMenu trigger", () => {
    const ask: AskPayload = {
      askId: "ask-1",
      tool: "run_shell",
      args: { command: "echo hi" },
      risk: "medium",
    };
    const html = renderToStaticMarkup(<ApprovalCard ask={ask} onDecide={() => undefined} />);

    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain(STR.gate.alwaysAllow);
    expect(html).not.toContain(STR.gate.confirmSessionKind);
    expect(html).not.toContain(STR.gate.confirmAlways);
  });

  it("ClarifyCard renders step pagination only when multiple questions are present", () => {
    const multiHtml = renderToStaticMarkup(
      <ClarifyCard
        callId="c-multi"
        questions={[
          {
            question: "选择框架",
            options: [{ label: "React" }, { label: "Vue" }],
          },
          {
            question: "是否启用暗色",
            options: [{ label: "是" }, { label: "否" }],
          },
        ]}
        onSubmit={() => undefined}
      />,
    );
    expect(multiHtml).toContain("第 1 / 2 题");
    expect(multiHtml).toContain('aria-label="上一题"');
    expect(multiHtml).toContain('aria-label="下一题"');
    expect(multiHtml).toContain("选择框架");
    expect(multiHtml).not.toContain("是否启用暗色");

    const singleHtml = renderToStaticMarkup(
      <ClarifyCard
        callId="c-single"
        questions={[
          {
            question: "选择框架",
            options: [{ label: "React" }, { label: "Vue" }],
          },
        ]}
        onSubmit={() => undefined}
      />,
    );
    expect(singleHtml).not.toContain("gate-stepper");
    expect(singleHtml).not.toContain('aria-label="上一题"');
    expect(singleHtml).not.toContain('aria-label="下一题"');
  });

  it("ChangesPane renders collapsible file list and wires auto-select plus 1/N stepper", () => {
    const ev = (o: Record<string, unknown>): AgentEvent => o as unknown as AgentEvent;
    const events: AgentEvent[] = [
      ev({ type: "user_message", content: "改文件", ts: 1000 }),
      ev({ type: "tool_call", id: "t1", name: "write_file", args: { path: "a.ts" }, ts: 1100 }),
      ev({ type: "tool_result", callId: "t1", ok: true, change: "modified", snapshotId: "s1", ts: 1200 }),
      ev({ type: "tool_call", id: "t2", name: "write_file", args: { path: "b.ts" }, ts: 1250 }),
      ev({ type: "tool_result", callId: "t2", ok: true, change: "created", snapshotId: "s2", ts: 1260 }),
    ];

    const html = renderToStaticMarkup(<ChangesPane events={events} />);
    expect(html).toContain("review-list-toggle");
    expect(html).toContain("文件清单（2）");
    expect(html).toContain("a.ts");
    expect(html).toContain("b.ts");

    const src = readSrc("../src/renderer/components/ChangesPane.tsx");
    expect(src).toContain("const latestTurn = turns[turns.length - 1]!;");
    expect(src).toContain("toggle(`${String(latestTurn.round)}:${firstFile.path}`, firstFile.path, firstFile.snapshotId);");
    expect(src).toContain('className="review-stepper"');
    expect(src).toContain('aria-label="上一个改动文件"');
    expect(src).toContain('aria-label="下一个改动文件"');
  });
});

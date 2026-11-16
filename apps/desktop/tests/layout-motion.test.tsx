// 布局动效判卷（R5 · 2026-11-16 业主「让布局动起来」）：
//   ① 侧栏收合的挤压过渡真的接上了——收起态 .side-wrap 仍挂载（此前被卸载，CSS 过渡空转）；
//   ② 工具簇/过程带折叠体走 grid-rows 高度过渡（hidden 瞬切退场），减弱动效两路都关；
//   ③ 流式粒子只挂在正在写的那一行（历史/等待态没有），减弱动效两路都下架。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComponentProps } from "react";
import { Stream } from "../src/renderer/components/Stream";
import { Sidebar } from "../src/renderer/components/Sidebar";
import { WorkbenchSidebar } from "../src/renderer/panes/WorkbenchSidebar";
import { projectStream } from "../src/renderer/derived/stream";

const css = readFileSync(fileURLToPath(new URL("../src/renderer/styles.css", import.meta.url)), "utf8");
const procCss = readFileSync(fileURLToPath(new URL("../src/renderer/components/stream-process.css", import.meta.url)), "utf8");

const CHAT_SIDEBAR = {
  projects: [], sessions: [], activeId: null, activeWorkspace: null,
  running: new Set<string>(), waitingIds: new Set<string>(), outcomes: new Map(), providerOk: true,
} as unknown as ComponentProps<typeof Sidebar>;

function sidebar(collapsed: boolean): string {
  return renderToStaticMarkup(
    <WorkbenchSidebar
      destination="chat" sidebarCollapsed={collapsed} focusMode={false} sidebarWidth={242}
      chatSidebar={CHAT_SIDEBAR} pageItems={[{ id: "all", label: "全部" }]} activeFilter="all"
      onFilter={() => undefined} onOpenDestination={() => undefined} onSettings={() => undefined}
      onNewTask={() => undefined} onSearch={() => undefined} onFiles={() => undefined} onTerminal={() => undefined}
      onStartResize={() => undefined} onPersistWidth={() => undefined} onKeyResize={() => undefined}
    />,
  );
}

const liveRows = projectStream([
  { type: "user_message", content: "检查" },
  { type: "assistant_delta", callId: "c1", text: "正在检查" },
], true);
const doneRows = projectStream([
  { type: "user_message", content: "检查" },
  { type: "assistant_delta", callId: "c1", text: "部分回答" },
  { type: "agent_status", status: "done" } as Parameters<typeof projectStream>[0][number],
], true);

describe("R5 ① 侧栏收合：挤压过渡真的接上了", () => {
  it("收起态 .side-wrap 仍挂载（data-collapsed=true），不再被卸载让 CSS 过渡空转", () => {
    const open = sidebar(false);
    const shut = sidebar(true);
    expect(open).toContain('class="side-wrap"');
    expect(shut).toContain('class="side-wrap"'); // 关键：收起也在 DOM 里，宽度过渡才有得跑
    expect(shut).toContain('data-collapsed="true"');
    expect(open).toContain('data-collapsed="false"');
  });
  it("CSS 收合过渡仍在（width→0 + visibility 延迟）", () => {
    expect(css).toContain('.app[data-sidebar="collapsed"] .side-wrap {');
    expect(css).toMatch(/\.app\[data-sidebar="collapsed"\] \.side-wrap\s*\{[^}]*width: 0 !important/s);
  });
});

describe("R5 ② 折叠体：grid-rows 高度过渡取代 hidden 瞬切", () => {
  it("工具簇与过程带都走 grid-template-rows 过渡 + .fold-inner 裁剪层", () => {
    expect(procCss).toMatch(/\.toolcluster \.tool-group-body\s*\{[^}]*grid-template-rows: 0fr/s);
    expect(procCss).toMatch(/\.toolcluster\[data-open="true"\] \.tool-group-body\s*\{[^}]*grid-template-rows: 1fr/s);
    expect(procCss).toMatch(/\.process-fold-body\s*\{[^}]*grid-template-rows: 0fr/s);
    expect(procCss).toContain(".fold-inner");
    expect(procCss).not.toContain(".tool-group-body[hidden]");
    expect(procCss).not.toContain(".process-fold-body[hidden]");
  });
  it("减弱动效两路都关掉折叠过渡", () => {
    expect(css).toContain('[data-reduce-motion="true"] .process-fold-body');
    expect(procCss).toContain(".tool-group-body, .process-fold-body { transition: none; }");
  });
});

describe("R5 ③ 流式粒子：只在正在写的那一行", () => {
  it("live 行有粒子；历史行与等待态没有", () => {
    expect(renderToStaticMarkup(<Stream rows={liveRows} streaming waiting />)).toContain('class="spark-motes"');
    expect(renderToStaticMarkup(<Stream rows={doneRows} streaming={false} waiting={false} />)).not.toContain('class="spark-motes"');
    expect(renderToStaticMarkup(<Stream rows={[]} streaming waiting />)).not.toContain('class="spark-motes"');
  });
  it("粒子关键帧在场；减弱动效两路都下架", () => {
    expect(css).toContain("@keyframes mote-rise");
    expect(css).toMatch(/\.spark-motes \.mote\s*\{[^}]*animation: mote-rise/s);
    expect(css).toContain('[data-reduce-motion="true"] .spark-motes { display: none; }');
    expect(procCss).toContain(".spark-motes { display: none; }");
  });
});

import { afterEach, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { render } from "./helpers/render";
import { fire, reactPropsOf, type ElementNode } from "./helpers/dom-host";
import { ContextPane } from "../src/renderer/components/context/ContextPane";
import { ContextDetails } from "../src/renderer/components/context/ContextDetails";
import { SessionDetailsDialog } from "../src/renderer/components/SessionDetailsDialog";
import { ContextConnectors } from "../src/renderer/components/context/ContextConnectors";
import { ContextDeliveries } from "../src/renderer/components/context/ContextDeliveries";
import { ContextEnvironment } from "../src/renderer/components/context/ContextEnvironment";
import { Inspector } from "../src/renderer/components/Inspector";
import { PaneDock } from "../src/renderer/components/PaneDock";
import { BrowserHome } from "../src/renderer/components/BrowserHome";
import { projectContextConnections, projectContextPane, contextTabAfterPaneRemoval, contextTabForPane, paneKindForContextTab, type ConnectionState } from "../src/renderer/derived/context-pane";
import type { DeliveryTrailItem } from "../src/renderer/derived/trail";
import type { AgentEvent } from "../../../src/main/ipc-protocol";
import type { ImConnectionViewPayload, InstalledPluginRecord } from "../../../src/main/ipc-protocol";
import type { PluginPanelSnapshot } from "../../../src/agent/plugins";
import { setLocale } from "../src/renderer/state/locale";

afterEach(() => changeLocale("zh-CN"));

function changeLocale(locale: "zh-CN" | "en-US"): void {
  act(() => setLocale(locale));
}

const paneProps = {
  open: true,
  title: "Context",
  loading: false,
  error: null,
  onClose: () => {},
  onRetry: () => {},
  section: "context" as const,
  tab: "changes" as const,
  onSectionChange: () => {},
  onTabChange: () => {},
};

function elements(host: HTMLElement, selector: string): Element[] {
  return [...(host as unknown as { querySelectorAll(selector: string): Element[] }).querySelectorAll(selector)];
}

function query(host: HTMLElement, selector: string): ElementNode {
  return (host as unknown as { querySelector(selector: string): ElementNode }).querySelector(selector);
}

// ADR 0021：概览页已下架，右栏只剩固定三页（改动 / 文件 / 浏览器）；
// 概览页承载的四类事实改由 改动页 / 进度条 / 详情弹窗 各自承担（见 overview-pane.test.tsx）。
test("Context pane exposes the fixed three workbench tabs (Changes / Files / Browser)", () => {
  const host = document.createElement("div");
  render(<ContextPane {...paneProps}><div>workbench</div></ContextPane>, host);
  expect(elements(host, "[data-right-tab]").map((node) => node.getAttribute("data-right-tab")))
    .toEqual(["changes", "files", "browser"]);
  expect(host.querySelector('[data-right-tab="overview"]')).toBeNull();
  expect(host.querySelector('[data-context-tab="changes"]')).not.toBeNull();
  expect(host.querySelector('[data-right-tab="changes"]')?.getAttribute("aria-selected")).toBe("true");
  expect(host.querySelector('[data-cds="Panel"]')).not.toBeNull();
  expect(host.querySelector('[data-cds="Surface"]')).not.toBeNull();
});

test("Context tab selection and close emit real callbacks", () => {
  const host = document.createElement("div");
  let selected = "changes";
  let closed = false;
  render(
    <ContextPane
      {...paneProps}
      rightTab="changes"
      onRightTabChange={(next) => { selected = next; }}
      onClose={() => { closed = true; }}
    />,
    host,
  );
  fire(query(host, '[data-right-tab="browser"]'), "onClick");
  fire(query(host, "[data-context-close]"), "onClick");
  expect(selected).toBe("browser");
  expect(closed).toBe(true);
});

test("Context details exposes all five detail sub-tabs", () => {
  const host = document.createElement("div");
  render(<ContextDetails subTab="timeline" onSubTabChange={() => {}} />, host);
  const tabs = elements(host, "[data-detail-sub]");
  expect(tabs.map((node) => node.getAttribute("data-detail-sub")))
    .toEqual(["timeline", "plan", "usage", "environment", "connectors"]);
  expect(tabs.every((node) => node.tagName === "BUTTON")).toBe(true);
  expect(tabs[0]?.getAttribute("aria-pressed")).toBe("true");
  expect(tabs[1]?.getAttribute("aria-pressed")).toBe("false");
  expect(tabs[2]?.getAttribute("data-context-tab")).toBe("usage");
  expect(tabs[3]?.getAttribute("data-context-section")).toBe("environment");
  expect(tabs[4]?.getAttribute("data-context-section")).toBe("connectors");
});

test("Context details emits sub-tab changes", () => {
  const host = document.createElement("div");
  let selected = "timeline";
  render(<ContextDetails subTab="timeline" onSubTabChange={(next) => { selected = next; }} />, host);
  fire(query(host, '[data-detail-sub="usage"]'), "onClick");
  expect(selected).toBe("usage");
});

test("Context right-pane tabs support keyboard navigation", () => {
  const host = document.createElement("div");
  let selected: string = "changes";
  render(
    <ContextPane {...paneProps} rightTab="changes" onRightTabChange={(next) => { selected = next; }} />,
    host,
  );
  const tabs = elements(host, "[data-right-tab]") as unknown as ElementNode[];
  const handler = reactPropsOf(tabs[0])?.onKeyDown as ((event: unknown) => void) | undefined;
  expect(handler).toBeTypeOf("function");
  handler?.({ key: "ArrowRight", currentTarget: tabs[0], preventDefault(): void {} });
  expect(selected).toBe("files");
  handler?.({ key: "End", currentTarget: tabs[0], preventDefault(): void {} });
  expect(selected).toBe("browser");
});

test("closed Context pane is inert and hidden from accessibility", () => {
  const host = document.createElement("div");
  render(
    <ContextPane {...paneProps} open={false} section="context" tab="changes" onSectionChange={() => {}} onTabChange={() => {}} />,
    host,
  );
  expect(host.querySelector("[data-context-root]")?.getAttribute("data-open")).toBe("false");
  expect(host.querySelector("[data-context-root]")?.getAttribute("aria-hidden")).toBe("true");
  expect(host.querySelector("[data-context-root]")?.hasAttribute("inert")).toBe(true);
});

test("Context pane renders loading/error/retry and restores opener focus on close", () => {
  const wrapper = document.createElement("div");
  const opener = document.createElement("button");
  const host = document.createElement("div");
  wrapper.appendChild(opener);
  wrapper.appendChild(host);
  opener.focus();
  let retried = false;
  render(
    <ContextPane {...paneProps} error="offline" onRetry={() => { retried = true; }} section="context" tab="changes" onSectionChange={() => {}} onTabChange={() => {}} />,
    host,
  );
  expect(host.textContent).toContain("offline");
  fire(query(host, "[data-context-retry]"), "onClick");
  expect(retried).toBe(true);
  fire(query(host, "[data-context-close]"), "onClick");
  expect(document.activeElement).toBe(opener);
  const loading = document.createElement("div");
  render(<ContextPane {...paneProps} loading section="context" tab="changes" onSectionChange={() => {}} onTabChange={() => {}} />, loading);
  expect(loading.querySelector("[data-context-loading]")).not.toBeNull();
});

test("Context projection keeps workspace and connector state isolated", () => {
  const connections: ConnectionState[] = [{ id: "mcp-1", kind: "mcp", name: "Files", status: "connected" }];
  const projection = projectContextPane([], "/workspace/a", "/workspace/a-worktree", connections);
  expect(projection.environment).toEqual({ computer: true, workspace: "/workspace/a", worktree: "/workspace/a-worktree" });
  expect(projection.connectors).toEqual(connections);
});

test("Connectors renders honest empty and error states", () => {
  changeLocale("en-US");
  const empty = document.createElement("div");
  render(<ContextConnectors connections={[]} loading={false} error={null} />, empty);
  expect(empty.textContent).toContain("No connectors");
  const failed = document.createElement("div");
  let retried = false;
  render(<ContextConnectors connections={[]} loading={false} error="offline" onRetry={() => { retried = true; }} />, failed);
  expect(failed.textContent).toContain("offline");
  expect(failed.querySelector('[data-cds="Banner"]')).not.toBeNull();
  const retry = elements(failed, "button").find((node) => node.textContent?.includes("Retry"));
  expect(retry).toBeDefined();
  fire(retry as unknown as ElementNode, "onClick");
  expect(retried).toBe(true);
  changeLocale("zh-CN");
});

test("Connectors localizes the channel-status fallback without leaking an internal code", () => {
  changeLocale("en-US");
  const english = document.createElement("div");
  render(<ContextConnectors connections={[]} loading={false} error="channel-status-unavailable" />, english);
  expect(english.textContent).toContain("Channel status unavailable");
  expect(english.textContent).not.toContain("channel-status-unavailable");
  changeLocale("zh-CN");
  const chinese = document.createElement("div");
  render(<ContextConnectors connections={[]} loading={false} error="channel-status-unavailable" />, chinese);
  expect(chinese.textContent).toContain("渠道状态不可用");
  expect(chinese.textContent).not.toContain("channel-status-unavailable");
});

test("Connectors lists real connection state without inventing success", () => {
  changeLocale("en-US");
  const host = document.createElement("div");
  render(
    <ContextConnectors
      connections={[{ id: "mcp-1", kind: "mcp", name: "Files", status: "error", detail: "handshake failed" }]}
      loading={false}
      error={null}
    />,
    host,
  );
  expect(host.textContent).toContain("Files");
  expect(host.textContent).toContain("MCP");
  expect(host.textContent).toContain("Error");
  expect(host.textContent).toContain("handshake failed");
  expect(host.textContent).not.toContain("Connected");
});

test("Context right workbench tabs follow the active locale", () => {
  changeLocale("en-US");
  const english = document.createElement("div");
  render(<ContextPane {...paneProps} rightTab="changes" section="context" tab="changes" onSectionChange={() => {}} onTabChange={() => {}} />, english);
  expect(english.textContent).not.toContain("Overview");
  expect(english.textContent).toContain("Changes");
  expect(english.textContent).toContain("Files");
  expect(english.textContent).toContain("Browser");
  changeLocale("zh-CN");
  const chinese = document.createElement("div");
  render(<ContextPane {...paneProps} rightTab="changes" section="context" tab="changes" onSectionChange={() => {}} onTabChange={() => {}} />, chinese);
  expect(chinese.textContent).not.toContain("概览");
  expect(chinese.textContent).toContain("改动");
  expect(chinese.textContent).toContain("文件");
  expect(chinese.textContent).toContain("浏览器");
});

test("SessionDetailsDialog hosts the five detail sub-tabs inside ModalSurface", () => {
  const previousAgent = (window as unknown as { agent: unknown }).agent;
  Object.defineProperty(window, "agent", {
    configurable: true,
    value: {
      getState: () => Promise.resolve({}),
      pluginsInstalled: () => Promise.resolve([]),
      imList: () => Promise.resolve([]),
    },
  });
  try {
    const host = document.createElement("div");
    render(
      <SessionDetailsDialog
        sessionKey="ws::s1"
        initialSubTab="environment"
        events={[]}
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
    expect(host.querySelector(".session-details-modal")).not.toBeNull();
    expect(elements(host, "[data-detail-sub]").map((node) => node.getAttribute("data-detail-sub")))
      .toEqual(["timeline", "plan", "usage", "environment", "connectors"]);
    expect(host.textContent).toContain("/workspace/a");
  } finally {
    Object.defineProperty(window, "agent", { configurable: true, value: previousAgent });
  }
});

test("connector mapping preserves real MCP, channel, and plugin sub-states", () => {
  const runtime = {
    plugins: [],
    mcpServers: [
      { plugin: "builtin", server: "live", state: "connected", tools: [] },
      { plugin: "builtin", server: "broken", state: "failed", tools: [], error: "handshake" },
      { plugin: "builtin", server: "retry", state: "reconnecting", tools: [] },
      { plugin: "builtin", server: "untrusted", state: "untrusted", tools: [] },
      { plugin: "builtin", server: "off", state: "disabled", tools: [] },
    ],
    errors: [{ plugin: "broken-plugin", message: "load failed" }],
  } as unknown as PluginPanelSnapshot;
  const installed = [
    { entryId: "enabled", manifestName: "enabled-plugin", scope: "user", workspace: null, enabled: true },
    { entryId: "disabled", manifestName: "disabled-plugin", scope: "user", workspace: null, enabled: false },
    { entryId: "other", manifestName: "other-project", scope: "project", workspace: "/workspace/b", enabled: true },
  ] as InstalledPluginRecord[];
  const channels = [
    { id: "ready", platform: "feishu", workspace: "/workspace/a", status: { state: "ready" } },
    { id: "off", platform: "email", workspace: "/workspace/a", status: { state: "off" } },
    { id: "retry", platform: "feishu", workspace: "/workspace/a", status: { state: "retrying" } },
    { id: "error", platform: "email", workspace: "/workspace/a", status: { state: "error", error: "token expired" } },
    { id: "other", platform: "feishu", workspace: "/workspace/b", status: { state: "ready" } },
  ] as ImConnectionViewPayload[];
  const rows = projectContextConnections(runtime, installed, channels, "/workspace/a");
  expect(rows.filter((row) => row.kind === "mcp").map(({ id, status, detail }) => ({ id, status, detail }))).toEqual([
    { id: "mcp:builtin/live", status: "connected", detail: undefined },
    { id: "mcp:builtin/broken", status: "error", detail: "handshake" },
    { id: "mcp:builtin/retry", status: "disconnected", detail: "reconnecting" },
    { id: "mcp:builtin/untrusted", status: "disconnected", detail: "untrusted" },
    { id: "mcp:builtin/off", status: "disconnected", detail: "disabled" },
  ]);
  expect(rows.find((row) => row.id === "channel:ready")?.status).toBe("connected");
  expect(rows.find((row) => row.id === "channel:off")?.status).toBe("disconnected");
  expect(rows.find((row) => row.id === "channel:retry")?.detail).toBe("retrying");
  expect(rows.find((row) => row.id === "channel:error")?.detail).toBe("token expired");
  expect(rows.find((row) => row.id === "plugin:enabled")).toMatchObject({ status: "disconnected", detail: "enabled" });
  expect(rows.find((row) => row.id === "plugin:disabled")?.status).toBe("disconnected");
  expect(rows.find((row) => row.id === "plugin:broken-plugin")?.status).toBe("error");
  expect(rows.some((row) => row.id.includes("other-project") || row.id === "channel:other")).toBe(false);
});

test("Environment reports real worktree isolation without inventing a path", () => {
  changeLocale("en-US");
  const host = document.createElement("div");
  render(<ContextEnvironment workspace="/workspace/a" isolated />, host);
  expect(host.textContent).toContain("This computer");
  expect(host.textContent).toContain("/workspace/a");
  expect(host.textContent).toContain("Worktree");
  expect(host.textContent).toContain("Isolated worktree");
  expect(host.textContent).not.toContain("/workspace/a-worktree");
  expect(projectContextPane([], "/workspace/a", null, []).environment.worktree).toBeNull();
});

test("embedded Inspector selects controlled tabs without restoring its standalone nav", () => {
  changeLocale("zh-CN");
  const events = [
    { type: "user_message", content: "改文件", ts: 1 },
    { type: "plan_proposed", callId: "p1", plan: { goal: "保留计划", files: [] }, ts: 2 },
  ] as unknown as AgentEvent[];
  const html = renderToStaticMarkup(<Inspector events={events} embedded activeTab="plan" />);
  expect(html).toContain("保留计划");
  expect(html).not.toContain('class="isp-tabs"');
  expect(html).not.toContain('aria-label="打开窗格"');
});

test("embedded Inspector localizes Plan and empty states in English", () => {
  changeLocale("en-US");
  const events = [
    { type: "user_message", content: "Make a plan", ts: 1 },
    { type: "plan_proposed", callId: "p1", plan: { goal: "Keep the plan", files: [] }, ts: 2 },
  ] as unknown as AgentEvent[];
  const plan = renderToStaticMarkup(<Inspector events={events} embedded activeTab="plan" />);
  expect(plan).toContain("Pending");
  expect(plan).toContain("0 files");
  expect(plan).not.toContain("待决");
  const empty = renderToStaticMarkup(<Inspector events={[]} embedded />);
  expect(empty).toContain("No changes in this session yet");
  expect(empty).not.toContain("当前会话还没有改动");
});

test("controlled PaneDock keeps all embedded panes mounted while selecting one", () => {
  const html = renderToStaticMarkup(
    <PaneDock tabs={["file", "terminal", "browser"]} events={[]} onClose={() => {}} inPopout activeKind="terminal" />,
  );
  expect(html).toContain('data-pane="file"');
  expect(html).toContain('data-pane="terminal"');
  expect(html).toContain('data-pane="browser"');
  expect(html).toMatch(/data-pane="terminal" data-active="true"/);
  expect(html).not.toContain('class="pane-nav"');
});

test("embedded PaneDock exposes active-pane popout and close actions", () => {
  const html = renderToStaticMarkup(
    <PaneDock
      tabs={["file", "terminal", "browser"]}
      events={[]}
      onClose={() => {}}
      onPopout={() => {}}
      inPopout
      activeKind="terminal"
      showActiveActions
    />,
  );
  expect(html).toContain('data-pane-active-actions="true"');
  expect(html).toContain('aria-label="弹出终端窗格"');
  expect(html).toContain('aria-label="关闭终端窗格"');
});

test("Context embedded tabs map to the tracked pane kinds used by close and toggle commands", () => {
  expect(paneKindForContextTab("files")).toBe("file");
  expect(paneKindForContextTab("terminal")).toBeNull();
  expect(paneKindForContextTab("browser")).toBe("browser");
  expect(paneKindForContextTab("changes")).toBeNull();
  expect(paneKindForContextTab("timeline")).toBeNull();
  expect(paneKindForContextTab("plan")).toBeNull();
  expect(paneKindForContextTab("usage")).toBeNull();
});

test("closing the active embedded pane falls back to a remaining pane, then Changes", () => {
  expect(contextTabForPane("file")).toBe("files");
  expect(contextTabForPane("terminal")).toBeNull();
  expect(contextTabForPane("browser")).toBe("browser");
  expect(contextTabAfterPaneRemoval(
    ["file", "browser", "changes"],
    ["file", "changes"],
    "browser",
  )).toBe("files");
  expect(contextTabAfterPaneRemoval(
    ["file", "changes"],
    ["changes"],
    "files",
  )).toBe("changes");
  expect(contextTabAfterPaneRemoval(
    ["file", "browser"],
    ["file", "browser"],
    "browser",
  )).toBe("browser");
  expect(contextTabAfterPaneRemoval(
    ["file", "browser"],
    ["changes"],
    "browser",
  )).toBe("changes");
});

test("Connectors localizes known runtime sub-state codes without hiding real errors", () => {
  const connections: ConnectionState[] = [
    { id: "mcp-retry", kind: "mcp", name: "Retry", status: "disconnected", detail: "reconnecting" },
    { id: "mcp-untrusted", kind: "mcp", name: "Untrusted", status: "disconnected", detail: "untrusted" },
    { id: "mcp-off", kind: "mcp", name: "Off", status: "disconnected", detail: "disabled" },
    { id: "channel-off", kind: "channel", name: "Channel off", status: "disconnected", detail: "off" },
    { id: "channel-retry", kind: "channel", name: "Channel retry", status: "disconnected", detail: "retrying" },
    { id: "channel-error", kind: "channel", name: "Channel error", status: "error", detail: "token expired" },
  ];
  changeLocale("en-US");
  const english = document.createElement("div");
  render(<ContextConnectors connections={connections} loading={false} error={null} />, english);
  const englishDetails = elements(english, ".context-connection-detail").map((node) => node.textContent);
  expect(englishDetails).toEqual(["Reconnecting", "Untrusted", "Disabled", "Off", "Retrying", "token expired"]);
  changeLocale("zh-CN");
  const chinese = document.createElement("div");
  render(<ContextConnectors connections={connections} loading={false} error={null} />, chinese);
  const chineseDetails = elements(chinese, ".context-connection-detail").map((node) => node.textContent);
  expect(chineseDetails).toEqual(["重连中", "不受信任", "已禁用", "已关闭", "重试中", "token expired"]);
});

test("embedded browser home renders its exposed controls in the active locale", () => {
  changeLocale("en-US");
  const html = renderToStaticMarkup(<BrowserHome onFocusAddress={() => {}} />);
  expect(html).toContain("Open a web page or preview the project");
  expect(html).toContain("Enter a URL");
  expect(html).not.toContain("打开网页或预览项目");
});

test("delivery summaries live in Context and preserve earlier-delivery expansion and file focus", () => {
  changeLocale("zh-CN");
  const items: DeliveryTrailItem[] = [1, 2].map((round) => ({
    kind: "card",
    delivery: {
      round,
      files: [{ path: `file-${String(round)}.ts`, change: "modified" }],
      verification: { status: "absent", attempts: 0, latest: null },
      unverifiedFiles: [],
      nextAction: "",
    },
  }));
  let focused = "";
  let expandedFor: string | null = null;
  const previousAgent = (window as unknown as { agent: unknown }).agent;
  Object.defineProperty(window, "agent", { configurable: true, value: { changeDiff: () => new Promise(() => {}) } });
  const host = document.createElement("div");
  const view = (): React.JSX.Element => (
    <ContextDeliveries
      items={items}
      activeId="session-a"
      activeWorkspace="/workspace/a"
      expandedFor={expandedFor}
      onExpandedFor={(next) => { expandedFor = next; }}
      onOpenChanges={(round, path) => { focused = `${String(round)}:${path}`; }}
    />
  );
  const root = render(view(), host);
  expect(host.textContent).toContain("file-2.ts");
  expect(host.textContent).not.toContain("file-1.ts");
  fire(query(host, ".delivery-earlier"), "onClick");
  act(() => root.render(view()));
  expect(query(host, ".delivery-earlier").getAttribute("aria-expanded")).toBe("true");
  fire(query(host, ".changes-head"), "onClick");
  expect(focused).toBe("1:file-1.ts");
  const source = readFileSync(new URL("../src/renderer/panes/WorkbenchView.tsx", import.meta.url), "utf8");
  expect(source).not.toContain("<ChangeSummaryCard");
  Object.defineProperty(window, "agent", { configurable: true, value: previousAgent });
});

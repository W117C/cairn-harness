// 六张参考图的判卷（2026-12-22 版式）：纯读数 → 卡片 → 输入区 → 上下文面板 → chip → 环境/启动器。
//
// 钉两件事：① 参考图要的那几格**真在场**（DOM 与读数）；② 只摆真实数据——没有的数据给空态
// 或「—」，不许造数（不建假连接器、不写 +0 −0、不摆按了没反应的键帽）。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentEvent } from "../../../src/events";
import { Composer } from "../src/renderer/components/Composer";
import { TurnProgress } from "../src/renderer/components/WorkStatusPanel";
import { TurnDiffChips, DiffFileChip } from "../src/renderer/components/DiffFileChip";
import { EnvironmentPanel } from "../src/renderer/components/EnvironmentPanel";
import { PaneLauncher } from "../src/renderer/components/PaneLauncher";
import { UsageMeter } from "../src/renderer/components/UsageMeter";
import { todoProjection } from "../src/renderer/derived/todo";
import { formatRunElapsed, turnStartedAtOf } from "../src/renderer/derived/run-status";
import { middleTruncate, parentPathLabel } from "../src/renderer/derived/format-label";
import { paneShortcutKeys } from "../src/renderer/pane-shortcuts";
import { STR } from "../src/renderer/strings";
import { readAppSurface, readRendererFile } from "./helpers/app-surface";

const noop = (): void => undefined;

describe("参考版式的纯读数（derived）", () => {
  it("中段省略：短的照原样，长的保头尾且总长就是帽", () => {
    expect(middleTruncate("cairn-harness", 20)).toBe("cairn-harness");
    const cut = middleTruncate("worktree-kernel-opt", 16);
    expect(cut).toContain("...");
    expect(cut.length).toBe(16);
    expect(cut.startsWith("worktree")).toBe(true);
    expect(cut.endsWith("opt")).toBe(true);
  });

  it("父目录标签：路径尾随斜杠先剥掉；根路径不给假名字", () => {
    expect(parentPathLabel("/Users/me/Downloads/cairn-harness")).toBe("Downloads");
    expect(parentPathLabel("/Users/me/Downloads/cairn-harness/")).toBe("Downloads");
    expect(parentPathLabel("/")).toBe("");
    expect(parentPathLabel(null)).toBe("");
  });

  it("已运行时长：≥60s 走「分 秒」，不足一分钟只报秒", () => {
    expect(formatRunElapsed(251_000)).toBe("4m 11s");
    expect(formatRunElapsed(45_000)).toBe("45s");
    expect(formatRunElapsed(0)).toBe("0s");
  });

  it("本轮起点：取最后一条主会话 user_message 的 ts，跳过插话与 worker 子流", () => {
    const events = [
      { type: "user_message", content: "开工", ts: 1_000 },
      { type: "assistant_delta", text: "…", ts: 1_100 },
      { type: "user_message", content: "插话", origin: { kind: "steering" }, ts: 2_000 },
      { type: "user_message", content: "子代理", agent_id: "worker-1", ts: 3_000 },
    ] as unknown as AgentEvent[];
    expect(turnStartedAtOf(events)).toBe(1_000);
    expect(turnStartedAtOf([{ type: "assistant_delta", text: "x" }] as unknown as AgentEvent[])).toBeNull();
  });
});

describe("Ref 1 任务卡（WorkStatusPanel.TurnProgress）", () => {
  const todos = todoProjection([
    { type: "user_message", content: "干活" },
    { type: "todo_updated", callId: "t1", items: [{ text: "甲", state: "done" }, { text: "乙", state: "pending" }, { text: "丙", state: "pending" }] },
  ] as unknown as AgentEvent[])!;

  it("卡头视觉上收起（summary 仍在 DOM，读屏可达），清单照旧", () => {
    const html = renderToStaticMarkup(<TurnProgress todos={todos} />);
    expect(html).toContain("<details");
    expect(html).toContain('class="tp-head"');
    expect(html).toContain('1/3');
    expect(html).toContain("lucide-circle-dot");
    expect(html).toContain("lucide-circle-dashed");
  });

  it("卡片样式：16px 圆角、无删除线（参考图只弱化文字）", () => {
    const css = readRendererFile("components/turn-progress-card.css");
    expect(css).toMatch(/\.turn-progress\s*{[^}]*border-radius:\s*16px/s);
    expect(css).toMatch(/\.tp-head\s*{[^}]*clip-path:\s*inset\(50%\)/s);
    expect(css).toMatch(/\.ws-item\.done \.ws-item-text\s*{\s*text-decoration:\s*none;/);
  });
});

const composerBase = {
  mode: "default" as const,
  activeId: "s1",
  providerInfo: null,
  pickerValue: null,
  events: [],
  usage: { inputTokens: 0, outputTokens: 0, usageCount: 0, cacheReadTokens: 0, lastInputTokens: 0 },
  phaseLabel: "执行工具",
  phase: "tool" as const,
  steps: 0,
  onSend: noop,
  onCancel: noop,
  onModeChange: noop,
  onModelChange: noop,
  onCompact: noop,
};

describe("Ref 1/2 输入区：运行状态行 + 排队提示 + 底部状态条", () => {
  const composerSrc = readFileSync(fileURLToPath(new URL("../src/renderer/components/Composer.tsx", import.meta.url)), "utf8");

  it("运行状态行搬到输入卡之外、卡之上（参照图里它就是卡上方那一行）", () => {
    expect(composerSrc.indexOf('className="cc-phase"')).toBeGreaterThan(-1);
    expect(composerSrc.indexOf('className="cc-phase"')).toBeLessThan(composerSrc.indexOf('className="composer-card"'));
  });

  it("运行中带本轮起点 ⇒ 报已运行时长，并给展开活动面板的箭头", () => {
    const html = renderToStaticMarkup(
      <Composer {...composerBase} running stopped={false} runSteps={2} turnStartedAt={Date.now() - 251_000} onOpenActivity={noop} />,
    );
    expect(html).toContain("cc-phase-time");
    expect(html.match(/cc-phase-time[^>]*>(\d+m \d+s|\d+s)</)?.[1]).toMatch(/^(\d+m \d+s|\d+s)$/);
    expect(html).toContain("cc-phase-more");
    expect(html).toContain(STR.composer.openActivityAria);
  });

  it("没有本轮起点 / 没有去处 ⇒ 不多摆那两份（不造假读数、不摆死按钮）", () => {
    const html = renderToStaticMarkup(<Composer {...composerBase} running stopped={false} />);
    expect(html).toContain("cc-phase");
    expect(html).not.toContain("cc-phase-time");
    expect(html).not.toContain("cc-phase-more");
  });

  it("空框 + 运行中：输入框里给出「⌘↵ 排队」，占位文案属性仍在（只是同格不出声）", () => {
    const html = renderToStaticMarkup(<Composer {...composerBase} running stopped={false} />);
    expect(html).toContain('data-queue-hint="true"');
    expect(html).toContain("cc-queue-hint");
    expect(html).toContain(STR.composer.queueInlineHint);
    expect(html).toContain(STR.composer.queueInlineKeys);
    expect(html).toContain(STR.composer.queuePlaceholder);
    // 空闲时不摆提示
    const idle = renderToStaticMarkup(<Composer {...composerBase} running={false} stopped={false} />);
    expect(idle).not.toContain("cc-queue-hint");
  });

  it("底部状态条：项目名中段省略、本地用笔电图标、分支单独一条带真分支名", () => {
    const html = renderToStaticMarkup(
      <Composer
        {...composerBase}
        running={false}
        stopped={false}
        desktopMode="code"
        projectLabel="cairn-harness-with-a-very-long-name"
        onRevealWorkspace={noop}
        workspacePath="/Users/me/Downloads/cairn-harness"
        branch="worktree-kernel-opt"
        isGitRepo
      />,
    );
    expect(html).toContain("row3");
    expect(html).toContain(`aria-label="${STR.workProduct.reveal}"`);
    expect(html).toContain('title="/Users/me/Downloads/cairn-harness"');
    expect(html).toContain('class="workspace-info strip-branch"');
    expect(html).toContain('title="worktree-kernel-opt"');
    expect(html).toContain("lucide-git-branch");
    expect(html).toContain("lucide-laptop");
    expect(html).not.toContain("cairn-harness-with-a-very-long-name");
  });
});

describe("Ref 3 上下文面板（UsageMeter）", () => {
  const SURFACE = {
    type: "surface_account" as const, attemptSeq: 1,
    declaredToolCount: 2, declaredToolSpecChars: 800, sentToolCount: 2, sentToolSpecChars: 800,
    baseSystemChars: 680, volatileChars: 1280, memoryChars: 200, skillsBlockChars: 400,
    mapChars: 60, attachmentContextChars: 0, limitChars: 48000, overChars: 0,
    shortened: ["read_file", "grep"], dropped: ["edit_file"], unresolvable: false, prefixStableChars: 0, faceChanged: false,
  };
  const RUNTIME_FACE = {
    type: "session_meta_update" as const, patch: {},
    runtimeFace: {
      toolFace: "0123456789abcdef", toolNames: ["read_file"],
      pluginFace: "0123456789abcdef", plugins: ["alpha@0123456789abcdef"],
      settingsFace: "0123456789abcdef",
      settings: { kernelProfile: "standard", kernelCompactionRatio: "0.8" },
      appVersion: "0.2.0", protocolVersion: 59,
    },
  };
  const events = [
    { type: "user_message", content: "x".repeat(4000) },
    SURFACE,
    { type: "usage", inputTokens: 800, outputTokens: 100, lastInputTokens: 1000 },
    RUNTIME_FACE,
  ] as unknown as AgentEvent[];
  const usage = { inputTokens: 500, outputTokens: 100, usageCount: 2, cacheReadTokens: 400, lastInputTokens: 1000 };
  const meter = (over: Partial<Parameters<typeof UsageMeter>[0]> = {}): string =>
    renderToStaticMarkup(
      <UsageMeter usage={usage} steps={3} ctxWindow={128_000} events={events} open onOpenChange={noop} onCompact={noop} {...over} />,
    );

  it("自动压缩那行下面有解释（只在真有阈值时才出现）", () => {
    expect(meter()).toContain('class="ctx-note"');
    const noFace = meter({ events: [{ type: "user_message", content: "x".repeat(4000) }, SURFACE] as unknown as AgentEvent[] });
    expect(noFace).not.toContain("ctx-auto");
    expect(noFace).not.toContain('class="ctx-note"');
  });

  it("图例按参考次序读：消息 → 工具 → 系统 → 技能 → 记忆 → 其他；次要桶有弱化标记", () => {
    const html = meter();
    const order = ["messages", "tools", "system", "skills", "memory", "other"].map((k) => html.indexOf(`ctx-seg-${k}" aria-hidden`));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('data-muted="true"');
    expect(html).toContain('data-estimate="true"');
  });

  it("精简/省略的工具另起两行，条数是真的、百分比列老实给「—」", () => {
    const html = meter();
    expect(html).toContain(STR.composer.ctxShortenedTools + STR.composer.ctxDeferredSuffix);
    expect(html).toContain(STR.composer.ctxDroppedTools + STR.composer.ctxDeferredSuffix);
    expect(html).toContain("2 项");
    expect(html).toContain(STR.composer.dash);
  });

  it("折叠明细里给真插件名（取自运行时面，去指纹后缀）", () => {
    const html = meter();
    expect(html).toContain(STR.composer.ctxPluginsLabel);
    expect(html).toContain("alpha");
    expect(html).not.toContain("alpha@0123456789abcdef");
  });

  it("六桶色板按参考图重排（系统绿 / 技能灰 / 记忆暖灰 / 其他紫），亮暗两档都在", () => {
    const tokens = readFileSync(fileURLToPath(new URL("../src/renderer/tokens.css", import.meta.url)), "utf8");
    const darkAt = tokens.search(/\[data-theme="dark"\]\s*\{/);
    expect(darkAt).toBeGreaterThan(0);
    const light = tokens.slice(0, darkAt);
    const dark = tokens.slice(darkAt);
    expect(light).toMatch(/--ctx-seg-system:\s*158 46% 45%;/);
    expect(light).toMatch(/--ctx-seg-other:\s*262 55% 66%;/);
    expect(dark).toMatch(/--ctx-seg-system:\s*158 42% 54%;/);
    expect(dark).toMatch(/--ctx-seg-other:\s*258 65% 72%;/);
  });
});

describe("Ref 4 内联改动 chip（DiffFileChip）", () => {
  it("单枚：代码图标 + 文件名 + 增删行数（读不到就给「…」，不是 +0 −0）", () => {
    const html = renderToStaticMarkup(<DiffFileChip path="src/perf-baseline.ts" stat={undefined} onClick={noop} />);
    expect(html).toContain('class="diff-file-chip"');
    expect(html).toContain("lucide-code");
    expect(html).toContain("perf-baseline.ts");
    expect(html).toContain(STR.diffChip.loading);
    expect(html).not.toContain("+0");
    const withCounts = renderToStaticMarkup(
      <DiffFileChip path="src/perf-baseline.ts" stat={{ kind: "counts", add: 45, del: 1 }} onClick={noop} />,
    );
    expect(withCounts).toContain("+45");
    expect(withCounts).toContain("−1");
  });

  it("一轮改动最多摆 4 枚，余下的并成「另 N 个文件」；没有文件就整块不摆", () => {
    const files = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"].map((path) => ({ path }));
    const html = renderToStaticMarkup(<TurnDiffChips files={files} onOpenFile={noop} onOpenAll={noop} />);
    expect((html.match(/class="diff-file-chip"/g) ?? []).length).toBe(4);
    expect(html).toContain(STR.diffChip.moreLabel.replace("{n}", "1"));
    expect(renderToStaticMarkup(<TurnDiffChips files={[]} onOpenFile={noop} />)).toBe("");
  });
});

describe("Ref 5 环境面板（EnvironmentPanel）", () => {
  const RUNTIME_FACE = (plugins: string[]) => ({
    type: "session_meta_update" as const, patch: {},
    runtimeFace: {
      toolFace: "0123456789abcdef", toolNames: ["read_file"],
      pluginFace: "0123456789abcdef", plugins,
      settingsFace: "0123456789abcdef", settings: {}, appVersion: "0.2.0", protocolVersion: 59,
    },
  });
  const events = [
    { type: "user_message", content: "改文件", ts: 1 },
    { type: "tool_call", id: "t1", name: "edit_file", args: { path: "src/a.ts" }, ts: 2 },
    { type: "tool_result", callId: "t1", ok: true, change: "modified", snapshotId: "s1", ts: 3 },
    RUNTIME_FACE(["alpha@0123456789abcdef"]),
  ] as unknown as AgentEvent[];

  it("三段齐在场：环境 / 连接器 / 变更；项目行给父目录元信息，独立工作区只在 isolated 时出现", () => {
    const html = renderToStaticMarkup(
      <EnvironmentPanel
        events={events}
        project="cairn-harness"
        workspacePath="/Users/me/Downloads/cairn-harness"
        branch="worktree-kernel-opt"
        onOpenPane={noop}
        onOpenDestination={noop}
        onOpenSettingsSection={noop}
      />,
    );
    expect(html).toContain(STR.envPanel.title);
    expect(html).toContain(STR.envPanel.connectorsTitle);
    expect(html).toContain(STR.envPanel.changesTitle);
    expect(html).toContain("cairn-harness");
    expect(html).toContain("Downloads");
    expect(html).toContain("lucide-laptop");
    expect(html).toContain("lucide-brain");
    expect(html).toContain("lucide-notebook-pen");
    expect(html).not.toContain(STR.envPanel.isolatedMeta);
    const isolated = renderToStaticMarkup(
      <EnvironmentPanel events={events} project="cairn-harness" workspacePath="/tmp/w/cairn-harness" branch="wt" isolated />,
    );
    expect(isolated).toContain(STR.envPanel.isolatedMeta);
  });

  it("连接器只读运行时面：真插件名在场、没有假连接器、超过 3 个才给「显示更多」", () => {
    const html = renderToStaticMarkup(
      <EnvironmentPanel events={events} project="p" workspacePath="/x/p" branch={null} />,
    );
    expect(html).toContain("alpha");
    expect(html).not.toContain("Context7");
    expect(html).not.toContain("Create PR");
    expect(html).not.toContain(STR.envPanel.showMore.split("{n}")[0] ?? "显示更多");
    const many = renderToStaticMarkup(
      <EnvironmentPanel
        events={[...events, RUNTIME_FACE(["alpha", "beta", "gamma", "delta", "epsilon"])] as unknown as AgentEvent[]}
        project="p" workspacePath="/x/p" branch={null}
      />,
    );
    expect(many).toContain("alpha");
    expect(many).not.toContain("epsilon");
    expect(many).toContain("显示更多");
  });

  it("没有插件 / 没有改动时给诚实空态，不摆空表", () => {
    const bare = renderToStaticMarkup(
      <EnvironmentPanel events={[]} project="p" workspacePath="/x/p" branch={null} />,
    );
    expect(bare).toContain(STR.envPanel.connectorsEmpty);
    expect(bare).toContain(STR.envPanel.changesEmpty);
  });
});

describe("Ref 6 窗格启动器（PaneLauncher）", () => {
  const html = renderToStaticMarkup(
    <PaneLauncher events={[]} activeId="s1" workspace="/x/p" onOpenPane={noop} />,
  );

  it("六个入口齐在场，键帽只摆真绑得上的那几个", () => {
    for (const label of ["变更", "浏览器", "文件", "终端", "旁路"]) expect(html).toContain(label);
    expect(html).toContain(STR.launcher.backgroundLabel);
    expect(html).toContain(paneShortcutKeys("changes"));
    expect(html).toContain(paneShortcutKeys("browser"));
    expect(html).toContain(paneShortcutKeys("file"));
    expect(html).toContain(paneShortcutKeys("terminal"));
    expect(html).toContain(paneShortcutKeys("sidechat"));
    expect(html).toContain("lucide-layers");
  });

  it("后台任务那一行没有快捷键（没绑键就不摆装饰键帽）", () => {
    const row = html.slice(html.indexOf(STR.launcher.backgroundLabel) - 400, html.indexOf(STR.launcher.backgroundLabel) + 120);
    expect(row).not.toContain("launcher-keys");
    expect(html).not.toContain("⌘⇧T");
  });
});

describe("接线：右栏外壳与任务卡都挂在真调用面上", () => {
  const surface = readAppSurface();
  const inspector = readRendererFile("panes/workbench-inspector.tsx");

  it("右栏用外壳条 + 替代视图插槽，旧的快捷按钮条退场", () => {
    expect(inspector).toContain("insp-shell-bar");
    expect(inspector).toContain("insp-alt-slot");
    expect(inspector).not.toContain("panel-quick-bar");
    expect(inspector).toContain("{!hidden && <Inspector");
  });

  it("Composer 新增的读数接上了真数据源（本轮起点来自事件流）", () => {
    expect(surface).toContain("turnStartedAtOf(events)");
    expect(surface).toContain("turnStartedAt={turnStartedAt}");
    expect(surface).toContain("middleTruncate");
    expect(surface).toContain("TurnDiffChips");
  });
});

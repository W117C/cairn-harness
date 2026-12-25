// P3-2 检查器判卷（计划稿 Task P3-2）：判卷先红——本文件先于实现落盘。
//   ③ changedFilesOf：跨轮聚合去重（同文件取最新快照/轮次）+ 首现序。
//   ④ Inspector SSR：三 Tab（无数据 Tab 隐藏）/ 默认选第一个可用 / 撤销钮（有快照才显示）/
//     ＋菜单接七窗格 / 全空引导文案 / initialTab 判卷面。
//   ⑤ App 接线哨兵：右 Panel collapsible 默认收起 + ⌘⌥I 开合 + timeline 跳转锚 + snapshotRestore 接线。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AgentEvent } from "../../../src/events";
import { changedFilesOf } from "../src/renderer/components/panes";
import { Inspector, inspectorTabIndexForKey } from "../src/renderer/components/Inspector";
import { readAppSurface } from "./helpers/app-surface";

const appSrc = readAppSurface();

// 夹具：b.ts 新建（快照 s1）＋ c.ts 新建（无快照）；a.ts 两轮修改（快照 s2 → s3）；一轮 plan。
const events = [
  { type: "user_message", content: "改文件", ts: 1000 },
  { type: "plan_proposed", callId: "p1", plan: { goal: "把 a 改顺", files: [{ action: "edit", path: "a.ts", summary: "保持行为" }] }, ts: 1050 },
  { type: "tool_call", id: "t1", name: "write_file", args: { path: "b.ts" }, ts: 1100 },
  { type: "tool_result", callId: "t1", ok: true, change: "created", snapshotId: "s1", ts: 1200 },
  { type: "tool_call", id: "t2", name: "write_file", args: { path: "c.ts" }, ts: 1250 },
  { type: "tool_result", callId: "t2", ok: true, change: "created", ts: 1260 },
  { type: "tool_call", id: "t3", name: "edit_file", args: { path: "a.ts" }, ts: 1300 },
  { type: "tool_result", callId: "t3", ok: true, change: "modified", snapshotId: "s2", ts: 1400 },
  { type: "user_message", content: "再改", ts: 1450 },
  { type: "tool_call", id: "t4", name: "edit_file", args: { path: "a.ts" }, ts: 1500 },
  { type: "tool_result", callId: "t4", ok: true, change: "modified", snapshotId: "s3", ts: 1600 },
] as unknown as AgentEvent[];

describe("③ changedFilesOf（改动 Tab 数据面）", () => {
  it("跨轮去重：同文件取最新快照与轮次；首现序", () => {
    expect(changedFilesOf(events)).toEqual([
      { path: "b.ts", change: "created", snapshotId: "s1", round: 1 },
      { path: "c.ts", change: "created", round: 1 },
      { path: "a.ts", change: "modified", snapshotId: "s3", round: 2 },
    ]);
  });

  it("无写工具改动 → 空表（空态由 Inspector 引导，不摆假行）", () => {
    expect(changedFilesOf([{ type: "user_message", content: "聊聊", ts: 1 }] as unknown as AgentEvent[])).toEqual([]);
  });
});

describe("④ Inspector SSR", () => {
  it("数据齐 ⇒ 三 Tab（默认选第一个可用的 = 改动）+ ＋菜单在场；改动页直开", () => {
    const html = renderToStaticMarkup(<Inspector events={events} onRestore={() => undefined} />);
    for (const label of ["改动", "计划", "时间线"]) expect(html).toContain(label);
    expect(html).toMatch(/class="isp-tab active"[^>]*>改动</);
    expect(html).toContain('aria-label="打开窗格"');
    // 统计页已撤（2026-11-03 业主：右栏不装用量仪表）：Token/活动六格与模型档位 chips 不再属于这一栏。
    expect(html).not.toContain("Token 用量");
    expect(html).not.toContain("会话活动");
    expect(html).not.toContain("工具步数");
    expect(html).not.toContain("用量次数");
    expect(html).not.toContain('class="chip"');
    // 默认选中改动页即渲染文件行；有快照的行有撤销钮、无快照（c.ts）没有
    expect(html).toContain("b.ts");
    expect(html.match(/aria-label="撤销此文件改动"/g)?.length).toBe(2);
  });

  it("无数据 Tab 隐藏：无方案时计划钮不在（改动/时间线在场）", () => {
    const noPlan = events.filter((e) => (e as { type: string }).type !== "plan_proposed") as unknown as AgentEvent[];
    const html = renderToStaticMarkup(<Inspector events={noPlan} onRestore={() => undefined} />);
    expect(html).toContain("改动");
    expect(html).toContain("时间线");
    expect(html).not.toContain(">计划<");
  });

  it("无数据 Tab 隐藏：只剩时间线数据时，改动/计划钮都不在", () => {
    const onlyTimeline = [{ type: "user_message", content: "聊聊", ts: 1 }] as unknown as AgentEvent[];
    const html = renderToStaticMarkup(<Inspector events={onlyTimeline} onRestore={() => undefined} />);
    expect(html).toContain("时间线");
    expect(html).not.toContain(">改动<");
    expect(html).not.toContain(">计划<");
  });

  it("全空会话 ⇒ 无 Tab + 诚实引导 + ＋菜单仍在（不再整栏空白）", () => {
    const html = renderToStaticMarkup(<Inspector events={[]} onRestore={() => undefined} />);
    expect((html.match(/class="isp-tab[ "]/g) ?? []).length).toBe(0);
    expect(html).toContain("开始会话后，任务进度和执行记录会显示在这里。");
    expect(html).not.toContain("用量次数");
    expect(html).toContain('aria-label="打开窗格"');
  });

  it("活动面板展示当前环境及队列，项目未选时不泄露旧分支", () => {
    const context = { project: "demo", branch: "feature/ui", phase: "执行中", queued: [{ text: "核对布局" }] };
    const html = renderToStaticMarkup(<Inspector preferActivity events={events} context={context} />);
    for (const item of ["任务进度", "执行中", "核对布局", "demo", "feature/ui"]) expect(html).toContain(item);
    const empty = renderToStaticMarkup(<Inspector events={[]} context={{ ...context, project: null, queued: [] }} />);
    expect(empty).toContain("未选择项目");
    expect(empty).not.toContain("feature/ui");
    expect(empty).not.toContain("排队中");
  });

  it("initialTab 判卷面：直开改动 / 计划 / 时间线内容（文件行 / goal 文本 / kind 词在场）", () => {
    const changes = renderToStaticMarkup(<Inspector events={events} onRestore={() => undefined} initialTab="changes" />);
    expect(changes).toContain("c.ts");
    const plan = renderToStaticMarkup(<Inspector events={events} initialTab="plan" />);
    expect(plan).toContain("把 a 改顺");
    const tl = renderToStaticMarkup(<Inspector events={events} initialTab="timeline" />);
    expect(tl).toContain('tl-kind user">你');
  });

  it("检查器 Tab 使用 roving tabindex，方向键/Home/End 有确定落点", () => {
    const html = renderToStaticMarkup(<Inspector events={events} />);
    expect(html).toContain('role="tablist"');
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('tabindex="-1"');
    expect(inspectorTabIndexForKey("ArrowRight", 0, 3)).toBe(1);
    expect(inspectorTabIndexForKey("ArrowRight", 2, 3)).toBe(0);
    expect(inspectorTabIndexForKey("ArrowLeft", 0, 3)).toBe(2);
    expect(inspectorTabIndexForKey("Home", 2, 3)).toBe(0);
    expect(inspectorTabIndexForKey("End", 0, 3)).toBe(2);
    expect(inspectorTabIndexForKey("Tab", 0, 3)).toBeNull();
  });
});

describe("⑤b 关闭钮（2026-10-20 真机：「右边侧栏打开就没有关闭」）", () => {
  it("给了 onClose 才摆 × 钮；没给不摆（判卷/嵌用面没有右 Panel 可关）", () => {
    const withClose = renderToStaticMarkup(<Inspector events={events} onClose={() => undefined} />);
    expect(withClose).toContain('aria-label="关闭检查器"');
    expect(withClose).toContain("关闭检查器（⌘⌥I）"); // 键位写在 title 里，鼠标用户也能学会
    expect(withClose).toContain("lucide-x");
    const withoutClose = renderToStaticMarkup(<Inspector events={events} />);
    expect(withoutClose).not.toContain('aria-label="关闭检查器"');
  });

  it("App 把 × 接到 toggleInspector（开合 + 跨重启记忆同一出口，不另造一条关闭路径）", () => {
    expect(appSrc).toContain("onClose={toggleInspector}");
  });

  it("所有宽度按用户偏好打开，首个会话不再触发自动展开", () => {
    expect(appSrc).not.toContain("INSPECTOR_AUTO_OPEN_MIN");
    expect(appSrc).not.toContain("inspectorAutoOpened");
    expect(appSrc).toContain("initialInspectorOpen({");
    const html = renderToStaticMarkup(<Inspector preferActivity events={events} />);
    expect(html).toMatch(/class="isp-tab active"[^>]*>时间线</);
  });
});

describe("⑤ App 接线哨兵（右 Panel / ⌘⌥I / 跳转锚 / 快照撤销）", () => {
  it("右 Panel 换检查器：collapsible + collapsedSize 0 + 自适应宽度 320–650 + 初始收起", () => {
    expect(appSrc).toContain("panelRef={inspectorRef}");
    expect(appSrc).toContain("collapsible");
    expect(appSrc).toContain("collapsedSize={0}");
    expect(appSrc).toContain("defaultSize={inspectorDefault}");
    expect(appSrc).toContain("minSize={320}");
    expect(appSrc).toContain("maxSize={650}");
    expect(appSrc).toContain("inspectorRef.current?.collapse()");
    expect(appSrc).toContain("<Inspector");
  });

  it("⌘⌥I 开合（toggleInspector）+ 打开窗格时自动展开", () => {
    expect(appSrc).toContain("const toggleInspector = useCallback");
    expect(appSrc).toContain("h.toggleInspector()");
    expect(appSrc).toContain("revealInspector()");
  });

  it("检查器收起时整列 inert：屏外控件不进入 Tab 与无障碍树", () => {
    const css = readFileSync(fileURLToPath(new URL("../src/renderer/styles.css", import.meta.url)), "utf8");
    expect(appSrc).toContain("const [inspectorCollapsed, setInspectorCollapsed] = useState(true)");
    expect(appSrc).toContain("setInspectorCollapsed(panelSize.inPixels <= 0)");
    // 2026-10-18 从 hidden 改为 inert：hidden={…} → display:none 会把 react-resizable-panels
    // 正在做的宽度收起动画一刀砍掉（⌘⌥I 开合退化成硬切）。inert 同样把内部控件移出
    // Tab 序与无障碍树，但保留布局、过渡照常播完。诉求不变（屏外不劫持键盘/不被读屏念到），
    // 实现换成不打断动画的那一个。
    expect(appSrc).toContain("<div className=\"inspector-col\" ref={inspectorColRef}"); // 2026-10-24：追加 data-panes-open 让位开关，ref 接线不变
    expect(appSrc).toContain('el.setAttribute("inert", "")');
    expect(appSrc).toContain('el.removeAttribute("inert")');
    // 反向：不许回退到 hidden（那正是硬切的根因）
    expect(appSrc).not.toContain('className="inspector-col" hidden');
    expect(css).not.toContain(".inspector-col[hidden] { display: none; }");
  });

  it("窄窗面板覆盖对话，保留侧栏状态，遮罩可关闭", () => {
    const css = readFileSync(fileURLToPath(new URL("../src/renderer/styles.css", import.meta.url)), "utf8");
    expect(appSrc).toContain("useInspectorLayout(mainGroupRef, inspectorRef, inspectorCollapsed)");
    expect(appSrc).toContain("data-overlay={overlay || undefined}");
    expect(appSrc).toContain('className="main" inert={covering}');
    expect(appSrc).toContain('aria-label="收起工作面板" onClick={closeInspectorAndRestoreFocus}');
    expect(css).toContain(".main-group[data-overlay] .main { position: absolute; inset: 0; z-index: 0; }");
    expect(css).toContain(".main-group[data-overlay] > .pane-handle { display: none; }");
    expect(appSrc).not.toContain("sidebarAutoCollapsedRef");
    expect(appSrc).toContain("onToggleSidebar={toggleSidebar}");
    // 2026-10-18：收起不再改 grid / display:none（瞬切），改成宽度过渡 + 延迟 visibility；
    // 主区由 auto 列随宽度收回，仍是同一个“让出空间”的结果。
    expect(css).toContain('.app[data-sidebar="collapsed"] .side-wrap {');
    expect(css).toContain('width: 0 !important;');
    expect(css).toMatch(/\.app\[data-sidebar="collapsed"\] \.side-wrap\s*{[^}]*visibility: hidden/s);
    expect(css).toMatch(/\.app\[data-sidebar="collapsed"\] \.side-wrap\s*{[^}]*transition: width var\(--t-fast\)/s);
  });

  it("检查器分隔条是 Tab 可达的 separator，必须有可访问名称", () => {
    expect(appSrc).toContain('<Separator className="pane-handle" aria-label="调整检查器宽度" />');
  });

  it("没有对话时右栏保持常驻但收起并清空内容，进入会话后再按偏好展开", () => {
    const app = readFileSync(fileURLToPath(new URL("../src/renderer/panes/WorkbenchView.tsx", import.meta.url)), "utf8");
    // 2026-12-22 真机：把 Panel 从 Group 里摘掉再挂回会抛 "Panel constraints not found"，
    // 所以 WorkbenchInspector 必须常驻；无会话时只收起 + inert。
    expect(app).not.toContain("activeId !== null && <WorkbenchInspector");
    expect(app).toContain("<WorkbenchInspector");
    expect(app).toContain("const covering = activeId !== null && overlay && !inspectorCollapsed");
    expect(appSrc).toContain("const hidden = activeId === null;");
    expect(appSrc).toContain("const effectiveCollapsed = hidden || inspectorCollapsed;");
    expect(appSrc).toContain("inert={effectiveCollapsed}");
    expect(appSrc).toContain("{!hidden && <Inspector");
    expect(appSrc).toContain("if (!hidden) setInspectorCollapsed(panelSize.inPixels <= 0);");
    expect(appSrc).toContain("}, [effectiveCollapsed, inspectorRef]);");
    // Group 的约束在自身 layout effect 里才注册，早于它的 imperative 调用推后到微任务。
    expect(appSrc).toContain("queueMicrotask(apply);");
  });

  it("检查器开合状态与 imperative collapse 同步（inert 不靠 Panel onResize）", () => {
    // 2026-10-20 真机：带窗格重载后 Panel 实际宽 ~293，但 inspectorCollapsed 初值 true ⇒
    // inert 挂在可见面板上；开合状态必须与布局同一个事实源。
    expect(appSrc).toContain("setInspectorCollapsed(false);");
    expect(appSrc).toContain("setInspectorCollapsed(true);");
    const layoutStart = appSrc.indexOf("// 初始收起（brief 七「默认收起」）");
    expect(layoutStart).toBeGreaterThan(-1);
    const layout = appSrc.slice(layoutStart, layoutStart + 900);
    expect(layout).toContain("setInspectorCollapsed(false);");
    expect(layout).toContain("setInspectorCollapsed(true);");
    const toggle = appSrc.slice(appSrc.indexOf("const toggleInspector = useCallback"), appSrc.indexOf("const toggleFocusMode = useCallback"));
    expect(toggle).toContain("setInspectorCollapsed(true);");
  });

  it("面板立即展开，减少动态偏好下专注模式不等过渡", () => {
    expect(appSrc).not.toContain("}, expandDelay);");
    expect(appSrc).toContain('shouldReduceMotion() ? 0 : 240');
  });

  it("timeline 跳转锚（data-event-id → scrollIntoView）与快照撤销接线", () => {
    expect(appSrc).toContain("const jumpToEvent = useCallback");
    expect(appSrc).toContain('querySelector(`[data-event-id="${String(eventId)}"]`)');
    // 还原要带上 sessionId（2026-10-19）：主进程据此往**这个会话**的事件流落 file_restored，
    //  否则改动面（改动 Tab / 变更窗格 / Changes 徽标 / 交付卡的「改动已验证」）还当文件没撤。
    // 这一条比旧的"只认 `{ path, snapshotId }`"更严：少了 sessionId 就不许过。
    expect(appSrc).toContain("window.agent.snapshotRestore({");
    expect(appSrc).toContain("path, snapshotId,");
    expect(appSrc).toContain("...(sid !== null ? { sessionId: sid } : {}),");
    expect(appSrc).toContain("...(workspace !== null ? { workspace } : {}),");
    // 2026-10-20：主进程直接 append file_restored、不推给渲染层 ⇒ 还原成功后必须本地补一条，
    // 否则 Inspector 仍摆着撤销钮、徽标仍数着这个文件，直到切走再开（真机复现）。
    expect(appSrc).toContain('setEvents((prev) => [...prev, { type: "file_restored", path, snapshotId } as AgentEvent]);');
    expect(appSrc).toContain("if (sid !== null && activeIdRef.current === sid && activeWorkspaceRef.current === workspace)");
  });
});

describe("检查器响应式 effect（评审修）", () => {
  it("冷启动读取一次开合偏好，按可用宽度切换布局，不因侧栏状态强制收起", () => {
    expect(appSrc).toContain("const [inspectorPrefSet] = useState<boolean>");
    expect(appSrc).not.toContain("const inspectorPrefSet = useRef<boolean>((() =>");
    const start = appSrc.indexOf("export function useInspectorLayout(");
    const end = appSrc.indexOf("const rememberWidth =", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const fn = appSrc.slice(start, end);
    expect(fn).toContain("new ResizeObserver(schedule)");
    expect(fn).toContain("observer.observe(host)");
    expect(fn).toContain("requestAnimationFrame(fit)");
    expect(fn).toContain("observer.disconnect()");
    expect(fn).toContain('window.addEventListener("resize", schedule)');
    expect(fn).toContain('window.removeEventListener("resize", schedule)');
    expect(fn).not.toContain("sidebarCollapsed");
    expect(fn).not.toContain(".collapse()");
  });
});

describe("⑥ 内核 Tab（运行时面读数，2026-12-17）", () => {
  const face = {
    toolFace: "aaaaaaaaaaaaaaaa",
    toolNames: ["grep", "read_file"],
    pluginFace: "bbbbbbbbbbbbbbbb",
    plugins: ["office@cccccccccccccccc"],
    settingsFace: "dddddddddddddddd",
    settings: {
      provider: "deepseek",
      model: "deepseek-chat",
      kernelProfile: "deep",
      kernelMaxSteps: "120",
      kernelThinking: "high",
      kernelAutoVerifyRepair: "true",
      kernelDeliveryRepair: "true",
      quality: "true",
      planRequired: "true",
      customInstructionsChars: "24",
      kernelCompactionRatio: "0.7",
    },
    appVersion: "0.2.0",
    protocolVersion: 90,
    toolSpecChars: 4321,
    skillsFace: { chars: 1200, dropped: 2, nameOnly: 1 },
    kernelReason: "auto:deep-hint",
  };
  const withFace = [
    ...events,
    { type: "session_meta_update", patch: {}, runtimeFace: face, ts: 1700 },
  ] as unknown as AgentEvent[];

  it("有面 ⇒ 多出内核 Tab；点开后逐项显示档位/步数/工具面/行号", () => {
    const html = renderToStaticMarkup(<Inspector events={withFace} initialTab="kernel" />);
    expect(html).toContain(">这一轮的内核档位<");
    expect(html).toContain("deep");
    // 选档依据翻成人话（不是把 auto:deep-hint 原样甩给用户）。
    expect(html).toContain("出现多阶段/重构类动词，自动选深度档");
    expect(html).toContain("120");
    // 思考档翻成人读（不是把内部 id 甩给用户）；未知值仍原样显示。
    expect(html).toContain("高");
    expect(html).toContain("2 把");
    expect(html).toContain("4321");
    expect(html).toContain(">技能路由<");
    expect(html).toContain("1200 字符 · 丢 2 条 · 只列名 1 条");
    expect(html).toContain("deepseek-chat");
    expect(html).toContain(">质量模式<");
    expect(html).toContain(">方案门（未批准禁写）<");
    expect(html).toContain("24 字");
    expect(html).toContain("#12");
  });

  it("用户显式思考档 ⇒ 单独一行；没指定 ⇒ 不摆这一行（缺席不是「未记录」）", () => {
    const explicit = {
      ...face,
      settings: { ...face.settings, thinkingExplicit: "off" },
    };
    const eventsExplicit = [
      ...events,
      { type: "session_meta_update", patch: {}, runtimeFace: explicit, ts: 1700 },
    ] as unknown as AgentEvent[];
    const html = renderToStaticMarkup(<Inspector events={eventsExplicit} initialTab="kernel" />);
    expect(html).toContain(">你指定的思考档<");
    // 翻成人话（不是把内部 id 甩给用户）。
    expect(html).toMatch(/你指定的思考档<\/span><span class="isp-v">关闭</);
    // 档位表那格仍显示「高」：两格各说各的，不互相覆盖。
    expect(html).toContain(">思考档<");
    expect(html).toMatch(/思考档<\/span><span class="isp-v">高</);
    // 用户没说话 ⇒ 这一行根本不出现（缺席 = 没指定，不是没记）。
    const legacy = renderToStaticMarkup(<Inspector events={withFace} initialTab="kernel" />);
    expect(legacy).not.toContain("你指定的思考档");
  });

  it("系统附加提示进面 ⇒ 显示字符数；旧日志没记 ⇒ 未记录（不折成 0 字）", () => {
    const withExtras = {
      ...face,
      promptExtras: { sha256: "f".repeat(16), chars: 480 },
    };
    const eventsExtras = [
      ...events,
      { type: "session_meta_update", patch: {}, runtimeFace: withExtras, ts: 1700 },
    ] as unknown as AgentEvent[];
    const html = renderToStaticMarkup(<Inspector events={eventsExtras} initialTab="kernel" />);
    expect(html).toContain(">系统附加提示<");
    expect(html).toMatch(/系统附加提示<\/span><span class="isp-v">480 字</);
    // 旧日志（没记这一格）⇒ 未记录，不冒充「0 字」。
    const legacy = renderToStaticMarkup(<Inspector events={withFace} initialTab="kernel" />);
    expect(legacy).toMatch(/系统附加提示<\/span><span class="isp-v muted">未记录</);
  });

  it("插件装载失败 ⇒ 显式说「降级」，不把空清单当正常", () => {
    const broken = {
      ...face,
      plugins: [],
      pluginState: "broken",
    };
    const eventsBroken = [
      ...events,
      { type: "session_meta_update", patch: {}, runtimeFace: broken, ts: 1700 },
    ] as unknown as AgentEvent[];
    const html = renderToStaticMarkup(<Inspector events={eventsBroken} initialTab="kernel" />);
    expect(html).toContain(">插件装载<");
    expect(html).toContain("装载失败（本轮零插件降级）");
    // 旧日志没记这一位 ⇒ 显示「未记录」，不冒充正常。
    const legacy = renderToStaticMarkup(<Inspector events={withFace} initialTab="kernel" />);
    expect(legacy).toContain(">插件装载<");
    expect(legacy).toMatch(/插件装载<\/span><span class="isp-v muted">未记录</);
  });

  it("模块包账本读不动 ⇒ 显式说「读不动」；未进面的包可展开查看", () => {
    const broken = {
      ...face,
      bundleState: "broken",
      bundleSkipped: ["bundle.tool.sum@1.0.0:refused"],
    };
    const eventsBroken = [
      ...events,
      { type: "session_meta_update", patch: {}, runtimeFace: broken, ts: 1700 },
    ] as unknown as AgentEvent[];
    const html = renderToStaticMarkup(<Inspector events={eventsBroken} initialTab="kernel" />);
    expect(html).toContain(">模块包账本<");
    expect(html).toContain("读不动（本轮跳过装载）");
    expect(html).toContain("查看未进面的模块包");
    expect(html).toContain("bundle.tool.sum@1.0.0:refused");
  });

  it("MCP 连不上 ⇒ 显示条数并可展开看 server 名", () => {
    const withMcp = {
      ...face,
      mcpFailed: ["office/xlsx", "demo/slow"],
    };
    const eventsMcp = [
      ...events,
      { type: "session_meta_update", patch: {}, runtimeFace: withMcp, ts: 1700 },
    ] as unknown as AgentEvent[];
    const html = renderToStaticMarkup(<Inspector events={eventsMcp} initialTab="kernel" />);
    expect(html).toContain(">连不上的 MCP<");
    expect(html).toContain("查看连不上的 MCP server");
    expect(html).toContain("office/xlsx");
  });

  it("内容包账本读不动 ⇒ 显式说「跳过注入」；没注入的包可展开", () => {
    const broken = {
      ...face,
      contentPackState: "broken",
      contentPacksSkipped: ["pack.style@1.0.0"],
    };
    const eventsBroken = [
      ...events,
      { type: "session_meta_update", patch: {}, runtimeFace: broken, ts: 1700 },
    ] as unknown as AgentEvent[];
    const html = renderToStaticMarkup(<Inspector events={eventsBroken} initialTab="kernel" />);
    expect(html).toContain(">内容包注入<");
    expect(html).toContain("账本读不动（本轮跳过注入）");
    expect(html).toContain("查看没注入的内容包");
    expect(html).toContain("pack.style@1.0.0");
  });

  it("没有面 ⇒ 不摆内核 Tab（无数据不占位）；旧会话不显示假 0", () => {
    const html = renderToStaticMarkup(<Inspector events={events} />);
    expect(html).not.toContain(">这一轮的内核档位<");
  });

  it("坏形状 ⇒ Tab 在，正文说清哪一行读不动（不静默当没记录）", () => {
    const bad = [
      ...events,
      { type: "session_meta_update", patch: {}, runtimeFace: { toolFace: 1 }, ts: 1700 },
    ] as unknown as AgentEvent[];
    const html = renderToStaticMarkup(<Inspector events={bad} initialTab="kernel" />);
    expect(html).toContain("读不动");
    expect(html).toContain("第 12 行");
  });

  it("工具规格字符数缺席 ⇒ 显示「未记录」，不显示 0", () => {
    const { toolSpecChars: _drop, ...noChars } = face;
    const eventsNoChars = [
      ...events,
      { type: "session_meta_update", patch: {}, runtimeFace: noChars, ts: 1700 },
    ] as unknown as AgentEvent[];
    const html = renderToStaticMarkup(<Inspector events={eventsNoChars} initialTab="kernel" />);
    expect(html).toContain("未记录");
    expect(html).not.toMatch(/工具规格字符数<\/span><span class="isp-v">0</);
  });
});

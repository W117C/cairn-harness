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
import { changedFilesOf } from "../src/renderer/derived/context-data";
import { Inspector } from "../src/renderer/components/Inspector";
import { tabNavigationTarget } from "../src/renderer/radio-nav";
import { STR } from "../src/renderer/strings";
import { fillKeys, keysOf } from "../src/renderer/shortcuts";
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
    expect(html).toContain("当前任务还没有改动");
    expect(html).not.toContain("用量次数");
    expect(html).toContain('aria-label="打开窗格"');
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
    expect(tabNavigationTarget("ArrowRight", 0, 3)).toBe(1);
    expect(tabNavigationTarget("ArrowRight", 2, 3)).toBe(0);
    expect(tabNavigationTarget("ArrowLeft", 0, 3)).toBe(2);
    expect(tabNavigationTarget("Home", 2, 3)).toBe(0);
    expect(tabNavigationTarget("End", 0, 3)).toBe(2);
    expect(tabNavigationTarget("Tab", 0, 3)).toBeNull();
  });
});

describe("④b 检查器文案走 STR 单源（第 1064 页收编）", () => {
  it("16 个键值锚定（迁移只搬字面量不改一字）", () => {
    const expected: Record<string, string> = {
      aria: "检查器",
      tabChanges: "改动",
      tabPlan: "计划",
      tabTimeline: "时间线",
      undoAria: "撤销此文件改动",
      undoTitle: "把「{path}」还原到这次改动前的版本",
      undo: "撤销",
      diffLoading: "正在读快照与当前文件…",
      addPaneAria: "打开窗格",
      addPaneTitle: "打开窗格（文件 / 终端 / 浏览器 / 旁路…）",
      closeAria: "关闭检查器",
      closeTitle: "关闭检查器（{key}）",
      planApproved: "已批准",
      planRejected: "已拒绝",
      planPending: "待决",
      planFiles: "{count} 个文件",
    };
    const ns = STR.inspector as unknown as Record<string, string>;
    for (const [k, v] of Object.entries(expected)) expect(ns[k], `inspector.${k} 值变了`).toBe(v);
  });

  it("SSR 消费 STR：两处模板按 .replace 落值，撤销/关闭/计划态文案上屏", () => {
    const changes = renderToStaticMarkup(<Inspector events={events} onRestore={() => undefined} onClose={() => undefined} />);
    expect(changes).toContain(STR.inspector.undoTitle.replace("{path}", "b.ts"));
    expect(changes).toContain(`>${STR.inspector.undo}<`);
    expect(changes).toContain(fillKeys(STR.inspector.closeTitle, "inspector"));
    const plan = renderToStaticMarkup(<Inspector events={events} initialTab="plan" />);
    expect(plan).toContain(STR.inspector.planFiles.replace("{count}", "1"));
    expect(plan).toContain(STR.inspector.planPending);
  });
});

describe("⑤b 关闭钮（2026-10-20 真机：「右边侧栏打开就没有关闭」）", () => {
  it("给了 onClose 才摆 × 钮；没给不摆（判卷/嵌用面没有右 Panel 可关）", () => {
    const withClose = renderToStaticMarkup(<Inspector events={events} onClose={() => undefined} />);
    expect(withClose).toContain('aria-label="关闭检查器"');
    expect(withClose).toContain(`关闭检查器（${keysOf("inspector")}）`); // 键位写在 title 里，鼠标用户也能学会（值从表来）
    expect(withClose).toContain("lucide-x");
    const withoutClose = renderToStaticMarkup(<Inspector events={events} />);
    expect(withoutClose).not.toContain('aria-label="关闭检查器"');
  });

  it("App 把 × 接到 toggleInspector（开合 + 跨重启记忆同一出口，不另造一条关闭路径）", () => {
    expect(appSrc).toContain("onClose={toggleInspector}");
  });

  it("右栏默认关闭、仅手动开（ADR 0021：取消超宽屏自动展开，有改动只高亮顶栏按钮）", () => {
    expect(appSrc).not.toContain("INSPECTOR_AUTO_OPEN_MIN");
    expect(appSrc).not.toContain("inspectorAutoOpened");
    expect(appSrc).toContain("useChangesHighlight");
    expect(appSrc).toContain("changesHighlight");
    expect(appSrc).toContain("inspectorPrefSet");
    expect(appSrc).toContain("onToggleInspector: toggleInspector");
  });
});

describe("⑤ App 接线哨兵（右 Panel / ⌘⌥I / 跳转锚 / 快照撤销）", () => {
  it("右 Panel 换检查器：collapsible + collapsedSize 0 + min 340 / max 55% + 初始收起", () => {
    expect(appSrc).toContain("panelRef={inspectorRef}");
    expect(appSrc).toContain("collapsible");
    expect(appSrc).toContain("collapsedSize={0}");
    // 2026-12-08 Codex 右侧工作台比例化：minSize=340px、maxSize=55%、默认 36%。
    expect(appSrc).toContain("defaultSize={inspectorDefault}");
    expect(appSrc).toContain("minSize={340}");
    expect(appSrc).toContain('maxSize="55%"');
    expect(appSrc).toContain("inspectorRef.current?.collapse()");
    expect(appSrc).toContain("<Inspector");
  });

  it("⌘⌥I 开合（toggleInspector）+ 打开窗格时自动展开", () => {
    expect(appSrc).toContain("const toggleInspector = useCallback");
    expect(appSrc).toContain("h.toggleInspector()");
    expect(appSrc).toContain("revealInspector()");
  });

  it("改动/计划/时间线投影按 events 引用记忆（第 1117 页）", () => {
    expect(appSrc).toContain("useMemo(() => changedFilesOf(props.events), [props.events])");
    expect(appSrc).toContain("useMemo(() => projectPlans(props.events), [props.events])");
    expect(appSrc).toContain("useMemo(() => timelineItems(props.events), [props.events])");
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

  it("窄窗开检查器先让侧栏避让；侧栏收起后主区铺满整行", () => {
    const css = readFileSync(fileURLToPath(new URL("../src/renderer/styles.css", import.meta.url)), "utf8");
    // 520(中栏保底) + 340(右栏最小) + 4(分隔条+余量) = 864；数值只住在 derived/skeleton.ts，
    // chrome 只转出（ADR 0021：骨架常量单源，不在两个文件各写一份）。
    expect(appSrc).toContain("INSPECTOR_SIDEBAR_COLLAPSE_BELOW");
    expect(appSrc).toContain("const reclaimableSidebar = sidebarCollapsed ? 0 : sidebarWidthRef.current;");
    expect(appSrc).toContain("widthPlanForInspector(groupWidth, reclaimableSidebar)");
    expect(appSrc).toContain("mainGroupRef.current.getBoundingClientRect().width");
    expect(appSrc).toContain("setSidebarCollapsed(true)");
    // 2026-10-20：expand 改到侧栏 240ms 收起过渡之后（旧两个 rAF 会抢跑被夹回 0，真机
    // 窄窗 ⌘⌥I 第一次只写 storage 不展开）。判据跟着实现走，不保留旧针脚。
    expect(appSrc).toContain("const expandDelay = appMotionReduced() ? 0 : 260;");
    expect(appSrc).toContain("window.setTimeout(() => { inspectorRef.current?.expand(); setInspectorCollapsed(false); }, expandDelay);");
    expect(appSrc).not.toContain("window.requestAnimationFrame(() => { inspectorRef.current?.expand(); })");
    expect(appSrc).toContain("sidebarAutoCollapsedRef.current = true");
    expect(appSrc).toContain("setSidebarCollapsed(false)");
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

  it("减少动态偏好下不再白等 240/260ms", () => {
    expect(appSrc).toContain("const expandDelay = appMotionReduced() ? 0 : 260;");
    expect(appSrc).toContain("const restoreDelay = appMotionReduced() ? 0 : 240;");
  });

  it("timeline 跳转锚（data-event-id → scrollIntoView）与快照撤销接线", () => {
    expect(appSrc).toContain("const jumpToEvent = useCallback");
    expect(appSrc).toContain('querySelector(`[data-event-id="${String(eventId)}"]`)');
    // 收起态 process-fold 的子树不布局：先展开再滚事件自身；未提交/无 toggle 回退折叠行。
    const navSrc = readFileSync(fileURLToPath(new URL("../src/renderer/state/conversation-navigation.ts", import.meta.url)), "utf8");
    expect(navSrc).toContain("processFoldScrollAnchor(el ?? null)");
    // 时间线路径必须真的点开 process-fold 并保留 toolcluster 的既有展开点击。
    expect(navSrc).toContain("openClosedProcessFold(el)");
    expect(navSrc).toContain("toggle?.click();");
    expect(appSrc).toContain("processFoldScrollAnchor(el)");
    expect(appSrc).toContain(`el.closest<HTMLElement>('.process-fold[data-open="false"]') ?? el`);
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
  it("冷启动/窗口 resize 才判；侧栏状态用 ref 读，不让 effect 随状态变化重跑", () => {
    expect(appSrc).toContain("const [inspectorPrefSet] = useState<boolean>");
    expect(appSrc).not.toContain("const inspectorPrefSet = useRef<boolean>((() =>");
    expect(appSrc).toContain("const sidebarCollapsedRef = useRef(sidebarCollapsed);");
    const i = appSrc.indexOf("const sidebarCollapsedRef = useRef(sidebarCollapsed);");
    const fn = appSrc.slice(i, i + 2800);
    // 2026-12-08（ADR 0021）：resize 让路不再「侧栏一收就跳过」，而是读**同一张让路表**
    // （先收左栏 → 覆盖层 → 才收起右栏）。旧断言钉的是被取代的那条早退，
    // 换成三条更硬的新契约：判据是用户意图（落盘位）、决策走纯函数、状态用 ref 读不重跑 effect。
    expect(fn).toContain('window.localStorage.getItem("cairn.inspector.open.v1") === "1"');
    expect(fn).toContain("const reclaimableSidebar = sidebarCollapsedRef.current ? 0 : sidebarWidthRef.current;");
    expect(fn).toContain("widthPlanForInspector(groupWidth, reclaimableSidebar)");
    expect(fn).toContain("const inspectorOverlayRef = useRef(inspectorOverlay);");
    expect(fn).toContain("}, []);");
  });
});

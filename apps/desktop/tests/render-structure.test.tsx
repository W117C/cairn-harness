// DOM 级判卷（用户要求 ⑥「桌面表单补 DOM 级判卷」；也正是反馈 ②「模型选择没有界面设计」的验收面）。
//
// 本仓没有 jsdom / testing-library，所以这里用**服务端渲染**（react-dom/server）把组件渲染成真 HTML
// 再断言 —— 它验的是「用户实际会看到什么」，而不是「我们调用了什么函数」：
//   · 分组、档位徽标文字、上下文窗口、当前项打勾、演示项的诚实标注、key 未配置的置顶行
//   · 元素的可访问属性（aria-label / aria-haspopup / aria-selected / disabled）
//   · React 的转义（模型名里的尖括号必须是文本，不能被当成标签）
//
// 覆盖不到的：点击后状态怎么变。那部分按仓里的既有做法抽成纯函数判卷（flattenModels / groupModels /
// pickerKeyNotice / describeSelection / validateProjectName），并在真窗口冒烟里走一遍主路径。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { runKey } from "../src/renderer/state/session-identity";
import { ModelPicker, type ModelOption } from "../src/renderer/components/ModelPicker";
import { ModelMenu } from "../src/renderer/components/ModelMenu";
import { STR } from "../src/renderer/strings";
import { keysOf } from "../src/renderer/shortcuts";
import type { ProviderInfo } from "../../../src/main/ipc-protocol";
import { readAppSurface, readRendererFile } from "./helpers/app-surface";

describe("Agent OS shell wiring", () => {
  it("mounts durable pages beside an inert, still-mounted chat workspace", () => {
    const view = readRendererFile("panes/WorkbenchView.tsx");
    expect(view).toContain("<WorkbenchSidebar");
    expect(view).toContain("<DestinationWorkspace");
    expect(view).toContain("destination={destination}");
    expect(view).toContain("<AppPageBody");
    expect(view).toContain("renderPage=");
  });

  it("keeps the P1 header and home while the mode switch moves out of the sidebar", () => {
    const surface = readAppSurface();
    expect(surface).toContain('data-session-header="true"');
    expect(surface).toContain('data-new-session-home="true"');
    expect(readRendererFile("panes/WorkbenchSidebar.tsx")).not.toContain("<SurfaceModeControl");
    expect(readRendererFile("components/composer/ComposerChin.tsx")).not.toContain("<ComposerDeveloperToolsMenu");
    expect(surface).not.toContain('data-row="customize"');
    expect(readRendererFile("components/NewSessionHome.tsx")).not.toContain("<QuickStarts");
    expect(surface).toContain("<PostSendSuggestions");
    for (const retired of ["<TitleBar", "tb-center", "<EmptyContext", "launch-branch", "<WallpaperLayer"]) {
      expect(surface).not.toContain(retired);
    }
  });
});

function model(id: string, provider: string, name: string, tier: string, ctxWindow: number) {
  return {
    id,
    provider,
    model: name,
    tier: tier as "cheap" | "standard" | "strong",
    ctxWindow,
    capability: {
      modelId: id,
      provider,
      availability: "unverified" as const,
      thinking: { supported: false, values: ["off"] as const, default: "off" as const },
      attachments: { text: true, image: false },
    },
  };
}

const info: ProviderInfo = {
  kind: "openai",
  provider: "OpenAI",
  model: "gpt-4o",
  modelId: "openai-standard",
  models: [
    model("openai-standard", "openai", "gpt-4o", "standard", 128_000),
    model("deepseek-chat", "deepseek", "deepseek-chat", "cheap", 1_000_000),
  ],
  keyConfigured: true,
  providers: [
    { id: "openai", label: "OpenAI", custom: false },
    { id: "deepseek", label: "DeepSeek", custom: true },
  ],
};

const OPTIONS: ModelOption[] = [
  { registryId: null, label: "演示", provider: null },
  { registryId: "openai-standard", label: "gpt-4o", provider: "openai", tier: "standard", ctxWindow: 128_000 },
  { registryId: "deepseek-chat", label: "deepseek-chat", provider: "deepseek", tier: "cheap", ctxWindow: 1_000_000 },
];

describe("ModelPicker 触发条（真 HTML）", () => {
  it("是个带 aria 的可点按钮，title 就是选中项描述", () => {
    const html = renderToStaticMarkup(<ModelPicker infos={[info]} value="deepseek-chat" onChange={() => undefined} />);
    expect(html).toContain('aria-label="模型选择"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("deepseek-chat"); // 短名
    expect(html).toContain("窗口 1.0m"); // title 里的描述也带窗口
    expect(html).not.toContain('role="listbox"'); // 没打开就没有菜单
  });

  it("会话内显式选择 ⇒ 触发条上现出小圆点", () => {
    const withDot = renderToStaticMarkup(
      <ModelPicker infos={[info]} value="deepseek-chat" sessionOverride onChange={() => undefined} />,
    );
    expect(withDot).toContain("mp-dot");
    const without = renderToStaticMarkup(<ModelPicker infos={[info]} value="deepseek-chat" onChange={() => undefined} />);
    expect(without).not.toContain("mp-dot");
  });

  it("未选态触发条显示「未选模型」，title 写明不会产生真实回复", () => {
    const html = renderToStaticMarkup(<ModelPicker infos={[info]} value={null} onChange={() => undefined} />);
    expect(html).toContain(">未选模型<");
    expect(html).toContain("不会产生真实回复");
  });
});

describe("ModelMenu 菜单（真 HTML——2026-11-04 业主裁：DeepSeek 两级面板：root cells + 模型面 + 思考面）", () => {
  // 2026-11-04 起菜单默认开在 root 面（模型/思考强度两枚 cell）；列表/档位面要显式钻入：
  // render() = 模型面（⌘⇧I 同落点），renderRoot() = root 面（点击开同落点）。
  const render = (over: Partial<Parameters<typeof ModelMenu>[0]> = {}): string =>
    renderToStaticMarkup(
      <ModelMenu options={OPTIONS} value="deepseek-chat" onPick={() => undefined} initialFocus="model" {...over} />,
    );
  // 2026-12-06（第二批 4-b）：缺省落地面改成 model（一屏看全），root 面仍保留。
  // 本组判卷测的就是 root 面内容，所以显式请求它——判据强度不降。
  const renderRoot = (over: Partial<Parameters<typeof ModelMenu>[0]> = {}): string =>
    renderToStaticMarkup(
      <ModelMenu options={OPTIONS} value="deepseek-chat" onPick={() => undefined} initialFocus="root" {...over} />,
    );

  it("root 面：模型/思考强度两枚 cell（label + 当前值），DeepSeek 根面；管理模型在底部", () => {
    const html = renderRoot({ onThinkingChange: () => undefined, thinking: "off", thinkingSupported: true, onOpenSettings: () => undefined });
    expect(html).toContain("mp-cells");
    expect(html).toContain("mp-cell");
    expect(html).toContain('>模型</span>');
    expect(html).toContain('>deepseek-chat</span>');
    expect(html).toContain(">思考强度<");
    expect(html).toContain('>off</span>'); // 当前档值（2026-11-05 起短词=英文标准名）
    expect(html).toContain("管理模型");
  });

  it("按 provider 分节，档位与窗口收进行 title（不再占可见副标签）", () => {
    const html = render();
    expect(html).toContain(">openai<");
    expect(html).toContain(">deepseek<");
    // 档位徽标是**文字**（规范 a11y 条：不只靠颜色）——现在收进 tooltip
    expect(html).toContain('title="标准 · 窗口 128.0k"');
    expect(html).toContain('title="便宜 · 窗口 1.0m"');
    expect(html).toContain('role="listbox"');
    expect(html).toContain('aria-label="模型列表"');
  });

  it("窗口不再占可见副标签（DeepSeek 名称行）：档位/窗口只在 title 里", () => {
    const html = render();
    expect(html).not.toContain('class="sub"');
    expect(html).toContain("窗口 128.0k"); // 只出现在 title
    expect(html).toContain("窗口 1.0m");
  });

  it("组头说人话：给了 provider 标签表就用标签，没登记的落回原 id", () => {
    const labeled = render({ providerLabels: new Map([["openai", "OpenAI"], ["deepseek", "DeepSeek"]]) });
    expect(labeled).toContain(">OpenAI<");
    expect(labeled).toContain(">DeepSeek<");
    expect(labeled).not.toContain(">openai<");
    // 没登记在册 ⇒ 落回 id（不猜、不编）
    const partial = render({ providerLabels: new Map([["openai", "OpenAI"]]) });
    expect(partial).toContain(">deepseek<");
  });

  it("当前项打勾且 aria-selected 为真，其它项不打勾", () => {
    const html = render();
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('class="check">✓<');
    // 三条选项里恰好一条被选中
    expect((html.match(/aria-selected="true"/g) ?? []).length).toBe(1);
  });

  it("「演示」不在菜单里（业主 2026-11-01 裁：「不要演示」）：只列真模型", () => {
    const html = render();
    expect(html).not.toContain(">演示<");
    expect(html).not.toContain("剧本回放");
    expect(html).not.toContain("预录剧本");
    // 列表里只有两行真模型（OPTIONS 里的演示项 provider=null ⇒ 不归组、不成行）
    expect((html.match(/role="option"/g) ?? []).length).toBe(2);
  });

  it("key 未配置 ⇒ root 面底部警示行 + 可跳设置，但**不**因此禁掉整列", () => {
    // 2026-10-06 修正：旧判据钉的是"整列禁用"，而那条规则本身是错的 —— key 按家算，
    // 拿当前渠道的状态去灰掉别人家的模型，正好造成用户实测的"列表出来了但点不动"。
    const html = renderRoot({ keyNotice: "OpenAI 未配置 key · 去设置配置" });
    expect(html).toContain("⚠ OpenAI 未配置 key · 去设置配置");
    expect(html).not.toContain("点这里去设置"); // 提示本身已经给出「去设置配置」，不重复 CTA。
    expect(html).toContain("mp-warn");
    expect((html.match(/disabled=""/g) ?? []).length).toBe(0);
  });

  it("运行中 ⇒ 整列禁用（跑着的时候不该换模型；「演示」已不在列表里）", () => {
    const html = render({ running: true });
    // 两条真模型行全部带 disabled（演示 2026-11-01 起不再占一行）
    expect((html.match(/<button[^>]*disabled=""/g) ?? []).length).toBe(2);
    expect(html).not.toContain(">演示<");
  });

  it("key 未配置只是**提示**：整列仍可点（key 按家算，不能拿当前渠道的状态灰掉别人家的模型）", () => {
    // 2026-10-06 用户实测「列表出来了但点不动」的第二处根因：旧实现拿当前渠道的 key 状态禁整列。
    // 但那两条模型可能属于另一家（那家有 key），灰掉它们等于把用户想要的能力藏起来。
    const html = render({ keyNotice: "OpenAI 未配置 key · 去设置配置" });
    expect((html.match(/<button[^>]*disabled=""/g) ?? []).length).toBe(0); // 但一行都不禁
  });

  it("目录为空 ⇒ 明确说「去设置里接一家自己的」，而不是给个空菜单", () => {
    const html = render({ options: [{ registryId: null, label: "演示", provider: null }] });
    expect(html).toContain(STR.modelPicker.noModels);
    expect(html).toContain("请先到设置接入");
  });

  it("模型名里的尖括号被转义成文本（是 DOM 文本，不是拼字符串）", () => {
    const html = render({
      options: [{ registryId: "x", label: "<script>x</script>", provider: "gw", tier: "strong", ctxWindow: 8000 }],
      value: "x",
    });
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("识图能力带文字徽标（只画眼睛读不出「图片」）", () => {
    const html = render({
      options: [{ registryId: "v", label: "vision-model", provider: "gw", vision: true }],
      value: "v",
    });
    expect(html).toContain('class="v-badge"');
    expect(html).toContain(STR.modelPicker.visionBadge);
    expect(html).toContain('title="支持识图（可发图片）"');
  });
});

// ⑤ 左栏（P1 主界面重做：brief 第二节合同）——旧交互（四图标工具行、行内路径表单、组头「＋」文案
// 「在这个文件夹里新对话」）随 brief 明裁作废并重写本组；保留两件不变资产：折叠开关的
// `group-toggle`/`aria-expanded` 锚、以及筛选词表/纯函数判据（数据面未变，词表词面相同）。
import { Sidebar, SESSION_FILTERS, SESSION_FILTER_NOTE, filterSessions } from "../src/renderer/components/Sidebar";
import { SessionFilterMenu } from "../src/renderer/components/SessionFilterMenu";
import { AddProjectMenu } from "../src/renderer/components/AddProjectMenu";
import type { ProjectRecord } from "../../../src/main/ipc-protocol";

// 显式标注：Sidebar 要 WorkspaceSession[]，而筛选判据还要 origin（定时任务）这一格
type TestSession = Parameters<typeof Sidebar>[0]["sessions"][number] & { origin?: "scheduled" };
const SESSIONS: TestSession[] = [
  { id: "s1", title: "修左栏样式", mtimeMs: 1, lines: 3, workspace: "/tmp/ws" },
  { id: "s2", title: "接自定义模型", mtimeMs: 2, lines: 4, pinned: true, workspace: "/tmp/ws" },
  { id: "s3", title: "归档的旧活", mtimeMs: 3, lines: 5, archived: true, workspace: "/tmp/ws" },
  { id: "s4", title: "每日巡检", mtimeMs: 4, lines: 6, origin: "scheduled" as const, workspace: "/tmp/ws" },
];

const PROJECT: ProjectRecord = {
  id: "p1",
  name: "工作区甲",
  path: "/tmp/ws",
  defaultLocation: "/tmp/ws",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function sidebarHtml(over: Partial<Parameters<typeof Sidebar>[0]> = {}): string {
  // 显式收口成组件的 props 类型：本包开了 exactOptionalPropertyTypes，
  // Partial<T> 展开出来的 `T[K] | undefined` 过不了那一关（与组件行为无关，是夹具的写法问题）。
  const props = {
    projects: [PROJECT],
    sessions: SESSIONS,
    activeId: null,
    activeWorkspace: null,
    running: new Set<string>(),
    waitingIds: new Set<string>(),
    outcomes: new Map<string, "ok" | "failed">(),
    onOpen: () => undefined,
    onNewTask: () => undefined,
    onOpenPalette: () => undefined,
    onSwitchWorkspace: () => undefined,
    onAddProject: async () => undefined,
    onCloneProject: async () => undefined,
    onOpenNewProjectDialog: () => undefined,
    onUpdateProject: async () => undefined,
    onRemoveProject: async () => undefined,
    onRevealProject: () => undefined,
    onPickDirectory: () => Promise.resolve(null),
    onOpenSettings: () => undefined,
    ...over,
  } as Parameters<typeof Sidebar>[0];
  return renderToStaticMarkup(<Sidebar {...props} />);
}

const filterMenuHtml = (): string => renderToStaticMarkup(
  <SessionFilterMenu
    filter="all"
    filterCounts={SESSION_FILTERS.map((filter) => ({ ...filter, count: 0 }))}
    density="comfortable"
    onChangeFilter={() => undefined}
    onChangeDensity={() => undefined}
    emptyCount={0}
    onTidyEmpty={() => undefined}
  />,
);

const addProjectMenuHtml = (): string => renderToStaticMarkup(
  <AddProjectMenu
    onPickDirectory={async () => null}
    onAddProject={async () => undefined}
    onOpenNewProjectDialog={() => undefined}
    onCloneProject={async () => undefined}
    activePaths={[]}
  />,
);

describe("⑤ 会话列顶部：搜索输入行按需展开（入口在行族）＋ 筛选小工具行", () => {
  it("搜索输入行受行族「搜索」行控制，不冒称全局命令面板（ADR 0019 1:1 换钉）", () => {
    // 2026-11-20 ADR 0019 P3 首刀（官方首屏真机对照 2026-11-19）：搜索开关移到顶部行族
    // （AppRail 的 data-sidebar-search-toggle 行），输入行留在会话列内；
    // 开关/展开态的判卷在 sidebar-session-search 与 app-rail 判卷里。
    const html = sidebarHtml();
    expect(html).not.toContain('class="side-head"');
    expect(html).not.toContain('class="side-actions"');
    expect(html).not.toContain('title="搜索任务（⌘K）"');
    const expanded = sidebarHtml({ searchExpanded: true });
    expect(expanded).toContain('id="sidebar-session-search"');
    expect(expanded).toContain('aria-label="搜索任务"');
    expect(expanded).toContain('placeholder="搜索任务…"');
  });

  it("旧入口下架：无行内「工作区路径」表单、无绝对路径 placeholder、无「新建工作区」钮", () => {
    const html = sidebarHtml();
    expect(html).not.toContain("ws-add-row");
    expect(html).not.toContain("/绝对/路径");
    expect(html).not.toContain("新建工作区");
  });
});

describe("⑤ 左栏视觉层级：会话状态与筛选小工具行（行族/品牌在列宿主与标题栏）", () => {
  it("头部行下架（ADR 0019 1:1 换钉）：品牌归标题栏，会话列只留筛选小工具行", () => {
    // 官方首屏真机对照 2026-11-19：左栏轮廓 = 顶部行族 → 项目分组列表 → 底部账户，
    // 无品牌行、无头部动作行。筛选是自有能力，按自有小工具行安置（不入行族）。
    const html = sidebarHtml();
    expect(html).not.toContain('class="side-brandline"');
    expect(html).not.toContain('class="side-brand"');
    expect(html).not.toContain('class="side-new"');
    // 2026-12-01 业主：筛选不单独占一行 —— 它挂在首个分组标题行的右端（side-filter-slot）。
    expect(html).toContain('class="side-filter-slot"');
    expect(html).toContain('aria-label="筛选任务：全部"');
    // 筛选菜单已按需加载：Sidebar 的 SSR 只证明接线，菜单可访问性由真组件单独判卷。
    expect(readRendererFile("components/Sidebar.tsx")).toContain("<SessionFilterMenu");
    expect(filterMenuHtml()).toContain('aria-label="筛选任务：全部"');
  });

  it("每个会话都有固定状态槽，置顶标记收进次级信息行", () => {
    const html = sidebarHtml();
    expect(html.match(/class="s-status"/g)).toHaveLength(4);
    expect(html).toMatch(/<div class="s-meta"><svg[^>]*aria-label="已置顶"/);
  });

  it("侧栏不再有页脚；用户入口收在全局轨底部的头像菜单里", () => {
    const html = sidebarHtml();
    expect(html).not.toContain('class="side-foot"');
    expect(html).not.toContain('class="avatar-label"');
    expect(html).not.toContain('class="provider-dot"');
    const account = readFileSync(new URL("../src/renderer/components/AccountMenu.tsx", import.meta.url), "utf8");
    expect(account).toContain('className="app-rail-user"');
    expect(account).toContain("STR.footer.accountTip");
  });
});

describe("⑤ 左栏项目区：显示名不是路径（路径只进 tooltip）＋ 折叠开关 ＋ 按需添加项目", () => {
  it("项目名上屏、完整路径只进 title（不把绝对路径当文案）", () => {
    // 2026-12-02 业主第 3 条：只有一个工作区时不显示工作区标题 —— 那时标题不区分任何东西。
    // 所以这条判卷必须给**两个**工作区，标题才会渲染出来。
    const html = sidebarHtml({
      projects: [PROJECT, { ...PROJECT, id: "p2", name: "工作区乙", path: "/tmp/ws-b", defaultLocation: "/tmp/ws-b" }],
      sessions: [...SESSIONS, { id: "s9", title: "另一个工作区的任务", mtimeMs: 5, lines: 1, workspace: "/tmp/ws-b" }],
    });
    expect(html).toContain(">工作区甲<");
    expect(html).toContain('title="/tmp/ws"');
    expect(html).not.toContain(">/tmp/ws<");
  });

  it("只有一个工作区时不渲染工作区标题（标题不区分任何东西，只是把日期压低一层）", () => {
    // 注意：归档组也用 .g-name（它的标题是「已归档 · N」），所以夹具要去掉归档会话，
    // 否则数到的是归档组标题，不是工作区标题。
    const single = sidebarHtml({ sessions: SESSIONS.filter((s) => s.archived !== true) });
    expect(single).not.toContain('class="g-name"');
    const two = sidebarHtml({
      projects: [PROJECT, { ...PROJECT, id: "p2", name: "工作区乙", path: "/tmp/ws-b", defaultLocation: "/tmp/ws-b" }],
      sessions: [...SESSIONS, { id: "s9", title: "另一个工作区的任务", mtimeMs: 5, lines: 1, workspace: "/tmp/ws-b" }],
    });
    expect(two).toContain('class="g-name"');
  });

  it("折叠开关保留 aria-expanded 锚（默认展开；收起走 data-collapsed）", () => {
    const toggle = /<button[^>]*class="group-toggle"[^>]*>/.exec(sidebarHtml())?.[0] ?? "";
    expect(toggle).toContain('aria-expanded="true"');
  });

  it("「添加项目」收进账户菜单，不再占用侧栏底部（四入口菜单仍保留）", () => {
    expect(readRendererFile("components/Sidebar.tsx")).not.toContain("<AddProjectMenu");
    expect(readRendererFile("components/AccountMenu.tsx")).toContain("onOpenNewProject");
    const html = addProjectMenuHtml();
    expect(html).toContain("添加项目");
    expect(html).toContain("⌘O");
  });
});

describe("⑤ 会话行：「临时对话」组 ＋ 空列表文案 ＋ 行 title 全称与相对时间", () => {
  it("无项目归属的会话落「临时对话」组（防吞数据的哨兵），有项目归属不出现它", () => {
    // 2026-12-02：单分组时标题不渲染（业主第 3 条），所以「临时对话」要能看见
    // 必须有两个分组 —— 这里给「一个项目 + 一条无归属会话」。
    const withOrphan = sidebarHtml({
      sessions: [...SESSIONS, { id: "s-orphan", title: "没有项目的任务", mtimeMs: 6, lines: 1, workspace: "" }],
    });
    expect(withOrphan).toContain("临时对话");
    expect(withOrphan).toContain('data-sentinel="true"');
    const allOwned = sidebarHtml();
    expect(allOwned).not.toContain("临时对话");
  });

  it("全空 ⇒ 空列表文案（⌘N 指路，不摆空壳）", () => {
    const html = sidebarHtml({ projects: [], sessions: [] });
    expect(html).toContain(`还没有任务，按 ${keysOf("new-session")} 开始`);
  });

  it("行 title 属性 = 完整标题（省略号只截视觉）；相对时间在位", () => {
    const html = sidebarHtml();
    expect(html).toContain('title="修左栏样式"');
    expect(html).toContain("s-time");
  });
});

describe("⑤ 工具行闸：每个按钮都有 title 或 aria-label（brief 第九节；P1-6 tooltip-audit 先行面）", () => {
  it("渲染整棵侧栏（含按需菜单）：所有 <button> 都带 title= 或 aria-label=", () => {
    const html = sidebarHtml() + filterMenuHtml() + addProjectMenuHtml();
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(5);
    for (const b of buttons) {
      expect(b.includes("title=") || b.includes("aria-label="), `按钮缺提示：${b}`).toBe(true);
    }
  });
});

describe("⑤ 左栏筛选：只列有数据支撑的项，并把缺的那半边说清楚", () => {
  it("四项属性筛选（不是原型那六个实时状态——数据面没有那个字段）", () => {
    // 第十四遍：词面随原型统一为「置顶」族（已固定 → 已置顶）
    expect(SESSION_FILTERS.map((f) => f.label)).toEqual(["全部", "运行中", "已置顶", "已归档", "定时任务"]);
  });

  it("脚注诚实说明实时状态为什么没做（同原型的 .menu-note 口吻）", () => {
    expect(SESSION_FILTER_NOTE).toContain("本进程里正在跑");
    expect(SESSION_FILTER_NOTE).toContain("先不摆空壳");
  });

  it("「运行中」按本进程在跑的会话过滤（不是空壳项）", () => {
    const runningKey = runKey("/tmp/ws", "s2");
    expect(filterSessions(SESSIONS, { search: "", filter: "running", running: new Set([runningKey]) }).map((s) => s.id)).toEqual(["s2"]);
    expect(filterSessions(SESSIONS, { search: "", filter: "running", running: new Set<string>() })).toHaveLength(0);
  });

  it("筛选真的按属性过滤", () => {
    expect(filterSessions(SESSIONS, { search: "", filter: "all" })).toHaveLength(4);
    expect(filterSessions(SESSIONS, { search: "", filter: "pinned" }).map((s) => s.id)).toEqual(["s2"]);
    expect(filterSessions(SESSIONS, { search: "", filter: "archived" }).map((s) => s.id)).toEqual(["s3"]);
    expect(filterSessions(SESSIONS, { search: "", filter: "scheduled" }).map((s) => s.id)).toEqual(["s4"]);
  });

  it("搜索按标题与 id 匹配，且忽略大小写与首尾空格", () => {
    expect(filterSessions(SESSIONS, { search: "左栏", filter: "all" }).map((s) => s.id)).toEqual(["s1"]);
    expect(filterSessions(SESSIONS, { search: "  S4  ", filter: "all" }).map((s) => s.id)).toEqual(["s4"]);
    expect(filterSessions(SESSIONS, { search: "不存在", filter: "all" })).toHaveLength(0);
  });

  it("搜索与筛选叠加（两个条件都要满足）", () => {
    expect(filterSessions(SESSIONS, { search: "旧", filter: "archived" }).map((s) => s.id)).toEqual(["s3"]);
    expect(filterSessions(SESSIONS, { search: "旧", filter: "pinned" })).toHaveLength(0);
  });
});

// ④ 设置页/插件页的控件（用户实测反馈：设置里的按键「全只有勾选和不勾选」）
import { readFileSync } from "node:fs";
import { Switch } from "../src/renderer/components/Switch";
import { SettingsPanel } from "../src/renderer/components/SettingsPanel";
import { NAV_GROUPS, SECTIONS, SETTINGS_PAGE_ORDER, sectionLabel } from "../src/renderer/components/settings-nav";

describe("④ Switch：不是裸复选框，而是一个说人话的开关", () => {
  const render = (over: Partial<Parameters<typeof Switch>[0]> = {}): string =>
    renderToStaticMarkup(<Switch label="遥测" checked={false} onChange={() => undefined} {...over} />);

  it("语义是 switch（读屏读成开/关），且 aria-checked 跟真值走", () => {
    expect(render({ checked: true })).toContain('role="switch"');
    expect(render({ checked: true })).toContain('aria-checked="true"');
    expect(render({ checked: false })).toContain('aria-checked="false"');
    expect(render()).toContain('aria-label="遥测"');
  });

  // 2026-12-02 业主第 2 条：「状态文字统一 开 / 关」。
  // 原来是「已开启 / 已关闭」——两个字就能说清的事用了三个字，且和分段控件的
  // 「开 / 关」不是一套词。改默认值而不是改每个调用点：业务词由调用点传，
  // 「开/关」是控件自己的语言。
  it("状态有文字：开 / 关，而不是只有勾的形态", () => {
    expect(render({ checked: true })).toContain(">开<");
    expect(render({ checked: false })).toContain(">关<");
  });

  it("可以自定义状态词（插件信任用「已信任 / 未信任」）", () => {
    const html = render({ checked: true, onText: "已信任", offText: "未信任" });
    expect(html).toContain("已信任");
    expect(html).not.toContain(">开<");
  });

  it("在忙 ⇒ 禁用且状态位写「保存中…」，title 也解释原因（禁用不许没解释）", () => {
    const html = render({ busy: true });
    expect(html).toContain('disabled=""');
    expect(html).toContain("保存中…");
    expect(html).toContain('title="保存中…"');
  });

  it("不是复选框（这正是用户说的问题）", () => {
    expect(render()).not.toContain('type="checkbox"');
  });
});

describe("④ 设置页：不摆裸复选框，开关走 Switch（说人话的开关）", () => {
  const src = (rel: string): string => readFileSync(new URL(rel, import.meta.url), "utf8");

  it("设置页里不再有裸复选框；开关走 Switch（方案开关 2026-11-03 撤下：agent 自判是否先出方案）", () => {
    // 源码级断言而不是 SSR 渲染：设置页各段要等 IPC 回来的 settings（非空）才渲染。
    // 批 6 换壳：正文四段迁至 settings-sections.tsx（壳只留导航+状态）——锚随正文走、断言不放宽。
    // 第 1070 页：AdvancedSection（六枚 Switch 的唯一所在）再拆到 settings/——Switch 正断言随段走，负断言扩扫新文件。
    // 第 1071 页：AboutSection 再拆到 settings/——负断言续扩扫，防「关于与更新」段回潮裸复选框。
    // 第 1072 页：ProviderSection 再拆到 settings/——负断言续扩扫，防「当前渠道与密钥」段回潮裸复选框。
    const shell = src("../src/renderer/components/SettingsPanel.tsx");
    const sections = src("../src/renderer/components/settings-sections.tsx");
    const advanced = src("../src/renderer/components/settings/AdvancedSection.tsx");
    const about = src("../src/renderer/components/settings/AboutSection.tsx");
    const provider = src("../src/renderer/components/settings/ProviderSection.tsx");
    expect(shell + sections + advanced + about + provider).not.toContain('type="checkbox"');
    expect(advanced).toContain("<ToggleRow");
  });
});

// 插件信任开关（pluginDecide 双向）的源码哨兵：插件页已随四页重建（AppPage.tsx）恢复，
// v7.1 并入设置页后页体仍是同一份源码——哨兵跟着页体走（不许退化成只读展示）。
describe("插件信任开关：pluginDecide 双向（源码哨兵）", () => {
  it("插件抽屉与技能抽屉的信任决议都写回 pluginDecide（各一处，Switch 双向 onChange）", () => {
    const src = [
      readFileSync(new URL("../src/renderer/components/PluginsPane.tsx", import.meta.url), "utf8"),
      readFileSync(new URL("../src/renderer/components/SkillsPane.tsx", import.meta.url), "utf8"),
    ].join("\n");
    expect((src.match(/pluginDecide\(/g) ?? []).length).toBe(2);
    expect(src).toContain('label="信任该插件"');
    expect(src).toContain('label="信任该技能"');
    expect(src).toContain('onText="已信任"');
    expect(src).toContain('offText="未信任"');
  });
});

describe("设置页左侧导航：一处事实源，不许重复", () => {
  it("设置分区各出现一次、顺序固定（导航只从 SECTIONS 渲染）", () => {
    const html = renderToStaticMarkup(<SettingsPanel onClose={() => undefined} />);
    const nav = html.slice(html.indexOf('aria-label="设置分区"'), html.indexOf('class="sp-nav-foot"'));
    // 技能中心 / 工作树 2026-12-01 起不在设置页导航（业主裁：移到主界面侧栏）。
    const movedToSidebar = new Set<string>(SETTINGS_PAGE_ORDER);
    const labels = SECTIONS.filter((section) => !movedToSidebar.has(section.id)).map((section) => section.label);
    // 按**精确文本节点**计数（`>标签<`），不用子串：分组名「安全与高级」含分区名
    // 「高级」（规范 §6 原文如此），子串计数会把它算成两次。
    for (const label of labels) {
      const n = (nav.match(new RegExp(`>${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}<`, "g")) ?? []).length;
      expect(n, `${label} 出现了 ${String(n)} 次`).toBe(1);
    }
    // 顺序也钉住（顺序错乱同样是导航不可用的形态）。
    // 顺序基准 = NAV_GROUPS 展平后的顺序（分组内的分区按组排）—— 不是 SECTIONS 的旧顺序：
    // 2026-12-01 规范 §6 把导航重排成四组，分区在组内的次序由 NAV_GROUPS 决定。
    const ordered = NAV_GROUPS.flatMap((g) => g.sections)
      .map((id) => sectionLabel(id))
      .filter((label) => labels.includes(label));
    const idx = ordered.map((l) => nav.indexOf(`>${l}<`));
    expect(idx.every((v) => v >= 0), "NAV_GROUPS 里的分区都要在导航里").toBe(true);
    expect(idx).toEqual([...idx].sort((a, b) => a - b));
  });

  it("左侧导航按规范 §6 分**四组**（基础 / 模型与工具 / Agent 与协作 / 安全与高级）", () => {
    const html = renderToStaticMarkup(<SettingsPanel onClose={() => undefined} />);
    const nav = html.slice(html.indexOf('aria-label="设置分区"'), html.indexOf('class="sp-nav-foot"'));
    // 四组各一枚分组标记，顺序固定。
    const groups = ["基础", "模型与工具", "Agent 与协作", "安全与高级"];
    for (const g of groups) expect((nav.match(new RegExp(`>${g}<`, "g")) ?? []).length, g).toBe(1);
    const groupIdx = groups.map((g) => nav.indexOf(`>${g}<`));
    expect(groupIdx).toEqual([...groupIdx].sort((a, b) => a - b));
    // 组内分区按 NAV_GROUPS 的顺序渲染（判据是事实源，不是手抄的列表）。
    for (const g of NAV_GROUPS) {
      const positions = g.sections.map((id) => nav.indexOf(`>${sectionLabel(id)}<`));
      const present = positions.filter((p) => p >= 0);
      expect(present, g.id).toEqual([...present].sort((a, b) => a - b));
    }
  });

  it("不再出现第二个硬编码的导航渲染（回归哨兵）", () => {
    // 读整个应用面：硬编码导航若换个设置子组件复活，只读 SettingsPanel 会空过。
    expect(readAppSurface()).not.toContain('{["行为与成本", "记忆与数据"].map');
  });
});

describe("设置页信息架构：导航分组与面板标题", () => {
  it("导航按规范 §6 分四组，搜索仍保留；不重复工具栏的「设置」标题", () => {
    const html = renderToStaticMarkup(<SettingsPanel onClose={() => undefined} />);
    // 四组分组标记（2026-12-01 规范 §6），顺序固定。
    for (const g of ["基础", "模型与工具", "Agent 与协作", "安全与高级"]) {
      expect((html.match(new RegExp(`class="sp-nav-group" data-group="[^"]*"`, "g")) ?? []).length).toBeGreaterThan(0);
      expect(html, g).toContain(`>${g}<`);
    }
    // 搜索框仍在导航里（设置分区搜索没被这轮改版动过）。
    expect(html).toContain('class="sp-nav-search"');
    // 工具栏不再重复「设置」标题。
    expect(html).not.toContain('class="tb-title">设置<');
  });
});

// 自定义接口的纯函数资产（表单 UI 随蓝本重建中；纯函数与语义先立）：
// 本地端点判定必须被"拉取"与"保存"两处用同一份；变量名字段即时体检点破"把钥匙填进这一格"。
import { isLocalEndpointURL, envNameHint } from "../src/renderer/components/provider-form";

describe("自定义接口：本地端点（用户实测那条路的判据）", () => {
  it("认得出本地/内网地址（loopback、私网段、.local）", () => {
    for (const u of [
      "http://127.0.0.1:8080/v1",
      "http://localhost:1234/v1",
      "http://[::1]:8080",
      "https://10.0.0.5/v1",
      "https://192.168.1.20:8000/v1",
      "https://172.16.3.4/v1",
      "https://box.local/v1",
    ]) {
      expect(isLocalEndpointURL(u), u).toBe(true);
    }
    for (const u of ["https://api.deepseek.com/v1", "https://api.openai.com", "https://8.8.8.8/v1"]) {
      expect(isLocalEndpointURL(u), u).toBe(false);
    }
  });

  it("把钥匙填进「变量名」那一格会被当场点破（而不是等到保存才报）", () => {
    expect(envNameHint("sk-abcdef1234567890abcdef")).toContain("钥匙本身");
    expect(envNameHint("DEEPSEEK_API_KEY")).toBeNull();
    expect(envNameHint("")).toBeNull();
    expect(envNameHint("lowercase_name")).toContain("大写字母");
  });

  it("源码级回归哨兵：保存请求必须带上 allowLocalEndpoint（漏了就是「能探测、存不进」复发）", () => {
    const src = readFileSync(new URL("../src/renderer/components/CustomProviderForm.tsx", import.meta.url), "utf8");
    expect(src).toContain("allowLocalEndpoint: true");
    // 同一判定必须被用两次以上（拉取 allowLocal + 保存 allowLocalEndpoint + 本地端点提示）
    expect((src.match(/isLocalEndpointURL\(/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});

// 用户实测：「等待大模型输出时没有动态效果、没有时间显示」+「点不开思考行」。
import { ThinkingLive } from "../src/renderer/components/Stream";

describe("C-31 思考行（live）：有计时、可点开", () => {
  it("渲染出来带走秒位（初始 0s）、逐格加载标（启动屏同款）、折叠体，并且行本身可点", () => {
    const html = renderToStaticMarkup(<ThinkingLive seq={1} />);
    expect(html).toContain(">思考中<");
    expect(html).toContain("think-live");
    // 2026-10-24：等待动效换成本品牌逐格加载标（与启动屏同一图形同一动效），三点 <i/> 已废。
    expect(html).toContain("cairn-loader");
    expect(html).not.toContain("<i />");
    expect(html).toContain('role="button"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("0s");
    expect(html).toContain("think-body"); // 折叠体在 DOM 里（靠 .open 显隐，不是没渲染）
    expect(html).toContain("think-elapsed");
  });

  it("计时位是 tabular-nums 的独立位（走秒不跳动），用 role=timer 而不是 aria-live", () => {
    const html = renderToStaticMarkup(<ThinkingLive seq={2} />);
    expect(html).toContain("think-elapsed");
    expect(html).toContain('role="timer"');
    expect(html).not.toContain('think-elapsed" aria-live');
    expect(html).toContain('aria-label="模型思考中，点击展开说明"');
  });

  it("对话流里的加载动效在助手行标记上（流式 = CairnLoader，停转 = CairnMark），不在输入框", () => {
    const streamSrc = readFileSync(new URL("../src/renderer/components/Stream.tsx", import.meta.url), "utf8");
    expect(streamSrc).toContain("{caret ? <CairnLoader /> : <CairnMark />}");
  });

  it("等待动效与启动屏同款：7 格顺时针逐格点亮、图形不转、reduced-motion 停格全色", () => {
    const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
    // 2026-10-26：动效时长/错峰改走 --t-* 令牌（motion-policy M2/M3 的纪律），
    // 断言从「字面量 1.68s」改成「同一条动作令牌 + 七个错峰令牌」，语义不变。
    expect(css).toContain("animation: cairn-cell var(--t-cairn-cell) infinite");
    expect(css).toContain(".cairn-loader path:nth-child(7) { animation-delay: var(--t-stagger-cairn-2); }");
    expect(css).toContain(".cairn-loader path:nth-child(2) { animation-delay: var(--t-stagger-cairn-7); }");
    const tokens = readFileSync(new URL("../src/renderer/tokens.css", import.meta.url), "utf8");
    expect(tokens).toContain("--t-cairn-cell: 1.68s var(--ease-linear);");
    expect(tokens).toContain("--t-stagger-cairn-7: 1.44s;");
    expect(css).not.toMatch(/cairn-loader[^}]*rotate/s);
    // 停格规则在全局 reduced-motion 块里（styles-motion 纪律：该 media 全文件只许出现一次）。
    expect(css).toContain(".cairn-loader path { animation: none; opacity: 1; }");
  });
});

// 思考正文：投影里与正文分开累计；渲染时有内容就默认展开。
import { projectStream } from "../src/renderer/projections";
import type { AgentEvent } from "../../../src/main/ipc-protocol";

describe("思考正文：投影与渲染", () => {
  const ev = (e: unknown) => e as AgentEvent;

  it("thinking_delta 累计到行的 thinking，不进 text（转录不脏）", () => {
    const rows = projectStream([
      ev({ type: "thinking_delta", callId: "c1", text: "先算一下" }),
      ev({ type: "thinking_delta", callId: "c1", text: "再核对" }),
      ev({ type: "assistant_delta", callId: "c1", text: "答案是" }),
    ]);
    const live = rows.find((r) => r.kind === "assistant" && r.live === true);
    expect(live?.kind, "找不到 live 的 assistant 行 ⇒ 下面两条断言一条都没量到").toBe("assistant");
    if (live?.kind !== "assistant") return;
    expect(live.thinking).toBe("先算一下再核对");
    expect(live.text).toBe("答案是"); // 正文没被思考污染
  });

  it("终稿到达 ⇒ 思考**挂到终稿行上保留**（输出结束后还看得见）", () => {
    // 用户要求：模型输出结束后思考动画结束、时间定格，但"想了什么"不能跟着消失。
    const rows = projectStream([
      ev({ type: "thinking_delta", callId: "c1", text: "想想" }),
      ev({ type: "assistant_message", content: "终稿" }),
    ]);
    const final = rows.find((r) => r.kind === "assistant" && r.live !== true);
    expect(final?.kind, "找不到结稿的 assistant 行 ⇒ 下面那条断言没量到").toBe("assistant");
    if (final?.kind !== "assistant") return;
    expect(final.thinking).toBe("想想");
  });

  it("思考不串到下一轮（桶已清）", () => {
    const rows = projectStream([
      ev({ type: "thinking_delta", callId: "c1", text: "第一轮想的" }),
      ev({ type: "assistant_message", content: "终稿1" }),
      ev({ type: "thinking_delta", callId: "c2", text: "第二轮想的" }),
      ev({ type: "assistant_message", content: "终稿2" }),
    ]);
    const finals = rows.filter((r) => r.kind === "assistant" && r.live !== true);
    expect(finals).toHaveLength(2);
    if (finals[0]?.kind === "assistant") expect(finals[0].thinking).toBe("第一轮想的");
    if (finals[1]?.kind === "assistant") expect(finals[1].thinking).toBe("第二轮想的");
  });

  it("渲染：有思考正文 ⇒ 默认展开且正文在里面；没有 ⇒ 折叠占位", () => {
    const withThink = renderToStaticMarkup(<ThinkingLive seq={1} thinking="我在想…" />);
    expect(withThink).toContain("我在想…");
    expect(withThink).toContain("row think open"); // 有内容默认展开
    const empty = renderToStaticMarkup(<ThinkingLive seq={2} />);
    expect(empty).not.toContain("row think open");
    expect(empty).toContain("这家没吐思考正文时这里就是空的");
  });
});

// 思考档位（P2-2 合并单面：brief 三节「模型列表…思考强度 Segmented 同屏」；旧两视图下架）。
// 触发条 = 「模型 · 思考 off」单芯片（2026-11-05 起短词=英文标准名 off/low/medium/high/xhigh/max）。
// 22.01 裁的语义随 brief 更新：未声明支持 ⇒ 触发条不带「· 思考」段、弹窗思考段**整组禁用** +
// 注「当前模型不支持思考强度」+ 配置折叠（不摆空壳也不噤声）。
import { filterModelOptions } from "../src/renderer/components/ModelPicker";

describe("思考段合并单面（P2-2；触发条短档词族）", () => {
  const menu = (over: Partial<Parameters<typeof ModelMenu>[0]> = {}): string =>
    renderToStaticMarkup(
      <ModelMenu options={OPTIONS} value="deepseek-chat" onPick={() => undefined} onThinkingChange={() => undefined} {...over} />,
    );

  it("触发条 = 「deepseek-chat · 思考 off」单芯片（英文标准档名；请求侧 off 字面量不变）", () => {
    const html = renderToStaticMarkup(
      <ModelPicker infos={[info]} value="deepseek-chat" onChange={() => undefined} thinking="off" thinkingSupported onThinkingChange={() => undefined} />,
    );
    expect(html).toContain('class="mp-model-name">deepseek-chat</span>');
    expect(html).toContain('class="mp-effort" data-cds="ModelSelectorEffort"> · 思考 off</span>');
    // 不给 onThinkingChange（如旧消费者）就不显示思考段——触发条保持纯模型名
    const plain = renderToStaticMarkup(<ModelPicker infos={[info]} value="deepseek-chat" onChange={() => undefined} />);
    expect(plain).not.toContain("· 思考");
    // 模型没提供思考能力（业主 2026-10-15 裁）：也不显示思考段——没有的能力不摆按键面
    const unsupported = renderToStaticMarkup(
      <ModelPicker infos={[info]} value="deepseek-chat" onChange={() => undefined} thinking="off" onThinkingChange={() => undefined} />,
    );
    expect(unsupported).not.toContain("· 思考");
  });

  it("思考面：档位 radio 行（当前档恰一枚 aria-selected、逐行 title 说明）", () => {
    const html = menu({ thinkingSupported: true, thinking: "low", initialFocus: "effort" });
    expect(html).toContain("mp-effort");
    for (const s of ["off", "low", "medium", "high", "xhigh", "max"]) expect(html).toContain(`>${s}<`);
    expect((html.match(/aria-selected="true"/g) ?? []).length).toBe(1);
    expect(html).toContain("轻量思考"); // low 的说明在行 title
    expect(html).toContain('title="high = 深度思考（16k 预算）——难题、方案设计、跨文件推理。"'); // 逐行一句说明
    expect(html).not.toContain("th-row"); // 底部 Segmented 下架
  });

  it("未声明 ⇒ 思考面空态 + 配置折叠（为什么+怎么解锁），并挂 data-unsupported 标记（ADR-0009 fail-visible）", () => {
    const html = menu({ thinkingSupported: false, initialFocus: "effort" });
    expect((html.match(/<button[^>]*disabled=""/g) ?? []).length).toBe(0); // 没有可禁的档位键（空态，不摆假按键）
    expect(html).toContain("当前模型不支持思考强度");
    expect(html).toContain("th-why");
    // 2026-12-02：技术术语收进「技术详情」语义之外——这一句只说人话，不出现字段名与配置路径。
    expect(html).toContain("这家供应商没有声明思考档");
    expect(html).not.toContain("reasoningEfforts");
    expect(html).not.toContain(".agent/providers.json");
    // 思考面挂上标记：不支持时这是空态说明，不是可调控件
    expect(html).toContain('data-unsupported="true"');
    const supportedHtml = menu({ thinkingSupported: true, thinking: "low", initialFocus: "effort" });
    expect(supportedHtml).not.toContain('data-unsupported="true"');
    // 运行中同面：没有可调的，运行注记也不在（不谎称「思考程度可调」）
    const running = menu({ running: true, thinkingSupported: false, initialFocus: "effort" });
    expect(running).not.toContain("思考程度可调");
  });

  it("不支持时只留**一句**明说：「这家没提供思考能力」收进折叠里（不摆三句话）", () => {
    const html = menu({ thinkingSupported: false, initialFocus: "effort" });
    const summaryHtml = html.slice(html.indexOf("<summary"), html.indexOf("</summary>"));
    // 折叠标题上只剩「了解如何配置」（可达），那句「这家没提供思考能力」不再当独立一行摆在外面
    expect(summaryHtml).toContain("了解如何配置");
    expect(summaryHtml).not.toContain("这家没提供思考能力");
    // 它在折叠体里（展开后 whyBody 把机制讲全）
    expect(html.indexOf("这家没提供思考能力")).toBeGreaterThan(html.indexOf("</summary>"));
  });

  it("运行中：模型面整列禁用、思考面一行都不禁（跑着也能拧）+ 运行注记在场", () => {
    const html = menu({ running: true, thinkingSupported: true, thinking: "off", initialFocus: "effort" });
    expect(html).toContain("运行中：模型档位锁定；思考程度可调（下一轮派活生效）。");
    expect((html.match(/<button[^>]*disabled=""/g) ?? []).length).toBe(0); // 档位行不禁
    const models = menu({ running: true, initialFocus: "model" });
    expect((models.match(/<button[^>]*disabled=""/g) ?? []).length).toBe(2); // 模型两行全禁
  });

  it("不带 onThinkingChange（旧消费者）：root 面没有思考强度 cell，模型面照常（零行为变化）", () => {
    const root = renderToStaticMarkup(<ModelMenu options={OPTIONS} value="deepseek-chat" onPick={() => undefined} />);
    expect(root).not.toContain("思考强度");
    const list = renderToStaticMarkup(<ModelMenu options={OPTIONS} value="deepseek-chat" onPick={() => undefined} initialFocus="model" />);
    expect(list).toContain(">openai<");
  });

  it("运行中：触发器不灰（可开菜单拧思考档）；标签照常显示当前档（短词）", () => {
    const html = renderToStaticMarkup(
      <ModelPicker infos={[info]} value="deepseek-chat" onChange={() => undefined} running thinkingSupported thinking="low" onThinkingChange={() => undefined} />,
    );
    const trigger = /<button[^>]*aria-label="模型选择"[^>]*>/.exec(html)?.[0] ?? "";
    // 匹配落空时 trigger 是 ""，否定断言会空过。
    expect(trigger).toContain('aria-label="模型选择"');
    expect(trigger).not.toContain("disabled");
    expect(html).toContain('class="mp-model-name">deepseek-chat</span>');
    expect(html).toContain('class="mp-effort" data-cds="ModelSelectorEffort"> · 思考 low</span>');
  });
});

describe("模型菜单搜索（spec ②）", () => {
  it("filterModelOptions：空查询=原列表；命中 label 或 provider（大小写不敏感）", () => {
    expect(filterModelOptions(OPTIONS, "")).toHaveLength(3);
    expect(filterModelOptions(OPTIONS, "ds").map((o) => o.registryId)).toEqual(["deepseek-chat"]);
    expect(filterModelOptions(OPTIONS, "GPT").map((o) => o.registryId)).toEqual(["openai-standard"]);
    expect(filterModelOptions(OPTIONS, "不存在的")).toHaveLength(0);
  });

  it("「演示」不是被搜的对象：非空查询下永不出现", () => {
    expect(filterModelOptions(OPTIONS, "演")).toHaveLength(0);
    expect(filterModelOptions(OPTIONS, "deepseek").some((o) => o.provider === null)).toBe(false);
  });
});

// 模型选择弹窗（表单重建后恢复）：全选/全不选 + 整行点选 + aria-checked 计数。
import { ModelPickModal } from "../src/renderer/components/CustomProviderForm";
import { selectAllRows } from "../src/renderer/components/provider-form";

const PICK_ROWS = [
  { id: "agnes-2.5-pro-alpha", contextWindow: 1_000_000, origin: "catalog" as const },
  { id: "agnes-3.0-flash", origin: "catalog" as const },
  { id: "agnes-video-2.5", origin: "discovery" as const },
];

describe("模型选择弹窗：全选/全不选 + 整行点选", () => {
  it("批量置位是纯函数：一键置全部行，不漏不串", () => {
    expect(selectAllRows(PICK_ROWS, true)).toEqual({
      "agnes-2.5-pro-alpha": true, "agnes-3.0-flash": true, "agnes-video-2.5": true,
    });
    expect(selectAllRows(PICK_ROWS, false)).toEqual({
      "agnes-2.5-pro-alpha": false, "agnes-3.0-flash": false, "agnes-video-2.5": false,
    });
  });

  it("真 HTML：计数行、两个批量按钮、勾选态走 aria-checked", () => {
    const html = renderToStaticMarkup(
      <ModelPickModal rows={PICK_ROWS} selected={selectAllRows(PICK_ROWS, false)} onChange={() => undefined} onDone={() => undefined} />,
    );
    expect(html).toContain('aria-label="选择要启用的模型"');
    expect(html).toContain("已选 0 / 3");
    expect(html).toContain(">全选</button>");
    expect(html).toContain(">全不选</button>");
    expect((html.match(/aria-checked="true"/g) ?? []).length).toBe(0);
    const partial = renderToStaticMarkup(
      <ModelPickModal rows={PICK_ROWS} selected={{ "agnes-3.0-flash": true }} onChange={() => undefined} onDone={() => undefined} />,
    );
    expect(partial).toContain("已选 1 / 3");
    expect((partial.match(/aria-checked="true"/g) ?? []).length).toBe(1);
  });
});

// 2026-10-30：项目注册表读失败时侧栏 notice 只有一行字，外部修好 projects.json 后只能重启。
// 现在 notice 带「就地重试」；没有重试出口的调用面不摆按钮（旧行为逐字不变）。
describe("侧栏「项目注册表不可用」的就地重试", () => {
  it("有 onRetryNotice ⇒ notice 里出「重试」按钮；没有 ⇒ 不摆按钮", () => {
    const message = "项目注册表不可用：项目注册表损坏，已拒绝覆盖: /tmp/demo-ws/projects.json——修好或删除该文件后重试";
    const withRetry = sidebarHtml({ notice: message, onRetryNotice: () => undefined });
    expect(withRetry).toContain("项目注册表不可用");
    expect(withRetry).toContain(">重试<");
    const without = sidebarHtml({ notice: message });
    expect(without).not.toContain(">重试<");
    // 没有 notice 时不摆空壳行
    expect(sidebarHtml({})).not.toContain("side-notice");
  });

  it("接线：订阅钩子返回 retryProjects，workbench 传进模型，WorkbenchView 转给侧栏", () => {
    expect(readRendererFile("state/session-subscription.ts")).toContain("return { retryProjects };");
    expect(readRendererFile("state/workbench.ts")).toContain("const { retryProjects } = useSessionSubscription(");
    expect(readRendererFile("state/workbench.ts")).toContain("    retryProjects,\n");
    expect(readRendererFile("panes/WorkbenchSidebarHost.tsx")).toContain("onRetryNotice: retryProjects");
  });
});

// 2026-10-30：项目设置 Dialog 的回车提交（与新建项目同口径）。
describe("项目设置：显示名输入框回车 = 保存", () => {
  it("输入框 Enter 走同一个 submit；空名给错误、不关面板", () => {
    const src = readRendererFile("components/SidebarProjects.tsx");
    expect(src).toContain('onKeyDown={(e) => { if (e.key === "Enter" && !isCompositionEnter(e, null)) { e.preventDefault(); submit(); } }}');
    expect(src).toContain("onClick={submit}");
    expect(src).toContain("const submit = () => {");
    expect(src).toContain("if (trimmed === \"\") { setError(STR.projectRename.empty); return; }");
  });
});

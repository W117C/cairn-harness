// 批 6（《全局 UI 视觉重构》总纲阶段 2 公共组件 + 细则 §六 设置页）：
// SettingsPage（20px 标题 + ≤960px 内容列，2026-10-16 模型/通道页重做 A/B）/
// SettingsSection（caption 档 tertiary 组标题在卡上方 + surface 卡 14 圆角）/
// SettingsRow（220px 标题列 + 弹性控件列左对齐、56px 行高、1px 分隔线、窄宽单列，2026-10-16 C）/
// Field/Badge/StatusDot（控件 36px/8px 四态、徽章、状态点，2026-10-16 新增）/
// EmptyState（图标+标题+说明+主按钮）/ OptionCard（单选卡：选中强调描边淡底、danger 档危险色）/
// Banner（信息/警告 + 可折叠「查看详情」）。
// 组标题字号口径（细则三处一致「caption 档 tertiary」优先于总纲「15px/600」——克制小标签式；页面标题承担 20px）。
// 2026-10-21：caption-xs 按业主 §4.4 由 12.5 改回 11（`--fs-caption-xs` = 0.6875rem），
// 于是本处不再钉死具体像素，只钉「吃 caption 刻度」这一事实。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readAppSurface } from "./helpers/app-surface";
import { resolveValue, SRC_VALUE } from "./helpers/str-source";
import { Badge, Banner, EmptyState, Field, OptionCard, SettingsPage, SettingsRow, SettingsSection, StatusDot } from "../src/renderer/components/settings-ui";
import { ShortcutsSection } from "../src/renderer/components/settings-sections";

const styles = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
const refinementPath = new URL("../src/renderer/components/settings-refinement.css", import.meta.url);
const refinement = existsSync(refinementPath) ? readFileSync(refinementPath, "utf8") : "";
const uiCss = readFileSync(new URL("../src/renderer/components/ui/ui.css", import.meta.url), "utf8");
// 进化页自有样式（2026-12-05 阶段 4-5 从 settings-refinement.css 搬出）。
// 直读硬失败，不像 refinement 那样缺文件就置空——置空会在搬家后变成静默假通过。
const evolveCss = readFileSync(new URL("../src/renderer/components/settings/evolve.css", import.meta.url), "utf8");
function block(css: string, sel: string): string {
  const i = css.indexOf(`\n${sel} {`);
  if (i < 0) throw new Error(`CSS 块不存在：${sel}`);
  return css.slice(i, css.indexOf("}", i));
}

describe("批 6：设置页公共组件（SSR 结构）", () => {
  it("SettingsPage：页面标题 + 设置页 720 内容列", () => {
    const h = renderToStaticMarkup(<SettingsPage title="通用"><div id="x" /></SettingsPage>);
    expect(h).toContain('class="ui-page" data-width="settings"');
    expect(h).toContain("ui-page-title");
    expect(h).toContain("通用");
    expect(h).toContain("ui-page-body");
    expect(h).toContain('id="x"');
  });

  it("SettingsSection：caption 档组标题在卡上方（hint 可选）+ surface 卡容器", () => {
    const h = renderToStaticMarkup(
      <SettingsSection title="外观" hint="主题与密度">
        <div id="row" />
      </SettingsSection>,
    );
    expect(h).toContain("ui-section");
    expect(h).toContain("ui-section-head");
    expect(h).toContain("外观");
    expect(h).toContain("主题与密度");
    expect(h).toContain("ui-card");
    expect(h).toContain('id="row"');
    const bare = renderToStaticMarkup(<SettingsSection title="快捷键"><span /></SettingsSection>);
    expect(bare).not.toContain("ui-section-hint");
  });

  it("页面标题与说明组成独立页头，分组名使用真正的二级标题", () => {
    const h = renderToStaticMarkup(
      <SettingsPage title="通用" desc="外观、文字与输入习惯。">
        <SettingsSection title="外观"><div /></SettingsSection>
      </SettingsPage>,
    );
    expect(h).toContain('<header class="ui-page-head">');
    expect(h).toContain('<h1 class="ui-page-title">通用</h1>');
    expect(h).toContain('<p class="ui-page-desc">外观、文字与输入习惯。</p>');
    expect(h).toContain('<h2 class="ui-section-title">外观</h2>');
  });

  it("快捷键速查：完整分组表（38 行），行壳走 ui-row、键帽仍是 .kx-keys", () => {
    const h = renderToStaticMarkup(<ShortcutsSection />);
    // 2026-12-03 控件统一第 4 批：自写 kx-row / kx-list 换成 ui/Section + ui/Card + ui/Row；
    // 键帽保留 .kx-keys（同一枚键的样子全应用只有一套）。
    expect(h).toContain('<kbd class="kx-keys">⌘N</kbd>');
    // 2026-11-02：13 条精简版升级为与 ⌘/ 弹层同源的完整分组表（任务 13 / 窗格 10 / 视图 13）。
    expect(h).toContain('class="kx-what">新任务（回到主页）');
    expect((h.match(/class="ui-row"/g) ?? []).length).toBe(38);
    expect(h).toContain('class="ui-section-title">任务');
    expect(h).toContain('class="ui-section-title">窗格');
    expect(h).toContain('class="ui-section-title">视图与输入');
    // 2026-11-17（批6 移植 R3 A 档）：段 hint「完整速查表按 ⌘/ 随时调出」撤——这一页本身就是完整表。
    expect(h).not.toContain("完整速查表");
    // 键帽 38 枚：长键位不能被截（.kx-keys 上限 168px，内容自适应），行壳右侧吃键帽。
    expect((h.match(/class="kx-keys"/g) ?? []).length).toBe(38);
    expect(block(styles, ".kx-keys")).toContain("font-family: var(--mono)");
    expect(block(styles, ".kx-keys")).toContain("max-width: 168px");
    expect(block(uiCss, ".ui-row")).toContain("grid-template-columns: minmax(0, 1fr) auto");
    expect(block(uiCss, ".ui-row-ctl")).toContain("justify-content: flex-end");
  });

  it("SettingsRow：左标题+说明、右控件；desc 可选", () => {
    const h = renderToStaticMarkup(
      <SettingsRow label="界面语言" desc="菜单与提示文案的语言">
        <select aria-label="locale"><option>中文</option></select>
      </SettingsRow>,
    );
    expect(h).toContain("ui-row");
    expect(h).toContain("ui-row-label");
    expect(h).toContain("界面语言");
    expect(h).toContain("ui-row-desc");
    expect(h).toContain("菜单与提示文案的语言");
    expect(h).toContain("ui-row-ctl");
    expect(h).toContain("locale");
    const bare = renderToStaticMarkup(<SettingsRow label="版本"><span /></SettingsRow>);
    expect(bare).not.toContain("ui-row-desc");
    // 只读行不摆空控制列——没有 children 就不渲染 ui-row-ctl。
    const noControl = renderToStaticMarkup(<SettingsRow label="网络" desc="默认断网" />);
    expect(noControl).not.toContain("ui-row-ctl");
  });

  it("EmptyState：图标 + 一句话 + 可选说明 + 一个操作；说明只在显式给出时出现", () => {
    const h = renderToStaticMarkup(
      <EmptyState
        icon={<svg data-ico="1" />}
        title="还没有技能"
        desc="放一个技能目录即可开始。"
        action={<button className="mini-btn primary">新建任务</button>}
      />,
    );
    expect(h).toContain("ui-empty");
    expect(h).toContain('data-ico="1"');
    expect(h).toContain("还没有技能");
    expect(h).toContain("ui-empty-desc");
    expect(h).toContain("放一个技能目录即可开始。");
    expect(h).toContain("新建任务");
    const bare = renderToStaticMarkup(<EmptyState title="还没有记忆" />);
    expect(bare).not.toContain("ui-empty-action");
    expect(bare).not.toContain("ui-empty-desc");
    // 五页共用同一个空态帽：160px（2026-12-03 业主口径）。
    expect(block(uiCss, ".ui-empty")).toContain("max-height: 160px");
  });

  it("OptionCard：单选圆点 + 标题/说明上下排；选中 = aria-checked + on 类；danger 档危险色", () => {
    const h = renderToStaticMarkup(
      <OptionCard checked title="引导 · 按风险放行" desc="低风险自动、高风险出卡" onSelect={() => undefined} />,
    );
    expect(h).toContain("ss-opt");
    expect(h).toContain('role="radio"');
    expect(h).toContain('aria-checked="true"');
    expect(h).toContain("ss-opt on");
    expect(h).toContain("ss-opt-dot");
    expect(h).toContain("低风险自动、高风险出卡");
    const danger = renderToStaticMarkup(
      <OptionCard checked={false} danger title="自动 · 免审批" desc="危险：全部放行（出网仍审批）" warn="仅在你确知后果时使用" onSelect={() => undefined} />,
    );
    expect(danger).toContain("danger");
    expect(danger).toContain('aria-checked="false"');
    expect(danger).toContain("ss-opt-warn");
    expect(danger).toContain("仅在你确知后果时使用");
  });

  it("Banner：tone 类；有详情时出「查看详情」折叠（原生 details），无详情不出", () => {
    const withDetails = renderToStaticMarkup(
      <Banner tone="warn" details={<code>{'{"search":{}}'}</code>}>
        联网搜索未配：web_search 工具不会出现
      </Banner>,
    );
    expect(withDetails).toContain("ss-banner");
    expect(withDetails).toContain("warn");
    expect(withDetails).toContain("联网搜索未配");
    expect(withDetails).toContain("<details");
    expect(withDetails).toContain("技术详情");
    const bare = renderToStaticMarkup(<Banner tone="info">桌面端调度器已接线</Banner>);
    expect(bare).toContain("info");
    expect(bare).not.toContain("<details");
  });
});

describe("批 6：设置页公共组件（CSS 口径哨兵）", () => {
  it("设置页加载局部样式：无衬线标题、宽内容列与全宽滚动容器", () => {
    expect(readAppSurface().includes('import "./settings-refinement.css"')).toBe(true);
    const t = block(uiCss, ".ui-page-title");
    expect(t).toContain("font-size: 26px");
    expect(t).toContain("font-weight: var(--fw-semibold)");
    expect(t).toContain("letter-spacing: -0.02em");
    const page = block(uiCss, ".sp-page .sp-body > .ui-page");
    // 2026-12-02：内容列统一为 720（设置页）。
    expect(page).toContain("max-width: 720px");
    expect(page).toContain("padding: 0 0 56px");
    expect(block(refinement, ".sp-page .sp-body")).not.toContain("max-width");
  });

  it("小节标题 13px 弱化色 + 一张卡片 + 行间细分割线（2026-12-01 业主口径）", () => {
    const title = block(refinement, ".sp-page .ss-sec-head > .ss-sec-title");
    expect(title).toContain("font-family: inherit");
    expect(title).toContain("font-size: var(--fs-body-sm)");
    expect(title).toContain("font-weight: var(--fw-semibold)");
    expect(title).toContain("color: hsl(var(--cairn-text-muted))");
    // 标题下面不再画横线（旧形制是「标题 + 分隔线」，现在是「标题 + 卡片」）。
    const head = block(refinement, ".sp-page .ss-sec-head");
    expect(head).toContain("border-bottom: 0");
    // 卡片：底色 + 圆角 14（--radius-pop 就是 14）+ 细边框。此前被剥成透明无框。
    const card = block(refinement, ".sp-page .ss-card");
    expect(card).toContain("border: 1px solid var(--hairline)");
    expect(card).toContain("border-radius: var(--radius-pop)");
    expect(card).toContain("background: hsl(var(--cairn-surface-card))");
    // 行与行之间用细分割线（不是每行一张卡）。
    expect(block(refinement, ".sp-page .ss-card > .cds-card-body > .ss-row + .ss-row")).toContain("border-top: 1px solid var(--hairline)");
    // 分区之间只靠间距分层，**不再画横线**（2026-12-02 业主第 7 条）。
    // 反向钉住：每张卡自己就有底色 + 圆角，边界已经说清了分组；
    // 再加一条线会把两张卡连成一条长条，反而看不出这是两块。
    // 注意与上一行区分：**卡片内部**的行间分割线要保留（那是同一个列表的条目分隔）。
    const betweenSections = block(refinement, ".sp-page .ss-content > .ss-sec + .ss-sec");
    expect(betweenSections).toContain("margin-top: 28px");
    expect(betweenSections).not.toContain("border-top");
  });

  it("表单标签稳定占一列，控件可收缩；窄内容列回落单列防止挤成碎字", () => {
    const row = block(refinement, ".sp-page .ss-row");
    // 2026-11-01 真机（进化页）：值列此前是 1.5fr（比文字列还宽）⇒ 徽章被推到天边，
    // 文字与值之间空出一大片。值列改为 auto（贴着内容走）。
    expect(row).toContain("grid-template-columns: minmax(150px, 1fr) auto");
    expect(row).not.toContain("1.5fr");
    expect(row).toContain("align-items: center");
    // 2026-11-02：60 → 52（与插件/记忆页的密度对齐）。
    expect(row).toContain("min-height: 52px");
    const ctl = block(refinement, ".sp-page .ss-row-ctl");
    expect(ctl).toContain("justify-content: flex-end");
    expect(ctl).toContain("width: auto");
    expect(ctl).not.toContain("width: 100%");
    expect(refinement).toMatch(/@container \(max-width: 560px\)[\s\S]*\.sp-page \.ss-row \{ grid-template-columns: minmax\(0, 1fr\)/);
    expect(refinement).toMatch(/@container \(max-width: 560px\)[\s\S]*\.sp-page \.ss-row-ctl \{ justify-content: flex-start/);
    expect(block(refinement, ".sp-page .pv-detail .ss-frow .ss-field")).toContain("min-width: 0");
    expect(refinement).toContain('.sp-page .pv-split { grid-template-columns: minmax(0, 1fr);');
  });

  it("计数小片：一格一个数，CJK 词不许折行（进化页真机）", () => {
    // 2026-12-05（阶段 4-5）：按新契约更新锚——计数小片与技术详情规则已从
    // settings-refinement.css 搬到 settings/evolve.css，并去掉 .sp-page 前缀。
    // 根因：settings-refinement.css 由 lazy 的 SettingsPanel import，进化页作为侧栏目的地
    // 在 fresh 启动时拿不到这份 CSS。断言强度不变（仍钉同几条声明），只是取料文件与选择器变了。
    expect(block(evolveCss, ".sp-chips")).toContain("flex-wrap: wrap");
    const chip = block(evolveCss, ".sp-chip");
    expect(chip).toContain("white-space: nowrap");
    expect(chip).toContain("display: inline-flex");
    // 新增：片与片、标签与值之间必须有间距（粘连回归的直接判据）。
    expect(block(evolveCss, ".sp-chips")).toContain("gap: 6px");
    expect(chip).toContain("gap: 6px");
    expect(evolveCss).toContain(".sp-tech > summary");
    expect(evolveCss).toContain(".sp-tech-body");
    // 新增：接线锚——样式必须由 EvolvePanel 自己 import，否则搬了也白搬。
    // 验证方式：删掉 EvolvePanel 里那行 import "./evolve.css"，本条必须变红。
    const evolvePanelSrc = readFileSync(new URL("../src/renderer/components/settings/EvolvePanel.tsx", import.meta.url), "utf8");
    expect(evolvePanelSrc).toContain('import "./evolve.css";');
    // 新增：折叠条统一形制必须在场（细 chevron + 摸掉 UA 三角），否则原生三角会回来。
    expect(uiCss).toContain(".ui-fold-summary");
    expect(block(uiCss, ".ui-fold-summary")).toContain("list-style: none");
    expect(uiCss).toContain(".ui-fold-summary::-webkit-details-marker { display: none; }");
    expect(uiCss).toContain("details[open] > .ui-fold-summary .ui-fold-chev { transform: rotate(90deg); }");
  });

  it("集成页返回链接左对齐（2026-12-05 阶段 4-7）：不靠 .ui-btn 的居中把它摆到行中间", () => {
    // 根因：.integrations 是 grid，Button 默认 stretch ⇒ 盒子整行宽（实测 720px），
    // .ui-btn 的 justify-content:center 于是把「← 服务器清单」顶到行中间。
    // 修后实测：盒宽 111px、left 384 = 容器 left 384、justify-self:start。
    const integrations = readFileSync(new URL("../src/renderer/components/settings/integrations.css", import.meta.url), "utf8");
    const back = block(integrations, ".integrations-back");
    expect(back).toContain("justify-self: start");
    expect(back).toContain("width: fit-content");
    // 不得反过来改按钮通用形制（那会连带所有按钮）。
    expect(block(uiCss, ".ui-btn")).toContain("justify-content: center");
  });

  it(".ss-opt 选中 = 品牌描边 + 淡底（2026-11-05 业主裁：点击后不要蓝框）；danger 档 = 危险色描边（不铺大红底）", () => {
    // 2026-12-03 业主第 5 条：权限四档统一成「中性实心底 + 主文字色」，不再用品牌描边区分。
    const on = styles.match(/\.ss-opt\.on \{[^}]*\}/) ?? [""];
    expect(on[0]).toContain("--bg-300");
    expect(on[0]).toContain("--text-000");
    expect(on[0]).not.toContain("accent-control");
    expect(styles).toContain(".ss-opt.danger .ss-opt-title");
    expect(styles).toMatch(/\.ss-opt\.danger \{[^}]*color-danger/);
  });

  it(".ss-empty 垂直居中、不摆统计卡（无背景/无统计节点）", () => {
    const e = block(styles, ".ss-empty");
    expect(e).toContain("align-items: center");
    expect(e).not.toContain("background: hsl(var(--bg-000))");
  });
});

// 2026-10-16（模型/通道页重做）：控件契约三件——Field（36px/8px/四态/自绘箭头）、
// Badge（已存 key 徽章）、StatusDot（联网搜索状态点）。判卷钉形态与 CSS 定值两面。
describe("2026-10-16：控件契约三件（Field / Badge / StatusDot）", () => {
  const tokens = readFileSync(new URL("../src/renderer/tokens.css", import.meta.url), "utf8");

  it("Field：宽度档 data-w + select 自绘箭头；CSS 定 36px / --radius-field / 禁用降透明", () => {
    const h = renderToStaticMarkup(
      <Field width="lg" select><select aria-label="x"><option>a</option></select></Field>,
    );
    expect(h).toContain('class="ss-field"');
    expect(h).toContain('data-w="lg"');
    expect(h).toContain('data-select="true"');
    const bare = renderToStaticMarkup(<Field><input aria-label="y" /></Field>);
    expect(bare).toContain('data-w="md"'); // 缺省档
    expect(bare).not.toContain("data-select");
    const f = block(styles, ".ss-field > input, .ss-field > select");
    expect(f).toContain("height: 36px");
    expect(f).toContain("border-radius: var(--radius-field)");
    expect(styles).toContain(".ss-field > input:disabled, .ss-field > select:disabled { opacity: 0.55; cursor: default; }");
    expect(styles).toContain(".ss-field[data-select] > select { appearance: none; padding-right: 32px; }");
    expect(styles).toContain('.ss-field[data-w="full"] { flex: 1 1 240px; width: 100%; max-width: 420px; }');
    // 控件行第二行容器（真机实测：密钥行三者相加 685px > 634px 必换行）——
    // 100% 基宽强制换行 + 行内 gap 8px，输入与按钮恒同行。
    const sub = block(styles, ".ss-ctl-sub");
    expect(sub).toContain("flex: 1 1 100%");
    expect(sub).toContain("gap: var(--space-sm)");
    // 8px 控件圆角走 token（唯一源在 tokens.css）
    expect(tokens).toMatch(/--radius-field:\s*calc\(0\.5rem \* var\(--size-scale\)\);/);
  });

  it("Badge：中性胶囊；给 onRemove 才出「×」（aria-label 由调用方给全）", () => {
    const withX = renderToStaticMarkup(<Badge onRemove={() => undefined} removeLabel="删除 glm 的 key">glm</Badge>);
    expect(withX).toContain("ss-badge");
    expect(withX).toContain('aria-label="删除 glm 的 key"');
    const plain = renderToStaticMarkup(<Badge>glm</Badge>);
    expect(plain).toContain("ss-badge neutral");
    expect(plain).not.toContain("<button");
  });

  it("StatusDot：三 tone（ok 绿 / warn 橙 / off 灰）走语义 token；纯装饰不朗读", () => {
    const dot = renderToStaticMarkup(<StatusDot tone="warn" />);
    expect(dot).toContain('data-tone="warn"');
    expect(dot).toContain('aria-hidden="true"');
    expect(styles).toMatch(/\.ss-dot\[data-tone="ok"\] \{ background: hsl\(var\(--success\)\); \}/);
    expect(styles).toMatch(/\.ss-dot\[data-tone="warn"\] \{ background: hsl\(var\(--color-risk\)\); \}/);
  });
});

describe("SettingsPage 分区说明（2026-10-21）", () => {
  it("desc 在位时渲染一行说明；缺省不摆空段落", () => {
    const withDesc = renderToStaticMarkup(<SettingsPage title="通用" desc="外观、文字与输入习惯。"><div /></SettingsPage>);
    expect(withDesc).toContain("外观、文字与输入习惯。");
    const without = renderToStaticMarkup(<SettingsPage title="通用"><div /></SettingsPage>);
    expect(without).not.toContain("ss-desc");
  });
});

describe("设置卡内主按钮的身份（2026-11-01 第 862 页）", () => {
  it("卡内不再另涂一套品牌珊瑚：primary 与全应用同一条 --btn-primary-* 令牌", () => {
    // 业主用色裁决：品牌珊瑚只出现在品牌标记本身；要强调用对比而不是色相。
    // 此前只有 `.ss-card` 里的 `mini-btn primary` 被改涂 accent-brand ⇒ 同一个语义控件
    // 两套长相，且设置页最响的一块是一枚珊瑚键（真机 06-settings-provider 截图）。
    expect(styles).not.toMatch(/\.ss-card \.mini-btn\.primary[^{]*\{[^}]*accent-brand/);
    expect(styles).not.toContain(".ss-card .mini-btn.primary");
    // 反向自证：全局那条确实读令牌（不是把两处一起删掉造成假绿）。
    expect(styles).toMatch(/\.mini-btn\.primary \{ background: var\(--btn-primary-bg\)/);
    // 卡内按钮的尺寸档仍在（本次只撤色相，不动 36px 这一档）。
    expect(block(styles, ".ss-card .mini-btn")).toContain("height: 36px");
  });
});

describe("分区标题与行标签不重复（第 892 页 · 让布局说话）", () => {
  /** 扫源码：同一 SettingsSection 里，行标签不许是分区标题的子串。
 *  ≥3 字才判：「关于与更新」分区里有一行就叫「更新」，那是短词的巧合包含，不是同词重复
 *  （变异自检：把行标签改成分区标题的 ≥3 字子串，本判卷会红）。 */
  const FILES = [
    "../src/renderer/components/settings-sections.tsx",
    "../src/renderer/components/settings/GeneralSection.tsx",
    "../src/renderer/components/settings/ShortcutsSection.tsx",
    "../src/renderer/components/settings/PermissionsSection.tsx",
    "../src/renderer/components/settings/NetworkSection.tsx",
    "../src/renderer/components/settings/UsageSection.tsx",
    "../src/renderer/components/settings/AboutSection.tsx",
    "../src/renderer/components/settings/ProviderSection.tsx",
  ];
  it("没有「分区标题 ⊃ 行标签」的同屏重复", () => {
    // 第 1075 页：标题与行标签都可能已收编成 {STR.x.y}——两种形状都解析回值再判。
    // 2026-12-03（评审 M1）：壳组件两代并存——`SettingsSection`（settings-ui 适配层）与
    // `Section`（ui 直用）。只认前者会让 About/Shortcuts 这类已迁移文件**静默退出**判据
    // （字面不存在 ⇒ 旧哨兵不报，总量守卫照样绿）。现在两种拼写都扫描、都算覆盖。
    // 第三种形状：title={表达式}（NetworkSection 拿工作区目录名当标题）——值运行时才定，算「扫到」但不参与同词判定。
    const sectionRe = new RegExp("<(?:SettingsSection|Section) title=(?:\"([^\"]{1,})\"|\\{STR\\.([A-Za-z0-9_.]+)\\}|\\{([^}]*)\\})([\\s\\S]*?)<\\/(?:SettingsSection|Section)>", "g");
    // 行壳两代都认；label 前允许有其他属性（有的是 key 先出现）。
    const rowRe = new RegExp("<(?:SettingsRow|Row)\\b[^>]*?\\blabel=" + SRC_VALUE, "gu");
    const shellRe = /<(?:SettingsSection|Section)\b|<(?:SettingsRow|Row)\b/;
    /** 形状例外：这些文件此刻确实没有分区标题/行标签可判——
     *  · UsageSection：只有 PageShell + 图表；
     *  · settings-sections.tsx：第 1066–1072 页拆分后只剩横幅与 re-export（正文在 settings/*.tsx）。
     *  保留在 FILES 里并加**反向哨兵**：哪天它们长出 Section/Row，这条会红，逼其进入解析判据；
     *  不许用「从名单删掉」的办法让它失明。 */
    const SHELL_FREE = new Set([
      "../src/renderer/components/settings/UsageSection.tsx",
      "../src/renderer/components/settings-sections.tsx",
    ]);
    const dups: string[] = [];
    const unparsed: string[] = [];
    for (const rel of FILES) {
      const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
      let seen = 0;
      for (const m of src.matchAll(sectionRe)) {
        seen += 1; // 解析到就算覆盖；动态标题（title={表达式}）没有静态值，不参与同词判定
        const title = resolveValue(m[1], m[2]);
        const body = m[4] ?? "";
        if (title === undefined) continue;
        for (const lm of body.matchAll(rowRe)) {
          const lab = resolveValue(lm[1], lm[2]);
          if (lab === undefined) continue;
          if (lab.length >= 3 && title.includes(lab)) dups.push(`${rel} :: ${title} ⊃ ${lab}`);
        }
      }
      // 逐文件哨兵（无条件）：FILES 里每个文件要么解析到 ≥1 个 section/row，
      // 要么在 SHELL_FREE 里且此刻确实没有壳。不能只把下限调低或删文件。
      const knownShellFree = SHELL_FREE.has(rel) && !shellRe.test(src);
      if (seen === 0 && !knownShellFree) unparsed.push(rel);
    }
    expect(dups, "同屏同词：\n" + dups.join("\n")).toEqual([]);
    expect(
      unparsed,
      "这些文件在 FILES 里却一个 section/row 都没解析到（判据被新形状绕过了；或 SHELL_FREE 登记已过期）：" + unparsed.join(" | "),
    ).toEqual([]);
  });
});

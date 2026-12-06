// 控件强调色与品牌色分离（2026-10-21 · Claude v3 token 复核）。
//
// Claude v3 的三枚 token 各有明确职责，混用就会把「控件态」读成「品牌态」：
//   --cds-fill-accent  = role-accent-450 (blue-450) → 焦点环 / 实心填充
//   （2026-11-05 业主裁：选中边框/勾选框改走品牌陶土，控件蓝只留键盘焦点）
//   --cds-text-accent  = role-accent-600 (blue-600) → 强调**文字**（链接、选中项文字）
//   --cds-fill-brand   = clay-emphasized (#c6613f)  → 品牌填充（主按钮）
//
// 因此本仓拆成两枚：
//   --accent-control      = blue-450  → 环 / 填充 / 边框
//   --accent-control-text = blue-600  → 文字（450 当文字在亮底只有约 5.4:1，600 有 14:1+）
//   --accent-brand        = 陶土橙     → 品牌（发送键、品牌图标；2026-10-28 起不再用于侧栏选中条）
//
// 判据钉的是**分工**（哪一枚用在哪），不是"存在即绿"：把控件蓝换回品牌橙必须红。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(fileURLToPath(new URL("../src/renderer/styles.css", import.meta.url)), "utf8");
const TOKENS = readFileSync(fileURLToPath(new URL("../src/renderer/tokens.css", import.meta.url)), "utf8");

describe("权限菜单条目（2026-11-02 真机）", () => {
  it("档位色点进入菜单后仍有尺寸（此前只有 .ctl 里定义，菜单里 0×0 把图标挤错位）", () => {
    const dot = CSS.slice(
      CSS.indexOf(".perm-item .mode-dot"),
      CSS.indexOf("}", CSS.indexOf(".perm-item .mode-dot")),
    );
    expect(dot).toContain("width: 7px");
    expect(dot).toContain("height: 7px");
    expect(dot).toContain("flex: none");
  });
});

/** 取一条规则体（选择器 → 规则文本）。 */
const block = (selector: string): string => {
  const i = CSS.indexOf(selector);
  expect(i, `未找到规则：${selector}`).toBeGreaterThan(-1);
  return CSS.slice(i, CSS.indexOf("}", i));
};

describe("控件强调色与品牌色分工（Claude v3）", () => {
  it("两枚控件 token 各自钉住 v3 实值（blue-450 / blue-600）", () => {
    expect(TOKENS).toContain("--accent-control: 212.8 67.7% 50.2%;");
    expect(TOKENS).toContain("--accent-control-text: 213.6 72.3% 33.9%;");
    // 品牌陶土橙仍在（主按钮/品牌图标）
    expect(TOKENS).toContain("--accent-brand: 15 63.1% 59.6%;");
  });

  it("焦点环三层：亮色用控件蓝，暗色用中性色（2026-12-01 业主裁「焦点环用中性色，不用强调色」）", () => {
    const rule = block(":focus-visible {");
    // 2026-12-01 变更：实环与外发光改读 --cairn-focus-ring（角色 token）。
    //   · 暗色：cairn-theme.css 的暗色块把它落成**中性色**（主文字色 60% / 30%）——
    //     业主裁「键盘焦点环用中性色（主文字色的低透明度描边），不用强调色，也不能去掉」。
    //   · 亮色：cairn-theme.css 的亮色块把它落回官方控件蓝（= 改动前行为，不动亮色）。
    //   焦点环**不能去掉**：三层结构（隔离层 + 实环 + 外发光）整体保留。
    expect(rule).toContain("hsl(var(--cairn-focus-ring) / var(--cairn-focus-ring-alpha))");
    // 2026-12-05 契约变更（阶段 2 bug 4，业主选方案 A）：外发光与 inset 隔离层整体去掉，
    // 焦点环只由 1px outline 承载（DESIGN.md §4.4）。这里把「有外发光」换成「无外发光 + 精确 1px」，
    // 断言更严不是更宽：由 1 条变 2 条，且 outline 那条是逐字精确匹配。
    expect(rule).toContain("outline: 1px solid hsl(var(--cairn-focus-ring) / var(--cairn-focus-ring-alpha)) !important");
    expect(rule).not.toContain("--cairn-focus-glow-alpha");
    // 焦点环不许用品牌陶土（强调色）：那是 logo / 发送按钮 / 开启自动模式图标三处的专用色。
    expect(rule).not.toContain("accent-brand");
  });

  it("选中态：不吃强调色，也不吃控件蓝（2026-12-01 规范「只用一个强调色，只出现在少数几处」）", () => {
    // 2026-11-05 业主裁「点击后不要蓝框」→ 当时改走品牌陶土。
    // 2026-12-01 规范再收一档：强调色只留三处（logo / 发送按钮底色 / 自动模式图标），
    // 选中态是**状态标记**，用中性档表态（--accent-brand 已被重定向到 gray-700）。
    // 所以这里判的是：选中态不写死品牌/控件蓝这两枚语义色，走的是被重定向的那一枚。
    // 2026-12-03 业主第 3 条：分段控件选中态改「实心底 + 主文字色」——
    // 仍然不吃两枚语义色，只是把「淡底 + 同色边」换成中性实心底（可一眼扫出选了谁）。
    const themeOpt = block(".theme-opt.on {");
    expect(themeOpt).toContain("--bg-300");
    expect(themeOpt).toContain("--text-000");
    expect(themeOpt).not.toContain("accent-control");
    expect(themeOpt).not.toContain("--cairn-accent");
    // 2026-12-03 业主第 5 条：权限选项卡也改成「中性实心底 + 主文字色」，四档统一。
    const ssOpt = block(".ss-opt.on {");
    expect(ssOpt).toContain("--bg-300");
    expect(ssOpt).toContain("--text-000");
    expect(ssOpt).not.toContain("accent-control");
    const chipRule = block(".chip.on {");
    expect(chipRule).toContain("accent-control");
    expect(chipRule).not.toContain("accent-brand");
  });

  it("所有分段控件的选中态用**同一配方**（2026-12-03 统一）", () => {
    // 统一前实测四种写法并存：bg-300 / bg-elevated / bg-000+边框+阴影 / 半透明叠色。
    // 同一件事（在一组里选一个）在四张页面上长成四种样子，读者每换一页就要重新学一次。
    // 契约：选中 = 实心底 --bg-300 + 主文字色 + 无边框。
    const rules = [
      ".theme-opt.on {",
      ".mini-btn.on, .mini-btn[aria-pressed=\"true\"] {",
      ".th-row button[aria-pressed=\"true\"] {",
      ".cp-th-chip[aria-pressed=\"true\"] {",
      ".diff-view-tabs button[aria-pressed=\"true\"] {",
      ".page-context-item[aria-pressed=\"true\"] {",
    ];
    // 用量页的配方在另一份样式表里，单独读（它不在 styles.css）。
    const usageCss = readFileSync(
      fileURLToPath(new URL("../src/renderer/components/settings/usage-dashboard.css", import.meta.url)),
      "utf8",
    );
    const usageBlock = usageCss.slice(usageCss.indexOf(".ud-range button[aria-pressed=\"true\"]"));
    expect(usageBlock.slice(0, usageBlock.indexOf("}")), "用量页分段控件缺 --bg-300").toContain("--bg-300");
    expect(usageBlock.slice(0, usageBlock.indexOf("}")), "用量页分段控件还在用叠色").not.toContain("/ 9%");
    for (const sel of rules) {
      const b = block(sel);
      expect(b, `${sel} 缺 --bg-300`).toContain("--bg-300");
      expect(b, `${sel} 缺 --text-000`).toContain("--text-000");
      // 不吃语义色（强调色只留少数几处）
      expect(b, `${sel} 用了强调色`).not.toContain("accent-brand");
      expect(b, `${sel} 用了控件蓝`).not.toContain("accent-control");
      // 不再靠卡片阴影表达「选中」
      expect(b, `${sel} 还在用阴影表选中`).not.toContain("--shadow-card");
    }
  });

  it("原生勾选框不吃控件蓝（2026-11-05）：点选后是品牌色方块，不是浏览器默认蓝", () => {
    // 2026-12-05 契约变更（业主 2026-12-04 选中态规则）：列表/单选/多选的「选中」= 深色实心
    // --text-000；橙色只留给布尔开关。仍是逐字精确匹配，只换取值来源。
    expect(CSS).toContain('input[type="checkbox"], input[type="radio"] { accent-color: hsl(var(--text-000)); }');
    const network = readFileSync(fileURLToPath(new URL("../src/renderer/components/settings/network-settings.css", import.meta.url)), "utf8");
    expect(network).toContain("accent-color: hsl(var(--accent-brand))");
    expect(network).not.toContain("accent-color: hsl(var(--accent-control))");
  });

  it("焦点环外发光分主题：亮 blue-100 不透明 / 暗 blue-600 60%（v3 --cds-focus-shadow 实测）", () => {
    // 真机亮色第③层 = #cde2fb 满不透明；暗色 = hsl(from #184f95 h s l / 60%)。
    // 暗色那层**不是** --bg-accent（blue-800 #032042）——按它推导会比蓝本暗一档。
    expect(TOKENS).toContain("--focus-ring-glow: 212.6 85.2% 89.4%;");
    expect(TOKENS).toContain("--focus-ring-glow-alpha: 100%;");
    const darkAt = TOKENS.indexOf('[data-theme="dark"] {');
    const darkBlock = TOKENS.slice(darkAt);
    expect(darkBlock).toContain("--focus-ring-glow: 213.6 72.3% 33.9%;");
    expect(darkBlock).toContain("--focus-ring-glow-alpha: 60%;");
  });

  it("强调文字分主题：亮色 blue-600、暗色 blue-300（v3 暗色 scope 用 role-accent-300）", () => {
    // v3 实测：亮色 `--cds-text-accent` = role-accent-600；暗色 scope 改成 role-accent-300。
    expect(TOKENS).toContain("--accent-control-text: 213.6 72.3% 33.9%;");
    const darkAt = TOKENS.indexOf('[data-theme="dark"] {');
    const darkBlock = TOKENS.slice(darkAt);
    // 判卷更正（第 881 页）：本条注释一直写着「暗色 blue-300」，字面却钉着 210 70.9% 51.6%
    // ——那是**亮档** role-accent-300 的值。官方 blue-300 = #6da7ec ≈ 210 65.5% 67.1%，
    // 也正是暗档 --role-accent-300 的值。原意不变（暗色用 blue-300），把字面修成它描述的档。
    expect(darkBlock).toContain("--accent-control-text: 210 65.5% 67.1%;");
    expect(darkBlock).toContain("--role-accent-300: 210 65.5% 67.1%;");
    // 反向自证：退回亮档值（51.6%）必须红
    expect(darkBlock).not.toContain("--accent-control-text: 210 70.9% 51.6%;");
  });

  it("强调文字（链接 / 选中项文字）用 blue-600 那一枚", () => {
    for (const sel of [".ap-index-line a {", ".ap-body-line a {"]) {
      const rule = block(sel);
      expect(rule, sel).toContain("accent-control-text");
      expect(rule, sel).not.toContain("accent-brand");
    }
  });

  it("菜单勾走中性深色（2026-12-06 业主裁 1.5-4，同 §4.5 选中态规则）", () => {
    // 勾说的是「当前选的是这一项」，不是风险等级——风险由色点与徽标说。
    const rule = block(".menu-item .check {");
    expect(rule).toContain("hsl(var(--text-000))");
    expect(rule).not.toContain("accent-control-text");
    expect(rule).not.toContain("accent-brand");
  });

  it("起手行悬停不走色相（第 872 页）：整行已用中性对比表态，图标不再变珊瑚", () => {
    const rule = block(".start:hover .start-icon, .start:focus-visible .start-icon {");
    expect(rule).not.toBe("");
    expect(rule).toContain("hsl(var(--text-000))");
    expect(rule).not.toContain("accent-brand");
    // 反向自证：同一条若改回色相，本判卷必须红（不是恒真断言）。
    expect(rule.replace("hsl(var(--text-000))", "hsl(var(--accent-brand))")).toContain("accent-brand");
  });

  it("品牌橙仍留在品牌位（主按钮发送键、品牌图标）", () => {
    // 2026-10-28 第 735 页：当前会话的 2px 橙条已撤（暗色下像警示轨）；品牌橙不再用于侧栏选中态。
    // 2026-12-01 规范：发送键的橙改走 --cairn-accent（= --clay，真橙）。
    // --accent-brand 已被重定向到中性 gray-700，它服务的是选中/开关这类状态标记，
    // 不再是「品牌橙」——发送键若写它，收敛后按钮会变灰，规范点名的第二处就丢了。
    expect(block(".send-btn {")).toContain("hsl(var(--cairn-accent))");
    // 2026-12-01 规范：首页 logo 搬到了 HomeStage（.home-stage-mark），
    // 它是规范点名的三处强调色位置之一（logo / 发送按钮底色 / 开启自动模式图标）。
    const homeStage = readFileSync(fileURLToPath(new URL("../src/renderer/components/home-stage.css", import.meta.url)), "utf8");
    expect(homeStage).toMatch(/\.home-stage-mark\s*{[^}]*color:\s*hsl\(var\(--cairn-accent\)\)/s);
    // 2026-12-06：「开启自动模式」按钮已删（并入常驻权限芯片），
    // 它那处强调色消费随之撤掉——强调色从三处收到两处，不是扩散。
    expect(homeStage).not.toMatch(/\[data-quick="auto"\]/);
    expect(CSS).not.toMatch(/\.session\.active::before\s*\{/);
  });
});

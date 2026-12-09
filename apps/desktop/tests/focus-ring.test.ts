// 焦点环口径（2026-10-20 Claude 实测三层结构；2026-10-21 再按 v3 token 把控件焦点从品牌橙拆出）。
// Claude v3 `--cds-focus-shadow` 用的是 `--cds-fill-accent` = blue-450，不是品牌陶土橙；
// 因此这里钉 `--accent-control`（blue-450），主按钮/品牌仍用 `--accent-brand`。
// 实现必须以 token 表达，零字面色值。
//
// 2026-10-20 更正：原单层 `outline: 2px solid` 改为 Claude 实测的 --cds-focus-shadow 三层
//   inset 0 0 0 1px <页面底>   ← 隔离层：把环与元素本体隔开
//   0 0 0 1px <实环>           ← 真正的"环"
//   0 0 6px 1px <外发光>       ← 暗底上也看得见
// 单层 outline 的缺陷：元素与环之间没有隔离层，深色元素上环会糊进本体。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const CSS = readFileSync(fileURLToPath(new URL("../src/renderer/styles.css", import.meta.url)), "utf8");
const THEME = readFileSync(fileURLToPath(new URL("../src/renderer/cairn-theme.css", import.meta.url)), "utf8");
const PLUGIN_CSS = readFileSync(fileURLToPath(new URL("../src/renderer/components/plugins/plugins.css", import.meta.url)), "utf8");
/** 取出全局 :focus-visible 规则体（到第一个 } 为止）。 */
function focusRule(): string {
  const m = /(?<![\w-]):focus-visible\s*\{([^}]*)\}/.exec(CSS);
  if (m === null) throw new Error("未找到全局 :focus-visible 规则");
  return m[1];
}

describe("焦点环（2026-12-01 改：中性色，不用强调色）", () => {
  it("三层 box-shadow：隔离层 + 实环 + 外发光（形制不变，只换色源）", () => {
    // 焦点环的三个 token 由规范主题层（cairn-theme.css）提供：
    // 暗色 = 中性色（主文字色的低透明度描边），亮色 = 官方控件蓝。
    // 三层结构不许被删（业主裁「不能去掉」）。
    expect(THEME).toContain("--cairn-focus-ring:");
    expect(THEME).toContain("--cairn-focus-ring-alpha:");
    expect(THEME).toContain("--cairn-focus-glow-alpha:");
    const rule = focusRule();
    // ① 2026-12-05 契约变更（bug 4 方案 A）：inset 隔离层已去掉 ——
    //    隔离改由 outline-offset 的 2px 间隙承担，不再需要阴影层。
    expect(rule).not.toMatch(/inset\s+0\s+0\s+0\s+1px/);
    expect(rule).toMatch(/outline-offset:\s*2px\s+!important/);
    // ② 实环：1px。2026-12-01 起读 --cairn-focus-ring（角色 token）——
    //    暗色落成中性色（主文字色的低透明度描边），亮色落回官方控件蓝。
    //    业主裁「焦点环用中性色，不用强调色，也不能去掉」⇒ 三层结构完整保留。
    // 2026-12-03：实环改由 outline 承载（组件自带的 box-shadow:none 会把它抹掉）。
    expect(rule).toMatch(/outline:\s*1px solid\s+hsl\(var\(--cairn-focus-ring\)\s*\/\s*var\(--cairn-focus-ring-alpha\)\)/);
    // ③ 2026-12-05 契约变更：外发光去掉（业主要求「无发光」）。
    expect(rule).not.toMatch(/0\s+0\s+6px\s+1px/);
    // 焦点环不许用品牌陶土（强调色）：那是 logo / 发送按钮 / 开启自动模式图标三处的专用色。
    expect(rule).not.toContain("accent-brand");
  });

  it("焦点环只由 outline 承载：规则体内不得再声明 box-shadow（2026-12-05 契约变更）", () => {
    // 原判据钉「三层顺序 inset 在前」。三层结构已按 bug 4 方案 A 收敛为单层 outline，
    // 顺序判据失去对象。换成等价强度的新不变量：本规则**完全不声明 box-shadow**
    // （既不画发光也不画隔离层，且不得清掉组件自己的 box-shadow）。
    const rule = focusRule();
    expect(rule).not.toMatch(/box-shadow\s*:/);
  });

  it("零字面色值：三层全部走 token（换主题自动跟随）", () => {
    const rule = focusRule();
    // 规则体内不应出现 hex / rgb() 字面量
    expect(rule).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(rule).not.toMatch(/rgba?\(/);
  });

  it("焦点环写在 outline 上且带 !important（组件的 outline:0 不得抹掉它）", () => {
    expect(focusRule()).toMatch(/outline:\s*1px solid\s+hsl\(var\(--cairn-focus-ring\)[^}]*!important/);
  });

  it("插件页不再叠第二层 outline：键盘焦点只有全局三层环", () => {
    expect(PLUGIN_CSS).not.toMatch(/\.plugins-workspace\s+:focus-visible\s*\{/);
  });

  it("浮层容器自身不画焦点环（2026-12-08：Radix 打开时焦点落在内容容器上）", () => {
    // 实测：打开「工具」菜单后 document.activeElement 就是 .pop-rd（role=menu），
    // 全局 1px+2px 环于是绕整块菜单画了一圈黑边。容器不是可聚焦目标——条目仍各自有环。
    expect(CSS).toMatch(/\[role="menu"\]:focus-visible[^{]*\{[^}]*outline:\s*none\s*!important/);
    expect(CSS).toContain('[role="dialog"]:focus-visible');
    expect(CSS).toContain('[role="listbox"]:focus-visible');
    // 必须排在全局环**之后**：focusRule() 取第一处 :focus-visible，前置会夺走它的取料面。
    expect(CSS.indexOf('[role="menu"]:focus-visible')).toBeGreaterThan(CSS.indexOf(":focus-visible {"));
  });

  it("焦点不改变控件轮廓：行仍是行、pill 仍是 pill、发送键仍是圆（2026-10-28 第 741 页；2026-11-20 ADR 0019 换钉）", () => {
    // 官方首屏真机对照 2026-11-19：侧栏头部行（side-new pill）随头部行下架，主行动作升为
    // 行族 New 行（radius-sm 的行形）——焦点环同样不许把行收成 4px。
    expect(CSS).toMatch(/\.app-rail-item:focus-visible[^{]*{[^}]*border-radius:\s*var\(--radius-sm\)/s);
    expect(CSS).toMatch(/\.empty-chip:focus-visible[^{]*{[^}]*border-radius:\s*var\(--radius-pill\)/s);
    expect(CSS).toMatch(/\.mp-trigger:focus-visible[^{]*{[^}]*border-radius:\s*var\(--radius-pill\)/s);
    expect(CSS).toMatch(/\.send-btn:focus-visible\s*{[^}]*border-radius:\s*50%/s);
  });
});

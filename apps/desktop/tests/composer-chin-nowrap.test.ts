// 底栏永不换行 + 收起优先级 + 控件标记单源（2026-12-06 · 第二批第 5 项 / 业主补做 3、4）。
//
// 三条独立断言，各自可证伪：
//   ① .row3 是 nowrap（改前是 wrap —— 第一批 1280+右面板实测发送键掉到第二行）
//   ② 收起顺序：文字截断 → 模型 → 项目；权限/发送/圆环/「+」永不收
//   ③ data-composer-control="permissions" 在渲染层只出现一次（此前内外各一份）
import { describe, expect, it } from "vitest";
import { readAppSurface, readRendererFile } from "./helpers/app-surface";

const css = readRendererFile("styles.css");
// 只判**声明**，不判注释（注释里写着「改前 flex-wrap: wrap」会误命中）。
const row3Block = css.slice(css.indexOf("\n.row3 {"), css.indexOf("\n.row3 {") + 400);
const row3 = row3Block.replace(/\/\*[\s\S]*?\*\//g, "");

describe("底栏永不换行", () => {
  it(".row3 声明 nowrap（不是 wrap）", () => {
    expect(row3).toContain("flex-wrap: nowrap");
    expect(row3).not.toContain("flex-wrap: wrap");
  });

  it("带文字的控件允许收缩截断，纯图标按钮不被 min-width:0 压没", () => {
    // 只给 .labeled 收缩：给全部会把纯图标按钮压成 0 宽（历史实测）。
    expect(css).toContain('.row3 .composer-control > button.labeled { min-width: 0; max-width: 100%; }');
  });
});

describe("底栏收起优先级", () => {
  it("容器查询在 composer-card 上，模型先收、项目后收", () => {
    expect(css).toContain(".composer-card { container-type: inline-size; container-name: cairncomposer; }");
    const modelAt = css.indexOf('@container cairncomposer (max-width: 520px)');
    const envAt = css.indexOf('@container cairncomposer (max-width: 430px)');
    expect(modelAt).toBeGreaterThan(-1);
    // 阈值更宽的先触发 ⇒ 模型先收、项目后收。
    expect(envAt).toBeGreaterThan(modelAt);
    expect(css).toContain('.row3 [data-composer-control="model"] .mp-name { display: none; }');
    expect(css).toContain('.row3 [data-composer-control="model"] .mp-ico { display: inline-flex; }');
    expect(css).toContain('.row3 [data-composer-control="environment"] button.labeled > span { display: none; }');
  });

  it("模型收起态有图标可认（触发钮原本没有前置图标）", () => {
    const picker = readRendererFile("components/ModelPicker.tsx");
    expect(picker).toContain('className="mp-ico"');
    expect(css).toContain(".mp-ico { display: none; }");
  });

  it("权限 / 发送 / 圆环 / 「+」永不收：flex 不缩，且没有任何收起规则命中它们", () => {
    for (const name of ["permissions", "usage", "send", "add"]) {
      expect(css).toContain(`.row3 [data-composer-control="${name}"]`);
      // 不许出现针对它们的 display:none 收起规则。
      expect(css).not.toContain(`.row3 [data-composer-control="${name}"] .mp-name`);
      expect(css).not.toMatch(new RegExp(`\\[data-composer-control="${name}"\\][^}]*\\{[^}]*display: none`));
    }
    expect(css).toMatch(/\.row3 \[data-composer-control="add"\] \{ flex: 0 0 auto; \}/);
  });
});

describe("控件标记单源", () => {
  it('data-composer-control="permissions" 渲染层只有一处（外层槽位）', () => {
    const surface = readAppSurface();
    // 槽位是**动态**打的（data-composer-control={name}），字面量不出现在源里。
    // 判据：全应用面里该属性的赋值点只有一处（槽位），芯片内层不许再打一份。
    // 只数 **JSX 赋值形**（={...}）；CSS 选择器里的 ="..." 是消费方，不算赋值。
    const assigns = surface.split("data-composer-control={").length - 1;
    expect(assigns, "只由 ComposerChin 槽位统一打；组件内再打一份会让探针数出两个控件").toBe(1);
    expect(surface).toContain("data-composer-control={name}");
    // 判赋值形，不判裸词（那条「只留外层」的注释里也写着这个词）。
    expect(readRendererFile("components/ComposerPermissionMenu.tsx")).not.toContain("data-composer-control=");
  });
});
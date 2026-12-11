// 演示模式标识判卷（2026-10-30 · 第 812 页）：
// 默认 provider=demo 时，标题栏常驻「演示模式」胶囊（点开模型设置）；页脚没有服务状态标签。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const surface = readAppSurface();

describe("演示模式标识", () => {
  // 2026-12-03 业主 E 条：右上角「● 演示模式」与输入框里的「演示」同时出现 = 同一件事说两遍。
  // 规范早已写明「模式只在输入框里出现一次」⇒ 顶栏胶囊下架，演示状态只由输入框的模型胶囊体现。
  it("标题栏不再画演示胶囊（演示只由输入框的模型胶囊体现）", () => {
    const toolbar = read("../src/renderer/panes/AppToolbar.tsx");
    expect(surface, "tb-demo 是旧的演示角标，已从全应用移除").not.toContain('className="tb-demo"');
    expect(surface, "demo === true 的旧判断不许留在任何组件里").not.toContain("demo === true");
    // 反向：字段仍收（谁是演示只有一处判据），文案仍在中英两版里给输入框胶囊用。
    expect(toolbar).toContain("demo?: boolean");
    expect(read("../src/renderer/strings.ts")).toContain("demoBanner: {");
    expect(read("../src/renderer/strings-en-US.ts")).toContain("demoBanner: {");
  });

  it("WorkbenchView 只在 kind === demo 时传 demo，页脚不重复显示服务状态", () => {
    const view = read("../src/renderer/panes/WorkbenchView.tsx");
    expect(view).toContain('demo: providerInfo?.kind === "demo"');
    // 2026-11-03：页脚账号菜单搬进全局轨底部（AccountMenu）；侧栏不再有服务状态/账号入口。
    // 2026-12-05：这两条否定断言改读面（旧类名/旧挂点在整个应用里都不许回来），不再绑 Sidebar.tsx。
    expect(surface, "provider-dot 已改名，旧类名不许留在面上").not.toContain('className="provider-dot"');
    expect(surface, "side-foot 旧挂点已删").not.toContain("side-foot");
    expect(read("../src/renderer/components/AccountMenu.tsx")).toContain("STR.footer.accountTip");
  });

  it("服务状态词族与侧栏死 prop 不许复活（第 1060 页）", () => {
    // 页脚服务状态行 2026-11-03 已删；Sidebar 却仍必填一个自己从不读的 providerOk，
    // STR.footer 还留着整族服务状态词（零消费）。清掉之后用这条钉住「不许复活」。
    const sidebar = read("../src/renderer/components/Sidebar.tsx");
    // providerOk 现读仍活在 state/workbench.ts 与 panes/WorkbenchView.tsx（是**数据键**，不是侧栏角标），
    // 所以侧栏那份要单文件查，而「侧栏不再自己画角标」这层意思由上面 provider-dot 那条读面负责。
    expect(sidebar).not.toContain("providerOk");
    const strings = read("../src/renderer/strings.ts");
    const at = strings.indexOf("footer: {");
    const footer = strings.slice(at, strings.indexOf("},", at));
    expect(footer).not.toMatch(/providerOk|providerBad|providerUnknown|providerShort|providerDemo/);
    // 正对照：绿不是把整块 footer 或演示文案删空换来的。
    expect(footer).toContain("accountTip");
    expect(strings).toContain('chip: "演示模式"');
  });
});

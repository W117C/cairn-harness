// 第 1144 页：工作区显示名单源；ADR 0019 项目卡落地后，工具栏继续复用 activeProjectLabel，
// 首页项目卡则消费真实 ProjectRecord 并在组件内按同一规则回落 basename。
import { describe, expect, it } from "vitest";
import { readAppSurface, readRendererFile } from "./helpers/app-surface";

const src = readAppSurface();

describe("工作区显示名单源", () => {
  it("工具栏与项目卡共用真实工作区数据，名称回落规则不漂移", () => {
    expect(src).toContain("const activeProjectLabel = useMemo(() => activeWorkspace === null ? null");
    // 2026-12-01 规范：首页卡片下架 ⇒ 项目清单改由 composer 的环境下拉消费
    // （environmentProjects = 全部项目；recentEnvironmentProjects = 最近环境，排在最上面）。
    expect(src).toContain("environmentProjects={projects}");
    expect(src).toContain("recentEnvironmentProjects={recentEnvironmentProjects}");
    expect(src).toContain("activeEnvironmentPath={activeWorkspace}");
    // 名称回落规则（显示名为空时取路径尾段）在两处都要在：
    //   · composer 的环境下拉（最近环境组 + 全部项目组，各一处）
    //   · 项目弹层（p.* 变量名）
    // 2026-12-06：选择器抽成 ProjectPicker，回落规则收成**一个 nameOf**、两处调用（最近组 + 项目组）。
    // 判据从「字面量出现两次」升级为「单一实现 + 两个调用点」——更强，且不会因搬家空过。
    const picker = readRendererFile("components/ProjectPicker.tsx");
    expect(picker).toContain('p.name || p.path.slice(p.path.lastIndexOf("/") + 1)');
    expect(picker).toContain("recent.map((p) => row(p, \"recent-\" + p.id))");
    expect(picker).toContain("others.map((p) => row(p, p.id))");
    expect(src).toContain('p.name || p.path.slice(p.path.lastIndexOf("/") + 1)');
  });
});

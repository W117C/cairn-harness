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
    const composerSrc = readRendererFile("components/Composer.tsx");
    const envFallback = 'project.name || project.path.slice(project.path.lastIndexOf("/") + 1)';
    expect(composerSrc.split(envFallback).length - 1, "环境下拉两处（最近组 + 项目组）都要有名称回落").toBe(2);
    expect(src).toContain('p.name || p.path.slice(p.path.lastIndexOf("/") + 1)');
  });
});

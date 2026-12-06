// 扳手已移除（2026-12-06 · 第二批第 2 项）。
//
// 本文件原本测「开发工具弹层」的结构与行为。业主裁定移除扳手后，那两个组件已删——
// 但**不删用例**：改写成反向判卷，钉住「不许回来」，用例数不减。
// 搬走的三样各有归宿，这里逐一钉它们确实在新位置：
//   · 任务模式分段 + 权限芯片 → 权限弹层（ComposerPermissionMenu）
//   · 工作树 → 顶栏项目下拉的 footer（ProjectPicker）
//   · 文件夹引用 → 只在「+」菜单
import { describe, expect, it } from "vitest";
import { readAppSurface, readRendererFile } from "./helpers/app-surface";

describe("扳手移除后不许回来", () => {
  it("底栏不再有 tools 槽，两个扳手组件也不在产品面里", () => {
    // 钉底栏控制元组的具体形状，而不是裸 ["tools"（别的文件也有这个词）。
    expect(readAppSurface()).not.toContain('["tools", (');
    expect(readAppSurface()).not.toContain("ComposerDeveloperToolsMenu");
    const surface = readAppSurface();
    expect(surface).not.toContain("<ComposerDeveloperToolsMenu");
    expect(surface).not.toContain("<ComposerDeveloperTools ");
    expect(surface).not.toContain('data-composer-developer-tools="true"');
  });

  it("搬走的三样都在新位置（不是删掉了功能）", () => {
    // 任务模式分段 + 权限四档 → 权限弹层
    const perm = readRendererFile("components/ComposerPermissionMenu.tsx");
    expect(perm).toContain("<SurfaceModeControl");
    expect(perm).toContain("<PermissionMenu");
    // 工作树 → 顶栏项目下拉的 footer
    const view = readRendererFile("panes/WorkbenchView.tsx");
    expect(view).toContain("worktreeFooter");
    expect(view).toContain("<ComposerWorktreeControl");
    const picker = readRendererFile("components/ProjectPicker.tsx");
    expect(picker).toContain("{props.footer}");
    // 文件夹引用 → 只在「+」菜单（产品面里 addDirectory 通道只剩这一处入口）
    const attach = readRendererFile("components/ComposerAttachMenu.tsx");
    expect(attach).toContain("props.onAddDirectory(dir)");
  });
});
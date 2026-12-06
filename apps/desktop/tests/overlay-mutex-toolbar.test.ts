// 浮层互斥带（2026-12-06 验收小修 1）：toolbar 带必须与 composer 带互斥。
//
// 真因：项目下拉（顶栏，WorkbenchView 自持 projectMenuOpen）与模型弹层（Composer 浮层槽）
// 各持一份开合真相、互不知情——实测点开模型后顶栏项目下拉还留着。
// 修法：第二批新增的两个顶栏层（项目下拉 / 工作树子菜单）进同一个互斥槽判定。
import { describe, expect, it } from "vitest";
import { layersExclusive, nextOverlay, type OverlayLayer } from "../src/renderer/overlay-mutex";

describe("顶栏带与 composer 带互斥", () => {
  it("项目下拉与模型弹层互斥（图里同开的那一对）", () => {
    expect(layersExclusive("project", "model")).toBe(true);
    expect(layersExclusive("model", "project")).toBe(true);
  });
  it("工作树子菜单与模型/权限/+ 互斥，且与项目下拉互斥", () => {
    expect(layersExclusive("worktree", "model")).toBe(true);
    expect(layersExclusive("worktree", "perm")).toBe(true);
    expect(layersExclusive("worktree", "attach")).toBe(true);
    expect(layersExclusive("worktree", "project")).toBe(true);
  });
  it("开新关旧：nextOverlay 换层返回新层", () => {
    expect(nextOverlay("project", "model")).toBe("model");
    expect(nextOverlay("model", "project")).toBe("project");
    expect(nextOverlay("model", "model")).toBe("none");
  });
  it("同层不算互斥（再点同钮是关闭语义，走 nextOverlay 的同层分支）", () => {
    expect(layersExclusive("project", "project")).toBe(false);
  });
  // 槽位类型须包含新层名——编译期就钉住（删掉类型成员这里会红）。
  it("OverlayLayer 含 project", () => {
    const layers: OverlayLayer[] = ["none", "project", "worktree", "model"];
    expect(layers).toContain("project");
  });
});

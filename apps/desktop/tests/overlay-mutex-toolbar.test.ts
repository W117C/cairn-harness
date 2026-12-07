// 浮层互斥带（2026-12-06 验收小修 1）：toolbar 带必须与 composer 带互斥。
//
// 真因：项目下拉（顶栏，WorkbenchView 自持 projectMenuOpen）与模型弹层（Composer 浮层槽）
// 各持一份开合真相、互不知情——实测点开模型后顶栏项目下拉还留着。
// 修法：第二批新增的两个顶栏层（项目下拉 / 工作树子菜单）进同一个互斥槽判定。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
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

// ── 2026-12-07 业主抓到「点右上角工具，为什么跳两个窗口」──────────────────
// 根因有两层，都不是互斥表漏成员：
//  ① WorkbenchView 用 openComposerMenu("attach") 想让 Composer 让路，但那个信号
//     的语义是**开** attach 层（Composer.tsx: sig.kind === "attach" → setMenu("attach")），
//     于是点一次工具 = 工具菜单 + 「+」菜单同屏。信号只能开层，没有「关」的参数，
//     缺的是一条真正的关闭通道。
//  ② Radix DropdownMenu.Root 默认 modal=true，开着的菜单会吞掉外部点击
//     （实测点「＋」/模型芯片完全无反应）。
// 真机探针 scripts/probe-tools-mutex.mjs 用真实点击序列逐对验：6/6 互斥 + Esc/外点仍可关。

/** 剥掉行注释与块注释——断言只看代码，注释里引用的历史写法不该让它红。 */
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
describe("工具菜单与其它浮层互斥（业主 2026-12-07 抓到「跳两个窗口」）", () => {
  const wv = readFileSync(new URL("../src/renderer/panes/WorkbenchView.tsx", import.meta.url), "utf8");
  const tools = readFileSync(new URL("../src/renderer/components/WorkbenchTools.tsx", import.meta.url), "utf8");
  const slot = readFileSync(new URL("../src/renderer/composer-overlays.ts", import.meta.url), "utf8");

  it("① 开工具菜单走真正的关闭通道，不得再用 openComposerMenu 当关闭用", () => {
    // 回归点：openComposerMenu("attach") 是**开**层，不是关。
    // 先剥注释再断言——源码里留着解释这次回归的注释，扫进去会假红（实测踩过）。
    const applyTools = stripComments(
      wv.slice(wv.indexOf("const applyToolsOpen"), wv.indexOf("const applyToolsOpen") + 600),
    );
    expect(applyTools).toContain("dismissComposerLayers()");
    expect(applyTools).not.toContain('openComposerMenu("attach")');
  });

  it("② 关闭通道真的存在且被槽订阅（缺了它 dismissComposerLayers 是空操作）", () => {
    expect(slot).toContain("export function dismissComposerLayers()");
    expect(slot).toContain("export function onComposerLayersDismiss");
    // 槽必须订阅并落到 setLayer("none")——否则调用了也没反应
    expect(slot).toMatch(/onComposerLayersDismiss\(\(\) => \{ setLayer\("none"\); \}\)/);
  });

  it("③ 项目下拉与工具菜单同属 toolbar 带：开一个另一个也让路", () => {
    expect(wv).toContain("const applyProjectOpen");
    const applyProject = wv.slice(wv.indexOf("const applyProjectOpen"), wv.indexOf("const applyProjectOpen") + 400);
    expect(applyProject).toContain("setToolsOpen(false)");
    expect(applyProject).toContain("dismissComposerLayers()");
    // toggle 走的是它，不是裸 applyToolbarLayer
    expect(wv).toContain("onToggleProjectMenu: () => { applyProjectOpen(toolbarLayer !== \"project\"); }");
  });

  it("④ 工具菜单不得是 Radix modal（modal 会吞掉外部点击）", () => {
    // 剥注释后断言——2026-12-07 实测：这条正则 `[^>]*` 会跨过注释里的 `>` 匹配到下一处，
    // 删掉 modal={false} 后**仍然绿**（假判卷）。只认 Root 那一个开标签内的属性。
    const rootTag = stripComments(tools).match(/<DropdownMenu\.Root\b[^>]*>/);
    expect(rootTag, "找不到 DropdownMenu.Root 开标签").not.toBeNull();
    expect(rootTag![0]).toContain("modal={false}");
  });
});

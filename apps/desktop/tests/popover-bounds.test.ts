// 弹层横向夹取的单源与接线（2026-12-06 · 1.5-1）。
//
// 事故形状：夹取逻辑原本私有在 ModelPicker 里，权限弹层用裸 Popover + CSS left:0，
// 右面板打开时被 .main（overflow-x: clip）裁掉。实测 1100 溢出 84.5px、900 溢出 98px。
// 本判卷钉两件事：① 夹取算法本身对；② 两个消费方都真的用了同一份实现。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { POPOVER_GUTTER, fitAnchoredFixedPopover, popoverLeft, popoverWidth } from "../src/renderer/components/popover-bounds";
import { readAppSurface } from "./helpers/app-surface";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("夹取算法", () => {
  it("容器够宽：与触发器左对齐", () => {
    expect(popoverLeft(100, 800, 280)).toBe(100);
  });

  it("右侧放不下：向左让位，右沿留一个气沟", () => {
    // 触发器 564.5、容器 677（1280+右面板实测）：564.5+280 超出 ⇒ 贴右气沟
    expect(popoverLeft(564.5, 677, 280)).toBe(677 - POPOVER_GUTTER - 280);
  });

  it("触发器贴左：不小于气沟", () => {
    expect(popoverLeft(0, 800, 280)).toBe(POPOVER_GUTTER);
    expect(popoverLeft(-50, 800, 280)).toBe(POPOVER_GUTTER);
  });

  it("任何触发器位置都不会让右沿越过容器（气沟内）", () => {
    for (const container of [220, 280, 320, 400, 677, 1024]) {
      const width = popoverWidth(280, container);
      for (const trigger of [-20, 0, 50, 120, 300, 564, 900, 1400]) {
        const left = popoverLeft(trigger, container, width);
        expect(left + width).toBeLessThanOrEqual(Math.max(container - POPOVER_GUTTER, POPOVER_GUTTER + width));
        expect(left).toBeGreaterThanOrEqual(POPOVER_GUTTER);
      }
    }
  });

  it("容器比期望宽度还窄：同步收宽，算左沿与渲染宽是同一把尺", () => {
    expect(popoverWidth(280, 1000)).toBe(280);
    expect(popoverWidth(280, 200)).toBe(200 - POPOVER_GUTTER * 2);
    expect(popoverWidth(280, 10)).toBe(0);
  });
});

describe("单源与接线", () => {
  it("裁剪祖先判据只有一份实现（读全应用面，不读单文件）", () => {
    const surface = readAppSurface();
    expect((surface.match(/getComputedStyle\(el\)\.overflowX/g) ?? []).length).toBe(1);
    expect(read("../src/renderer/components/popover-bounds.ts")).toContain("getComputedStyle(el).overflowX");
  });

  it("ModelPicker 用共享夹取，不再自持一份", () => {
    const picker = read("../src/renderer/components/ModelPicker.tsx");
    expect(picker).toContain('from "./popover-bounds"');
    expect(picker).toContain("clippingBounds(box.current)");
    expect(readAppSurface()).not.toContain("function menuBounds(");
  });

  it("权限弹层真的接了夹取（不是只有方案里写了）", () => {
    const chip = read("../src/renderer/components/ComposerPermissionMenu.tsx");
    expect(chip).toContain('from "./popover-bounds"');
    expect(chip).toContain("fitPopover(chipRef.current, PERM_POPOVER_WIDTH)");
    // 算出来的 left/width 必须真的落到弹层 style 上，否则算了白算。
    expect(chip).toContain("left: fit.left, width: fit.width");
    expect(readAppSurface()).not.toContain("style={{ minWidth: 280 }}");
  });

  it("窗口尺寸变化时重算（右面板开合会改主列宽）", () => {
    const chip = read("../src/renderer/components/ComposerPermissionMenu.tsx");
    expect(chip).toContain('window.addEventListener("resize", update)');
    expect(chip).toContain('window.removeEventListener("resize", update)');
  });

  it("fitAnchoredFixedPopover：贴近触发按钮（首页向上、顶栏向下、横向夹取且不落底）", () => {
    const up = fitAnchoredFixedPopover({ left: 380, top: 560, bottom: 590 }, { width: 1280, height: 800 });
    expect(up.down).toBe(false);
    expect(up.top).toBeNull();
    expect(up.bottom).toBe(800 - 560 + 6);
    expect(up.left).toBe(380);

    const down = fitAnchoredFixedPopover({ left: 110, top: 8, bottom: 34 }, { width: 1280, height: 800 });
    expect(down.down).toBe(true);
    expect(down.top).toBe(40);
    expect(down.bottom).toBeNull();
    expect(down.left).toBe(110);

    const clamped = fitAnchoredFixedPopover({ left: 320, top: 500, bottom: 530 }, { width: 360, height: 700 });
    expect(clamped.left + clamped.width).toBeLessThanOrEqual(360 - POPOVER_GUTTER);
    expect(readAppSurface()).toContain("fitAnchoredFixedPopover(");
  });
});
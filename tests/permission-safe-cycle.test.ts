// 权限档安全循环（2026-12-06 业主裁定：⌘⇧A）。
//
// 两条不变量：
//   ① 循环**永不含完全允许**——那一档只能从下拉里显式选，不该被一个快捷键碰到；
//   ② 顺序取 DEFAULT_PERMISSION_MODES，不另抄一份（加一档时这里不会漏）。
// 反证：把实现换成 nextPermissionMode（含完全允许的那版），第 1、2 条会红。
import { describe, expect, it } from "vitest";
import {
  DEFAULT_PERMISSION_MODES,
  PERMISSION_MODES,
  nextPermissionMode,
  nextSafePermissionMode,
  type PermissionMode,
} from "../src/permissions/modes";

describe("nextSafePermissionMode", () => {
  it("三档成环：只读 → 需要审批 → 自动模式 → 只读", () => {
    expect(nextSafePermissionMode("read-only")).toBe("default");
    expect(nextSafePermissionMode("default")).toBe("auto");
    expect(nextSafePermissionMode("auto")).toBe("read-only");
  });

  it("从任何档位出发，走满一圈都碰不到完全允许", () => {
    for (const start of PERMISSION_MODES) {
      let cur: PermissionMode = start;
      for (let i = 0; i < 8; i += 1) {
        cur = nextSafePermissionMode(cur);
        expect(cur).not.toBe("full-access");
      }
    }
  });

  it("表外值（旧 guided / 完全允许）从最严的一档起跳，方向只会更严", () => {
    expect(nextSafePermissionMode("guided")).toBe("read-only");
    expect(nextSafePermissionMode("full-access")).toBe("read-only");
  });

  it("顺序就是 DEFAULT_PERMISSION_MODES 的顺序（没有第二份抄本）", () => {
    for (const [i, m] of DEFAULT_PERMISSION_MODES.entries()) {
      expect(nextSafePermissionMode(m)).toBe(DEFAULT_PERMISSION_MODES[(i + 1) % DEFAULT_PERMISSION_MODES.length]);
    }
  });

  it("与含完全允许的旧循环确实是两件事（旧循环仍在，供下拉之外的历史调用）", () => {
    expect(nextPermissionMode("auto")).toBe("full-access");
    expect(nextSafePermissionMode("auto")).toBe("read-only");
  });
});
// ⌘⇧A 权限档安全循环的接线（2026-12-06 业主裁定）。
//
// 为什么用 A 而不是 P：⌘⇧P 早被「方案窗格」占着（pane-shortcuts.ts），
// 上一版方案只查了 app-commands.ts 就说「未占用」——那是漏查。
// 本判卷同时钉住「不抢别人的键」与「一个键一个语义」。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PANE_SHORTCUTS } from "../src/renderer/pane-shortcuts";
import { SHORTCUT_GROUPS } from "../src/renderer/shortcuts";
import { readAppSurface } from "./helpers/app-surface";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("⌘⇧A 安全循环", () => {
  it("KeyA 分支存在，且走与命令面板同一个动作", () => {
    const cmds = read("../src/renderer/state/app-commands.ts");
    expect(cmds).toContain('case "KeyA":');
    expect(cmds).toContain("h.cyclePermission();");
    // 一个键一个语义：快捷键与面板条目调的是同一个 palette action。
    expect(cmds).toContain('cyclePermission: () => { handlePaletteAction("cycle-perm"); }');
  });

  it("命令面板「切换权限档」改走安全循环，且比的是生效档", () => {
    const surface = readAppSurface();
    expect(surface).toContain("permissionGuard.cycle(nextSafePermissionMode(effectiveMode));");
    expect(surface).not.toContain("permissionGuard.cycle(nextPermissionMode(mode));");
  });

  it("不抢方案窗格的 ⌘⇧P（它仍是 plan）", () => {
    const plan = PANE_SHORTCUTS.find((s) => s.kind === "plan");
    expect(plan?.keys).toBe("⌘⇧P");
    expect(plan?.code).toBe("KeyP");
    // 窗格键表里不许出现 KeyA —— 那会造成同一组合两个动作。
    expect(PANE_SHORTCUTS.some((s) => s.code === "KeyA")).toBe(false);
  });

  it("速查表登记了 ⌘⇧A，说明里写明不含完全允许的那三档", () => {
    const rows = SHORTCUT_GROUPS.flatMap((g) => g.rows);
    const row = rows.find((r) => r.keys === "⌘⇧A");
    expect(row).toBeTruthy();
    expect(row?.what).toContain("只读");
    expect(row?.what).toContain("需要审批");
    expect(row?.what).toContain("自动模式");
    expect(row?.what).not.toContain("完全允许");
  });
});
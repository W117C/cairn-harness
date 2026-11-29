// F2 重命名当前会话（2026-10-18）：桌面肌肉记忆；输入框聚焦时不劫持；快捷键表同步。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";
import { STR } from "../src/renderer/strings";

const app = readAppSurface();
const shortcuts = readFileSync(fileURLToPath(new URL("../src/renderer/shortcuts.ts", import.meta.url)), "utf8");

describe("F2 重命名", () => {
  it("裸 F2 在非输入框里触发重命名；输入框里让路；主页给回执（2026-10-18）", () => {
    expect(app).toContain('if (e.key === "F2" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {');
    expect(app).toContain("const renamed = h.startRename();");
    expect(app).toContain("if (!renamed && h.activeId === null) toast(STR.shortcut.renameNeedsSession);");
    // 2026-10-20：改名状态**绑定到发起时那条会话**（{id, text}）——
    // 提交时用绑定的 id，不用 activeId（否则切过会话会把 B 改名成 A 的标题）。
    expect(app).toContain("setBarRenaming({ id: sid, text: findSessionByRef(sessions, sid, activeWorkspaceRef.current ?? undefined)?.title ?? sid });");
    // 有会话才 return true；主页 return false（快捷键层据此给回执，不再静默吞键）。
    expect(app).toContain("if (sid === null) return false;");
    expect(app).toContain("return true;");
  });

  it("非聊天目的地不建立隐藏改名态，也不误报没有会话", () => {
    const workbench = readFileSync(fileURLToPath(new URL("../src/renderer/state/workbench.ts", import.meta.url)), "utf8");
    expect(workbench).toContain("if (destination !== \"chat\") return false;");
    expect(workbench).toContain("}, [destination, sessions]);");
    expect(app).not.toContain("if (!h.startRename()) toast(STR.shortcut.renameNeedsSession);");
  });

  it("hotkeysRef 两处都接 startRename；速查表有 F2 行", () => {
    expect(app.match(/startRename: startBarRename/g)?.length).toBe(2);
    // 收编后（第 1065 页）：F2 行文案走 STR 单源——源里钉接线，值在 STR 锚定（口径不变）。
    expect(shortcuts).toContain('{ keys: "F2", what: STR.shortcutTable.rename }');
    expect(STR.shortcutTable.rename).toBe("重命名当前会话（点工具栏会话名亦可）");
  });
});

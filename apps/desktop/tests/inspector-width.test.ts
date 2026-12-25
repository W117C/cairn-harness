import { inspectorOverlays, inspectorWidth } from "../src/renderer/inspector-pref";
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const app = readAppSurface();

describe("检查器宽度持久化", () => {
  it("启动读 key，旧宽度有效，新宽度最多 650", () => {
    expect(app).toContain('window.localStorage.getItem("cairn.inspector.width")');
    for (const width of [320, 360, 420, 512, 650]) expect(inspectorWidth(1440, width)).toBe(width);
    for (const invalid of [0, 319, 651, NaN, Infinity]) expect(inspectorWidth(1440, invalid)).toBe(475);
    expect(app).toContain("defaultSize={inspectorDefault}");
  });

  it("开合状态：用户显式 ⌘⌥I 时记 1/0；有恢复窗格或上次是开则启动不收起", () => {
    expect(app).toContain('window.localStorage.getItem("cairn.inspector.open.v1") === "1"');
    expect(app).toContain("initialInspectorOpen({");
    expect(app).toContain("prefSet: inspectorPrefSet,");
    expect(app).toContain("paneCount: paneTabs.length,");
    expect(app).toContain("setInspectorCollapsed(false);");
    expect(app).toContain("setInspectorCollapsed(true);");
    expect(app).toContain('window.localStorage.setItem("cairn.inspector.open.v1", "1");');
    expect(app).toContain('window.localStorage.setItem("cairn.inspector.open.v1", "0");');
  });

  it("首次进入会话不改变明确偏好，活动与工具视图分别恢复", () => {
    expect(app).not.toContain("inspectorAutoOpened");
    expect(app).not.toContain("INSPECTOR_AUTO_OPEN_MIN");
    expect(app).toContain('localStorage.getItem("cairn.inspector.view")');
    expect(app).toContain('localStorage.setItem("cairn.inspector.view", activity ? "activity" : "tools")');
    expect(app).toContain('data-panes-open={showPanes ? "true" : undefined}');
  });

  it("默认宽度跟随窗口，覆盖模式也考虑实际可用宽度", () => {
    expect([880, 1200, 1440, 1600, 1920, 2100].map(w => inspectorWidth(w, 0))).toEqual([360, 396, 475, 528, 634, 650]);
    expect(inspectorOverlays(1160, 1160)).toBe(true);
    expect(inspectorOverlays(1161, 873)).toBe(false);
    expect(inspectorOverlays(1440, 872)).toBe(true);
  });

  it("只保存分隔条交互结束后的有效宽度，不记窗口缩放与临时覆盖", () => {
    expect(app).toContain("if (meta.isUserInteraction) rememberWidth(layout.inspector)");
    expect(app).toContain("if (overlay || px < 320 || px > 650) return;");
    expect(app).toContain('window.localStorage.setItem("cairn.inspector.width", String(px));');
  });
});

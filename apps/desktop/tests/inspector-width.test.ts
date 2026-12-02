
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const app = readAppSurface();

describe("检查器宽度持久化", () => {
  it("启动读 key，340–460 外回 340（2026-12-02 业主：加宽到 340）", () => {
    expect(app).toContain('window.localStorage.getItem("cairn.inspector.width")');
    expect(app).toContain("return Number.isFinite(n) && n >= 340 && n <= 460 ? Math.round(n) : 340;");
    expect(app).toContain("defaultSize={inspectorDefault}");
  });

  it("开合状态：用户显式 ⌘⌥B 时记 1/0；有恢复窗格或上次是开则启动不收起", () => {
    expect(app).toContain('window.localStorage.getItem("cairn.inspector.open.v1") === "1"');
    expect(app).toContain("initialInspectorOpen({");
    expect(app).toContain("prefSet: inspectorPrefSet,");
    expect(app).toContain("paneCount: paneTabs.length,");
    expect(app).toContain("setInspectorCollapsed(false);");
    expect(app).toContain("setInspectorCollapsed(true);");
    expect(app).toContain('window.localStorage.setItem("cairn.inspector.open.v1", "1");');
    expect(app).toContain('window.localStorage.setItem("cairn.inspector.open.v1", "0");');
  });

  it("首屏自动展开读**实时**偏好，不是启动快照（先关检查器再开第一个会话不会被掰开）", () => {
    expect(app).toContain("const inspectorPrefSetRef = useRef(inspectorPrefSet);");
    expect(app).toContain("inspectorPrefSetRef.current = true;");
    const anchor = app.indexOf("// 超宽屏首次进入会话");
    expect(anchor).toBeGreaterThan(-1);
    const auto = app.slice(anchor, anchor + 900);
    expect(auto).toContain("if (inspectorPrefSetRef.current) return;");
    expect(auto).toContain("if (focusModeRef.current) return;");
    expect(auto).not.toContain("if (inspectorPrefSet) return;");
  });

  it("resize 后防抖写回；收起（<340）不写", () => {
    expect(app).toContain('if (px < 340 || px > 460) return;');
    expect(app).toContain("inspectorSaveTimer.current = window.setTimeout(() => {");
    expect(app).toContain('window.localStorage.setItem("cairn.inspector.width", String(px));');
    expect(app).toContain("}, 300);");
  });
});

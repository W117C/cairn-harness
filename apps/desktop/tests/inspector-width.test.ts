
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const app = readAppSurface();

describe("检查器宽度持久化", () => {
  it("启动读比例键 cairn.inspector.ratio 并兼容迁移旧像素键，最小 340px / 默认 36%", () => {
    expect(app).toContain("migrateInspectorWidthToRatio(");
    expect(app).toContain("window.localStorage.getItem(INSPECTOR_RATIO_KEY)");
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

  it("右栏默认关闭、仅手动开：显式偏好由开关写入，不再有超宽屏自动展开（有改动只高亮顶栏）", () => {
    expect(app).toContain("const inspectorPrefSetRef = useRef(inspectorPrefSet);");
    expect(app).toContain("inspectorPrefSetRef.current = true;");
    expect(app).not.toContain("INSPECTOR_AUTO_OPEN_MIN");
    expect(app).not.toContain("// 超宽屏首次进入会话");
    expect(app).toContain("useChangesHighlight");
    expect(app).toContain("changesHighlight");
  });

  it("resize 后防抖写回比例值；收起（<340）不写", () => {
    expect(app).toContain("if (px < 340) return;");
    expect(app).toContain("inspectorSaveTimer.current = window.setTimeout(() => {");
    expect(app).toContain("persistInspectorRatio(px / winW);");
    expect(app).toContain("}, 300);");
  });
});

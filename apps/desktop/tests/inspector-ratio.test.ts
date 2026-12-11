import { describe, expect, it } from "vitest";
import {
  clampInspectorRatio,
  INSPECTOR_MIN_PX,
  INSPECTOR_RATIO_DEFAULT,
  INSPECTOR_RATIO_MAX,
  INSPECTOR_RATIO_MIN,
  inspectorPxForWidth,
  migrateInspectorWidthToRatio,
} from "../src/renderer/derived/inspector-ratio";

describe("inspector-ratio（右栏比例制与迁移）", () => {
  it("clampInspectorRatio 夹取到 [0.28, 0.55]，非法值回退 0.36", () => {
    expect(clampInspectorRatio(0.36)).toBe(INSPECTOR_RATIO_DEFAULT);
    expect(clampInspectorRatio(0.1)).toBe(INSPECTOR_RATIO_MIN);
    expect(clampInspectorRatio(0.9)).toBe(INSPECTOR_RATIO_MAX);
    expect(clampInspectorRatio(Number.NaN)).toBe(INSPECTOR_RATIO_DEFAULT);
    expect(clampInspectorRatio(-0.5)).toBe(INSPECTOR_RATIO_DEFAULT);
  });

  it("inspectorPxForWidth 按窗口宽计算像素并尊重 340 下限与 55% 上限；窄窗归 0", () => {
    expect(inspectorPxForWidth(0.36, 1280)).toBe(461);
    expect(inspectorPxForWidth(0.28, 1000)).toBe(INSPECTOR_MIN_PX);
    expect(inspectorPxForWidth(0.55, 1280)).toBe(704);
    expect(inspectorPxForWidth(0.36, 600)).toBe(0);
  });

  it("migrateInspectorWidthToRatio 支持旧像素键一次性迁移，新键存在时不覆盖", () => {
    expect(migrateInspectorWidthToRatio("0.42", "360", 1280)).toEqual({
      ratio: 0.42,
      migratedFromLegacy: false,
    });
    expect(migrateInspectorWidthToRatio(null, "448", 1280)).toEqual({
      ratio: 0.35,
      migratedFromLegacy: true,
    });
    expect(migrateInspectorWidthToRatio(null, null, 1280)).toEqual({
      ratio: INSPECTOR_RATIO_DEFAULT,
      migratedFromLegacy: false,
    });
  });
});

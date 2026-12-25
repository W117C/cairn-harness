import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";
import { productKind } from "../src/renderer/derived/work-surface";

describe("已有项目诊断留在会话面", () => {
  it("不支持的项目投影为 unsupported", () => {
    expect(productKind({ verdict: "unsupported", runKind: null }, false)).toBe("unsupported");
    expect(productKind({ verdict: "needs-info", runKind: null }, false)).toBe("unsupported");
  });

  it("会话进行中仍渲染导入诊断卡", () => {
    const surface = readAppSurface();
    expect(surface).toContain("<ImportDiagnosisCard");
    expect(surface).toContain("workDiagnosis?.summary");
  });

  it("打开已有文件夹后切到该项目", () => {
    const surface = readAppSurface();
    expect(surface).toContain("setActiveWorkspace(record.path)");
  });
});

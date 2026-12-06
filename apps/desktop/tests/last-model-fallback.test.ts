// 新任务模型回落链（2026-12-06 · 第二批第 4-c 项）。
//
// 业主要的优先级：显式默认 > 上次使用 > 未选模型。
// 改前只有「显式默认 ?? 未选」两级——会话里换过模型，开新任务又回缺省，得每次重选。
import { describe, expect, it } from "vitest";
import { newTaskModel } from "../src/renderer/state/last-model";
import { readAppSurface } from "./helpers/app-surface";

describe("newTaskModel 优先级", () => {
  it("显式默认在场 ⇒ 用它，上次使用不许盖过它", () => {
    expect(newTaskModel("glm-glm-4.6", "custom-cn:hy4flash-free")).toBe("glm-glm-4.6");
  });

  it("显式默认缺席（undefined / null / 空串）⇒ 回落上次使用", () => {
    expect(newTaskModel(undefined, "custom-cn:hy4flash-free")).toBe("custom-cn:hy4flash-free");
    expect(newTaskModel(null, "custom-cn:hy4flash-free")).toBe("custom-cn:hy4flash-free");
    expect(newTaskModel("", "custom-cn:hy4flash-free")).toBe("custom-cn:hy4flash-free");
  });

  it("两者都没有 ⇒ 未选模型（null，不假造一个）", () => {
    expect(newTaskModel(undefined, null)).toBeNull();
    expect(newTaskModel("", null)).toBeNull();
  });
});

describe("接线", () => {
  it("pickerValue 走这条链，不再直接 ?? providerInfo.modelId", () => {
    const s = readAppSurface();
    expect(s).toContain("newTaskModel(providerInfo?.modelId, readLastModel())");
    expect(s).not.toContain("chosen : (providerInfo?.modelId ?? null)");
  });

  it("两条选择路径都记上次使用（会话内换模型也算）", () => {
    const s = readAppSurface();
    // noteLastModel 在 activeId 分支**之前**调用 ⇒ 会话/首页两条路径都覆盖。
    const at = s.indexOf("noteLastModel(input.registryId);");
    const branch = s.indexOf("if (input.activeId !== null) {");
    expect(at).toBeGreaterThan(-1);
    expect(branch).toBeGreaterThan(at);
  });

  it("上次使用存 localStorage，不写 settings（使用痕迹 ≠ 用户声明的缺省）", () => {
    const s = readAppSurface();
    expect(s).toContain('const KEY = "cairn.lastModel"');
    expect(s).not.toContain("setSettings({ model: readLastModel");
  });
});
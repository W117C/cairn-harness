// 模型名解析单源（2026-12-06 · 第二批第 4 项）。
//
// 根因：settings.model 存的可能是 **wire 名**（cn:hy4flash-free），
// 而注册表条目的 registryId 是 provider-wire（custom-cn:hy4flash-free）。
// 只按 registryId 查 ⇒ 落空 ⇒ 不只是名字不对，选中态/思考档/上下文窗口全丢。
// 注意 `cn:` 不是供应商前缀，是上游模型名自带的，不能剥。
import { describe, expect, it } from "vitest";
import { resolveModelOption, shortModelName, type ModelOption } from "../src/renderer/components/model-picker-shared";
import { readAppSurface, readRendererFile } from "./helpers/app-surface";

const opts: readonly ModelOption[] = [
  { registryId: "custom-cn:hy4flash-free", label: "cn:hy4flash-free", provider: "custom", tier: "fast", ctxWindow: 128_000 },
  { registryId: "glm-glm-4.6", label: "glm-4.6", provider: "glm", tier: "smart", ctxWindow: 200_000 },
] as unknown as readonly ModelOption[];

describe("resolveModelOption", () => {
  it("按 registryId 命中（原有路径不许退化）", () => {
    expect(resolveModelOption("glm-glm-4.6", opts)?.label).toBe("glm-4.6");
  });

  it("存 wire 名时也命中同一条目（这是本轮修的根因）", () => {
    const hit = resolveModelOption("cn:hy4flash-free", opts);
    expect(hit?.registryId).toBe("custom-cn:hy4flash-free");
    // 窗口/档位随之回来——落空时这些全丢。
    expect(hit?.ctxWindow).toBe(128_000);
  });

  it("不剥 cn: —— 它是上游模型名的一部分，不是供应商前缀", () => {
    expect(resolveModelOption("hy4flash-free", opts)).toBeNull();
    expect(shortModelName("cn:hy4flash-free", opts)).toBe("cn:hy4flash-free");
  });

  it("映射不上返回 null；芯片显示原名（不假报、不静默吞）", () => {
    expect(resolveModelOption("ghost-model", opts)).toBeNull();
    expect(shortModelName("ghost-model", opts)).toBe("ghost-model");
  });

  it("null 仍是演示通道，不走解析", () => {
    expect(resolveModelOption(null, opts)).toBeNull();
  });
});

describe("芯片与面板同读这一份解析", () => {
  it("ModelPicker 不再自己按 registryId 找选中项", () => {
    const src = readRendererFile("components/ModelPicker.tsx");
    expect(src).toContain("resolveModelOption(props.value, options)");
    // 全应用面都不许再自己按 registryId 找选中项（否则又是一份解析）。
    expect(readAppSurface()).not.toContain("options.find((o) => o.registryId === props.value)");
  });

  it("映射不上时带 data-model-unmapped 与悬停说明", () => {
    const src = readRendererFile("components/ModelPicker.tsx");
    expect(src).toContain("data-model-unmapped=");
    expect(src).toContain("strings.modelPicker.unmappedHint");
  });
});
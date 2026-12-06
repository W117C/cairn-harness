// 模型弹层单页形制（2026-12-06 · 第二批第 4-b 项）。
//
// 业主要的：模型列表（当前项打勾）+ 思考强度分段（关/低/中/高/超高/最强）+ 底部「管理模型」，
// 一屏看全。改前思考档要再钻一层（pane === "effort"）才看得到。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelMenu } from "../src/renderer/components/ModelMenu";
import type { ModelOption } from "../src/renderer/components/model-picker-shared";
import { STR } from "../src/renderer/strings";

const opts = [
  { registryId: "custom-cn:hy4flash-free", label: "cn:hy4flash-free", provider: "custom", tier: "fast", ctxWindow: 128_000,
    thinkingLevels: ["off", "low", "medium", "high", "xhigh", "max"], thinkingDefault: "off" },
] as unknown as readonly ModelOption[];

const base = { options: opts, value: "custom-cn:hy4flash-free", onPick: () => undefined, onClose: () => undefined };

describe("模型弹层单页", () => {
  it("模型面里同时有：列表 + 思考分段 + 管理模型（不必钻取）", () => {
    const html = renderToStaticMarkup(
      <ModelMenu {...base} thinkingSupported thinking="off" onThinkingChange={() => undefined} onOpenSettings={() => undefined} />,
    );
    expect(html).toContain("mp-models");
    expect(html).toContain("mp-effort-seg");
    expect(html).toContain("mp-manage-foot");
    expect(html).toContain(STR.modelPicker.manage);
    // 六档齐（关/低/中/高/超高/最强）。
    for (const label of [STR.modelPicker.thinkOff, STR.modelPicker.thinkLow, STR.modelPicker.thinkMedium,
      STR.modelPicker.thinkHigh, STR.modelPicker.thinkXhigh, STR.modelPicker.thinkMax]) {
      expect(html).toContain(label);
    }
  });

  it("当前项打勾；存 wire 名时也打得着（解析单源的下游）", () => {
    const byRegistry = renderToStaticMarkup(<ModelMenu {...base} />);
    expect(byRegistry).toContain('aria-selected="true"');
    // 存的是 wire 名 —— 改前这里一个勾都打不上。
    const byWire = renderToStaticMarkup(<ModelMenu {...base} value="cn:hy4flash-free" />);
    expect(byWire).toContain('aria-selected="true"');
    expect(byWire).toContain('class="check"');
  });

  it("模型未声明思考能力 ⇒ 不摆分段（不谎称可调）", () => {
    const html = renderToStaticMarkup(<ModelMenu {...base} />);
    expect(html).not.toContain("mp-effort-seg");
    // 管理入口与列表不受影响。
    expect(html).toContain("mp-manage-foot");
  });
});
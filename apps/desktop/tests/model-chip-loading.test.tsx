// 首页启动装载：先显占位、不先显「未选模型」（2026-12-06 验收小修 4）。
//
// 根因：providerInfo 首帧为 null → pickerValue 回落链给 null → 芯片显 demo「未选模型」；
// 等 getProviderInfo 回来才变真实模型。自定义供应商用户每次启动都会闪一下错误结论。
// 修法：catalog 导出 providerInfoLoaded；未装载完时芯片显「读取中…」中性占位。
// 写盘逻辑不动（applyPatch 的盘上原文写回保持原样）。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelPicker } from "../src/renderer/components/ModelPicker";
import { readFileSync } from "node:fs";

const infos = [{ kind: "cn", provider: "本地测试供应商", model: "hy4-flash-free", modelId: "cn-hy4-flash-free",
  models: [{ id: "cn-hy4-flash-free", model: "hy4-flash-free", provider: "cn", tier: "standard", ctxWindow: 128000,
    capability: { thinking: { supported: true, values: ["off"], default: "off" }, attachments: {}, vision: false } }],
  keyConfigured: true, providers: [] }] as never;

type ChipOver = Partial<Parameters<typeof ModelPicker>[0]>;
const chip = (over: ChipOver) =>
  renderToStaticMarkup(<ModelPicker infos={infos} value={null} onChange={() => undefined} {...over} />);

describe("装载中 / 装载完成两态", () => {
  it("装载中（loading）：显「读取中…」，不显「未选模型」", () => {
    const html = chip({ loading: true });
    expect(html).toContain("读取中…");
    expect(html).not.toContain("未选模型");
  });
  it("装载完成且无模型：按规则显「未选模型」", () => {
    const html = chip({ loading: false });
    expect(html).toContain("未选模型");
    expect(html).not.toContain("读取中…");
  });
  it("未传 loading（旧消费者）：保持原行为（显未选模型）", () => {
    expect(chip({})).toContain("未选模型");
  });
  it("catalog 导出 providerInfoLoaded 且失败也算已装载（不卡在占位）", () => {
    const src = readFileSync(new URL("../src/renderer/state/use-provider-catalog.ts", import.meta.url), "utf8");
    expect(src).toContain("providerInfoLoaded");
    expect(src).toContain("setProviderInfoLoaded(true)");
    // 成功与失败两条路径都置 true（失败是结论:之后按规则显示，不无限占位）
    expect(src.match(/setProviderInfoLoaded\(true\)/g)?.length).toBeGreaterThanOrEqual(2);
  });
});

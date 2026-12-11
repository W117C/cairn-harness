// 模型弹层：思考强度标题 + 中文档位不截断 + 整行模型项（2026-12-06 验收小修 2）。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelMenu } from "../src/renderer/components/ModelMenu";
import { STR } from "../src/renderer/strings";

const opts = [
  { registryId: "cn-hy4-flash-free", label: "hy4-flash-free", provider: "cn", tier: "standard", ctxWindow: 128_000,
    thinkingLevels: ["off", "low", "medium", "high", "xhigh", "max"], thinkingDefault: "off" },
] as never;
const base = { options: opts, value: "cn-hy4-flash-free", onPick: () => undefined, onClose: () => undefined } as unknown as Parameters<typeof ModelMenu>[0];

describe("思考强度分段", () => {
  it("有标题行「思考强度」", () => {
    const html = renderToStaticMarkup(<ModelMenu {...base} thinkingSupported thinking="off" onThinkingChange={() => undefined} />);
    expect(html).toContain("mp-effort-title");
    expect(html).toContain(STR.modelPicker.effortLabel);
  });
  it("档位是中文 关/低/中/高/超高/最强（不再是 off/low/medium…）", () => {
    const html = renderToStaticMarkup(<ModelMenu {...base} thinkingSupported thinking="off" onThinkingChange={() => undefined} />);
    for (const w of ["关", "低", "中", "高", "超高", "最强"]) expect(html).toContain(`>${w}<`);
    expect(html).not.toContain(">medium<");
    expect(html).not.toContain(">xhigh<");
  });
  it("未声明支持时不摆分段", () => {
    const html = renderToStaticMarkup(<ModelMenu {...base} />);
    expect(html).not.toContain("mp-effort-seg");
  });
});

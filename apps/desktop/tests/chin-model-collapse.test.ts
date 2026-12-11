// 底栏模型芯片两级收起（2026-12-06 验收小修 3）。
//
// 改前：容器 ≤520px 一刀切把模型名藏掉、只剩图标——880+面板开时底栏约 508px、
// 内容只占约 300px，右侧空着两百多像素却把名字收了，是阈值定错了。
// 现在：① ≤520px 只藏 effort 尾段，模型名先用 min-width:0 + 省略号收缩（保 ~8 字）；
//       ② ≤380px（长名+附件真撑满）才藏名退图标。权限/发送/+ 恒不收（既有规则不动）。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");

describe("模型芯片收起分级", () => {
  it("520px 档只藏 effort 尾段，不藏模型名", () => {
    const at = css.indexOf("@container cairncomposer (max-width: 520px)");
    expect(at).toBeGreaterThan(-1);
    const block = css.slice(at, css.indexOf('}', css.indexOf('}', at) + 1) + 1);
    expect(block).toContain('.mp-effort { display: none; }');
    expect(block).not.toContain('.mp-name { display: none; }');
  });
  it("380px 档才藏模型名、显图标", () => {
    const at = css.indexOf("@container cairncomposer (max-width: 380px)");
    expect(at).toBeGreaterThan(-1);
    const block = css.slice(at, css.indexOf('}', css.indexOf('}', css.indexOf('}', at) + 1) + 1) + 1);
    expect(block).toContain('.mp-name { display: none; }');
    expect(block).toContain('.mp-ico { display: inline-flex; }');
  });
  it("模型名先省略号收缩且保底约 8 字", () => {
    expect(css).toContain("min-width: 8ch; flex: 0 1 auto;");
    expect(css).toContain("text-overflow: ellipsis");
  });
  it("权限/发送/+ 仍恒不收", () => {
    expect(css).toContain('.row3 [data-composer-control="permissions"]');
    expect(css).toContain('.row3 [data-composer-control="send"]');
    expect(css).toContain('.row3 [data-composer-control="add"]');
  });
});

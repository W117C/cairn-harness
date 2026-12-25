import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkProductBar } from "../src/renderer/components/WorkProductBar";

const actions = {
  onPreview: () => undefined,
  onPick: () => undefined,
  onTryRun: () => undefined,
  onReveal: () => undefined,
  onAccept: () => undefined,
  onRevise: () => undefined,
};

describe("作品条", () => {
  it("文件夹不能预览时，不把诊断失败显示成这一轮的结果", () => {
    const html = renderToStaticMarkup(
      <WorkProductBar
        kind="unsupported"
        summary="这个文件夹里没有可预览的网页入口"
        hint="把做好的网页放进这个文件夹（入口叫 index.html），或从模板新建一个项目。"
        showAccept
        {...actions}
      />,
    );
    expect(html).toContain("这一轮已经做完，请先看作品");
    expect(html).not.toContain("这个项目当前做不到完整预览");
    expect(html).not.toContain("这个文件夹里没有可预览的网页入口");
    expect(html).toContain("在 Finder 中显示");
    expect(html).not.toContain("导出");
    expect(html).toContain("我看过了，没问题");
  });

  it("网页作品仍给出查看和点选", () => {
    const html = renderToStaticMarkup(
      <WorkProductBar
        kind="webpage"
        summary="零依赖静态网页（入口 index.html）"
        showAccept
        {...actions}
      />,
    );
    expect(html).toContain("网页作品");
    expect(html).toContain("查看作品");
    expect(html).toContain("点选修改");
    expect(html).toContain("在 Finder 中显示");
    expect(html).not.toContain("导出");
  });
});

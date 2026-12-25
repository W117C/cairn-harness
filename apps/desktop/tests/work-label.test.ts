import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { workspaceLabel } from "../src/renderer/sessions-view";
import { STR } from "../src/renderer/strings";

describe("默认作品目录标签", () => {
  it("默认作品目录显示为我的作品", () => {
    expect(workspaceLabel("/Users/demo/CairnWorks/temp-workspaces/ws-abc")).toBe(STR.sidebar.myWorks);
    expect(workspaceLabel("/Users/demo/Library/Application Support/Cairn/temp-workspaces/ws-abc")).toBe(STR.sidebar.myWorks);
  });

  it("普通项目仍显示文件夹名", () => {
    expect(workspaceLabel("/Users/demo/CairnProjects/intro")).toBe("intro");
  });

  it("首页默认保存位置文案", () => {
    expect(STR.empty.startFromScratch).toBe("保存在这台 Mac");
    expect(STR.empty.greetingAsk).toBe("说出你想做的东西");
    expect(STR.quickStarts.everyday).toContain("做一页介绍自己的网页");
  });

  it("首页默认问候与建议走普通人主路径", () => {
    const view = readFileSync(fileURLToPath(new URL("../src/renderer/panes/WorkbenchView.tsx", import.meta.url)), "utf8");
    expect(view).toContain("greeting={STR.empty.greetingAsk}");
    expect(view).toContain("items={STR.quickStarts.everyday}");
  });
});

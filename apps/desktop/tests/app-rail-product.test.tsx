import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRail, moreDestinations } from "../src/renderer/components/AppRail";

describe("产品导航", () => {
  it("Bot 是一级入口，插件/记忆/定时任务在更多", () => {
    expect(moreDestinations("code")).toEqual(["plugins", "memory", "automation"]);
    expect(moreDestinations("cairn")).toEqual(["plugins", "memory", "automation"]);
  });

  it("全局栏露出智能体，不把插件放在一级", () => {
    const html = renderToStaticMarkup(
      <AppRail destination="bots" onOpen={() => undefined} mode="cairn" />,
    );
    expect(html).toContain("智能体");
    expect(html).toContain("更多");
    expect(html).not.toMatch(/app-rail-item[^>]*>[\s\S]*插件/);
  });

  it("更多里能打开进化", () => {
    const rail = readFileSync(fileURLToPath(new URL("../src/renderer/components/AppRail.tsx", import.meta.url)), "utf8");
    const view = readFileSync(fileURLToPath(new URL("../src/renderer/panes/WorkbenchView.tsx", import.meta.url)), "utf8");
    expect(rail).toContain("进化");
    expect(view).toContain('setSettingsSection("evolve")');
  });
});

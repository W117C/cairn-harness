// v1.0.0 首启向导：三步、DeepSeek 默认模型、完成落盘 onboarded、Bots 入口下架。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readAppSurface } from "./helpers/app-surface";
import { AppRail, moreDestinations } from "../src/renderer/components/AppRail";
import { Onboarding, onboardingSettings } from "../src/renderer/components/Onboarding";

describe("首启向导", () => {
  it("欢迎页说明数据留在本机，并提供开始按钮", () => {
    const html = renderToStaticMarkup(<Onboarding onComplete={async () => undefined} />);
    expect(html).toContain("欢迎使用 Cairn");
    expect(html).toContain("只保存在这台 Mac 上");
    expect(html).toContain("开始设置");
    expect(html).toContain("第 1 步 / 共 3 步");
  });

  it("收尾写入 DeepSeek + deepseek-flash + 所选权限档 + onboarded", () => {
    expect(onboardingSettings("default")).toEqual({
      provider: "deepseek",
      model: "deepseek-flash",
      mode: "default",
      onboarded: true,
    });
    expect(onboardingSettings("read-only").mode).toBe("read-only");
    expect(onboardingSettings("auto").mode).toBe("auto");
  });

  it("接线：主界面按 onboarded 弹向导，且向导真的走密钥保存与连接测试", () => {
    const surface = readAppSurface();
    expect(surface).toContain("onboarded === false");
    expect(surface).toContain("<Onboarding");
    expect(surface).toContain("providerKeySet");
    expect(surface).toContain("providerCheck");
    expect(surface).toContain('provider: "deepseek"');
    expect(surface).toContain('model: "deepseek-flash"');
  });
});

describe("Bots 入口下架", () => {
  it("全局栏的更多菜单不再列 Bots（两种模式）", () => {
    expect(moreDestinations("code")).toEqual(["memory", "automation"]);
    expect(moreDestinations("cairn")).toEqual(["plugins", "memory", "automation"]);
  });

  it("AppRail 渲染带「全局功能」导航且不露出智能体入口", () => {
    const html = renderToStaticMarkup(
      <AppRail destination="plugins" onOpen={() => undefined} mode="code" />,
    );
    expect(html).toContain('aria-label="全局功能"');
    expect(html).not.toContain("智能体");
  });
});

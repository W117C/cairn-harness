// v1.0.0 首启向导：三步、DeepSeek 默认模型、完成落盘 onboarded。产品化后 Bot 是一级入口。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readAppSurface } from "./helpers/app-surface";
import { AppRail, moreDestinations } from "../src/renderer/components/AppRail";
import { Onboarding, onboardingKeyStepReady, onboardingSettings } from "../src/renderer/components/Onboarding";

describe("首启向导", () => {
  it("欢迎页说明数据留在本机及模型服务传输，并提供开始按钮", () => {
    const html = renderToStaticMarkup(<Onboarding onComplete={async () => undefined} />);
    expect(html).toContain("欢迎使用 Cairn");
    expect(html).toContain("只保存在这台电脑上");
    expect(html).toContain("对话内容和你让 Cairn 读取的代码会发送给你配置的模型服务");
    expect(html).not.toContain("不会上传");
    expect(html).toContain("开始设置");
    expect(html).toContain("第 1 步 / 共 3 步");
  });

  it("首次保存密钥说明不再要求写入系统钥匙串", async () => {
    const { STR } = await import("../src/renderer/strings");
    expect(STR.onboarding.keyLead).toContain("保存在这台电脑上");
    expect(STR.onboarding.keyLead).not.toContain("钥匙串");
    expect(STR.settingsPanel.keyStored).not.toContain("钥匙串");
  });

  it("未保存密钥时仍可跳过密钥步骤，向导不卡在第二步", () => {
    expect(onboardingKeyStepReady(false, false)).toBe(false);
    expect(onboardingKeyStepReady(true, false)).toBe(true);
    expect(onboardingKeyStepReady(false, true)).toBe(true);
    const surface = readAppSurface();
    expect(surface).toContain("稍后再填");
    expect(surface).toContain("onboardingKeyStepReady");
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
    expect(surface).toContain('ONBOARDING_PROVIDER = "deepseek"');
    expect(surface).toContain('ONBOARDING_MODEL = "deepseek-flash"');
  });
});

describe("Bots 一级入口", () => {
  it("插件、记忆、定时任务在更多里（两种模式）", () => {
    expect(moreDestinations("code")).toEqual(["plugins", "memory", "automation"]);
    expect(moreDestinations("cairn")).toEqual(["plugins", "memory", "automation"]);
  });

  it("AppRail 渲染带「全局功能」导航且露出智能体入口", () => {
    const html = renderToStaticMarkup(
      <AppRail destination="bots" onOpen={() => undefined} mode="code" />,
    );
    expect(html).toContain('aria-label="全局功能"');
    expect(html).toContain("智能体");
  });
});

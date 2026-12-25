import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readAppSurface } from "./helpers/app-surface";
import { BotCreateForm } from "../src/renderer/components/bots/BotCreateForm";

describe("Bot 创建", () => {
  it("表单能创建能力与工具不同的 Bot", () => {
    const html = renderToStaticMarkup(<BotCreateForm kind="bot" bots={[]} onClose={() => undefined} onCreated={() => undefined} />);
    expect(html).toContain('role="dialog"');
    expect(html).toContain("创建智能体");
    expect(html).toContain("可用工具");
    expect(html).toContain("模型");
    expect(html).not.toContain("团队名称");
    expect(html).toContain("所有项目");
    expect(html).toContain("创建定时任务");
    expect(html).toContain("分配给同伴");
  });

  it("创建团队独立显示负责人选择，不混入工具配置", () => {
    const html = renderToStaticMarkup(<BotCreateForm kind="team" bots={[]} onClose={() => undefined} onCreated={() => undefined} />);
    expect(html).toContain("创建团队");
    expect(html).toContain("团队名称");
    expect(html).toContain("负责人");
    expect(html).not.toContain("可用工具");
  });

  it("渲染层调用 upsertBot 与 upsertTeam", () => {
    const surface = readAppSurface();
    expect(surface).toContain("upsertBot(");
    expect(surface).toContain("upsertTeam(");
    expect(surface).toMatch(/upsertBot\(\{[^}]*handle: (?:mentionHandle|botHandleFromName)\(/);
    expect(surface).toContain("botHandleFromName(");
    expect(surface).toMatch(/upsertBot\(\{[^}]*allowedProjects: \["\*"\]/);
  });
});

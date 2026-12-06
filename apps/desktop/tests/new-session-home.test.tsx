import "./helpers/dom-host-install";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NewSessionHome } from "../src/renderer/components/NewSessionHome";
import { setLocale } from "../src/renderer/state/locale";
import { readAppSurface, readAppShell } from "./helpers/app-surface";
import type { ElementNode } from "./helpers/dom-host";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

beforeEach(() => { setLocale("en-US"); });
afterEach(() => { setLocale("zh-CN"); });

const props = {
  surfaceMode: "code" as const,
  greeting: "What should the Agent do today?",
} as const;

describe("NewSessionHome：2026-12-01 规范首页（logo + 问候语 + 快捷按钮）", () => {
  it("渲染 logo、问候语与三个快捷按钮，且**没有卡片式入口**", () => {
    const html = renderToStaticMarkup(<NewSessionHome {...props} />);
    expect(html).toContain('data-new-session-home="true"');
    expect(html).toContain('class="new-session-home"');
    // logo
    expect(html).toContain("cairn-mark");
    // 问候语
    expect(html).toContain("What should the Agent do today?");
    expect(html).toContain("home-stage-greeting");
    // 快捷按钮**不在**首页主区域里 —— 它们在输入框下方（HomeQuickActions）。
    expect(html).not.toContain("Enable auto mode");
    expect(html).not.toContain("Call skill");
    expect(html).not.toContain("Reference file");
    // 规范：「不使用卡片式入口」——旧的两块卡片（launch-card / project-launcher）必须没有
    expect(html).not.toContain("launch-card");
    expect(html).not.toContain("project-launcher");
    expect(html).not.toContain("Recent environments");
    expect(html).not.toContain("Next steps");
    expect(html).not.toContain("Choose environment");
  });

  it("容器只有 HomeStage 一层（不再有 mark + launcher 两层堆叠）", async () => {
    const host = document.createElement("div") as unknown as ElementNode;
    document.body.appendChild(host as unknown as HTMLElement);
    let root: Root | null = null;
    await act(async () => {
      root = createRoot(host as unknown as HTMLElement);
      root.render(<NewSessionHome {...props} />);
    });
    try {
      const home = host.childNodes[0];
      expect(home?.getAttribute("class")).toBe("new-session-home");
      const children = (home?.childNodes ?? []).filter((node) => node.nodeType === 1);
      expect(children.map((node) => node.getAttribute("class"))).toEqual(["home-stage"]);
    } finally {
      act(() => { root?.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });

  it("权限芯片挂在输入框底部行，自动模式按钮已删（2026-12-06 业主）", () => {
    // 上一版是 composer 下方的独立一排（HomeQuickActions，组件已删）；
    // 再上一版是底行的 auto 槽位——它也删了，因为它就是权限档的 auto 档。
    const composer = read("../src/renderer/components/Composer.tsx");
    expect(composer).toContain("<ComposerPermissionMenu");
    // 否定断言读**全应用面**：单文件否定会在代码搬家那一刻空过。
    const surface = readAppSurface();
    expect(surface).not.toContain('data-quick="auto"');
    expect(surface).not.toContain("auto-mode-btn");
    expect(surface).not.toContain("props.autoMode");
  });

  it("规范数值钉住：logo 44px、问候语 Noto Serif SC/500/34px/字距 1px、快捷按钮 14px", () => {
    const css = read("../src/renderer/components/home-stage.css");
    expect(css).toMatch(/\.home-stage-mark\s*{[^}]*width:\s*44px/s);
    expect(css).toMatch(/\.home-stage-mark\s*{[^}]*height:\s*44px/s);
    // 字体栈：仓库自带的 Noto Serif → 系统中文衬线 → 通用 serif
    // 2026-12-05 契约变更（阶段 2 第 9 项字体统一）：字体栈收敛到 tokens.css 的 --font-serif，
    // 消费点只写 var()。家族断言随事实搬到唯一定义处，强度不变（仍是精确前缀匹配）：
    // 中文衬线首选 Songti SC —— 仓库自带 Noto Serif 只含拉丁子集，混排会导致中英文笔画不一致。
    expect(css).toMatch(/\.home-stage-greeting\s*{[^}]*font-family:\s*var\(--font-serif\)/s);
    expect(read("../src/renderer/tokens.css")).toMatch(/--font-serif:\s*"Songti SC"/);
    expect(css).toMatch(/\.home-stage-greeting\s*{[^}]*font-weight:\s*500/s);
    expect(css).toMatch(/\.home-stage-greeting\s*{[^}]*font-size:\s*34px/s);
    expect(css).toMatch(/\.home-stage-greeting\s*{[^}]*letter-spacing:\s*1px/s);
    // 按钮 14px（走 --fs-body-md）
    // 2026-12-01：快捷按钮那一排已下架；2026-12-06：「开启自动模式」也删了。
    // 所以不再有独立的 .home-stage-quick-btn 字号规则，也不再有 auto 按钮的修饰规则。
    expect(css).not.toContain('.home-stage-quick-btn');
    expect(css).not.toContain('data-quick="auto"');
  });

  it("首页样式零字面色值（颜色一律走 token）", () => {
    const css = read("../src/renderer/components/home-stage.css");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/rgba?\(/);
  });

  it("旧卡片样式表与 ProjectLauncher 已下架（不留孤儿文件）", () => {
    // 「最近环境 / 下一步」两张卡片随首页改版一起换掉（业主 2026-12-01 裁）。
    expect(read("../src/renderer/components/NewSessionHome.tsx")).not.toContain("ProjectLauncher");
    expect(read("../src/renderer/components/NewSessionHome.tsx")).not.toContain("CairnMark");
  });

  it("retires the old empty-surface IO/cache and home composition while retaining motion measurement", () => {
    const shell = readAppShell();
    const surface = readAppSurface();
    expect(shell).toContain("composerZoneRef");
    expect(shell).toContain("prevEmptyRect");
    expect(shell).toContain("if (appMotionReduced()) return;");
    expect(shell).toContain("duration: 200");
    expect(shell).not.toContain("emptyData");
    expect(shell).not.toContain("emptyCache");
    expect(shell).not.toContain("gitStatus(ws)");
    expect(shell).not.toContain('workspaceListDir("")');
    expect(shell).not.toContain('workspaceReadText("package.json")');
    expect(read("../src/renderer/components/NewSessionHome.tsx")).not.toContain("<QuickStarts");
    expect(surface).not.toContain("<EmptyContext");
    expect(surface).not.toContain('className="empty-recent"');
  });
});

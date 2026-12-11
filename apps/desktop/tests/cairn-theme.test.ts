// Cairn Codex 自有主题层（cairn-theme.css + codex-palette.css）契约判卷。
//
// 钉住亮/暗双主题同构角色表、单色高对比强调位、中性焦点环、以及与既有语义位的严格映射关系，
// 防止外部/旧皮肤残留或回退。
import { readWorkbenchStyles } from "./helpers/app-surface";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const theme = readFileSync(fileURLToPath(new URL("../src/renderer/cairn-theme.css", import.meta.url)), "utf8");
const palette = readFileSync(fileURLToPath(new URL("../src/renderer/codex-palette.css", import.meta.url)), "utf8");

function themeBlock(mode: "dark" | "light"): string {
  const marker = `html[data-theme="${mode}"] {`;
  const start = theme.indexOf(marker);
  if (start === -1) return "";
  const end = theme.indexOf("\n}", start);
  return end === -1 ? theme.slice(start) : theme.slice(start, end + 2);
}

describe("Codex 自有规范主题层（cairn-theme.css）", () => {
  it("亮暗两套规范角色均为纯 HSL 三元组或内部令牌引用，零字面 hex/rgb", () => {
    const roles = [
      "--cairn-surface-base",
      "--cairn-surface-sidebar",
      "--cairn-surface-raised",
      "--cairn-surface-card",
      "--cairn-surface-selected",
      "--cairn-text-primary",
      "--cairn-text-secondary",
      "--cairn-text-muted",
      "--cairn-accent",
      "--cairn-accent-ink",
      "--cairn-focus-ring",
    ];
    for (const mode of ["dark", "light"] as const) {
      const block = themeBlock(mode);
      expect(block, `缺少 ${mode} 块`).not.toBe("");
      for (const role of roles) {
        const m = new RegExp(`${role}:\\s*([^;]+);`).exec(block);
        expect(m, `${mode} 缺少 ${role}`).not.toBeNull();
        const value = m![1]!.trim();
        expect(value, `${mode}.${role} 不许写字面 hex/rgb`).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
      }
    }
  });

  it("基础色板层（codex-palette.css）与规范层（去注释）均无 hex/rgb 硬编码", () => {
    const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(strip(palette)).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    expect(strip(theme)).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    expect(palette).toContain("color-scheme: light dark;");
  });

  it("弱化文字采用冷中性灰阶（全表面满足 ≥4.5:1），不依赖旧 Claude 灰阶名", () => {
    const darkMuted = /--cairn-text-muted:\s*([^;]+);/.exec(themeBlock("dark"))?.[1] ?? "";
    const lightMuted = /--cairn-text-muted:\s*([^;]+);/.exec(themeBlock("light"))?.[1] ?? "";
    expect(darkMuted.trim()).toBe("240 5% 60%");
    expect(lightMuted.trim()).toBe("240 4% 40%");
  });

  it("强调色与前景配对严格高对比：暗底白按钮深字，亮底黑按钮白字", () => {
    const darkBlock = themeBlock("dark");
    const lightBlock = themeBlock("light");
    expect(/--cairn-accent:\s*([^;]+);/.exec(darkBlock)?.[1]?.trim()).toBe("240 10% 96%");
    expect(/--cairn-accent-ink:\s*([^;]+);/.exec(darkBlock)?.[1]?.trim()).toBe("240 7% 6%");
    expect(/--cairn-accent:\s*([^;]+);/.exec(lightBlock)?.[1]?.trim()).toBe("240 6% 7%");
    expect(/--cairn-accent-ink:\s*([^;]+);/.exec(lightBlock)?.[1]?.trim()).toBe("0 0% 100%");
    expect(darkBlock).toMatch(/--fg-on-accent:\s*var\(--cairn-accent-ink\);/);
    expect(lightBlock).toMatch(/--fg-on-accent:\s*var\(--cairn-accent-ink\);/);
  });

  it("焦点环走中性色（不用旧 Claude 控件蓝/陶土橙），亮暗两套完整声明", () => {
    expect(theme).toMatch(/--cairn-focus-ring:\s*var\(--text-000\);/);
    expect(theme).not.toMatch(/--cairn-focus-ring:\s*var\(--accent-control\)/);
    const darkBlock = themeBlock("dark");
    const lightBlock = themeBlock("light");
    for (const name of ["--cairn-focus-ring", "--cairn-focus-ring-alpha", "--cairn-focus-glow-alpha"]) {
      expect(lightBlock, `亮色块缺 ${name}`).toContain(name);
      expect(darkBlock, `暗色块缺 ${name}`).toContain(name);
    }
  });

  it("暗色表面层级清晰拉开：base(5.5%) < sidebar(7%) < card(9%) < raised(12%) < selected(16%)", () => {
    const darkBlock = themeBlock("dark");
    expect(darkBlock).toContain("--cairn-surface-base: 240 7% 5.5%");
    expect(darkBlock).toContain("--cairn-surface-sidebar: 240 6% 7%");
    expect(darkBlock).toContain("--cairn-surface-card: 240 6% 9%");
    expect(darkBlock).toContain("--cairn-surface-raised: 240 6% 12%");
    expect(darkBlock).toContain("--cairn-surface-selected: 240 6% 16%");
  });

  it("语义位桥接落地 html[data-theme] 作用域且与样式脱钩旧 Claude 皮肤属性", () => {
    expect(theme).toMatch(/html\[data-theme="dark"\]\s*\{[^}]*--bg-100:\s*var\(--cairn-surface-base\)/s);
    expect(theme).toMatch(/html\[data-theme="light"\]\s*\{[^}]*--bg-100:\s*var\(--cairn-surface-base\)/s);
    expect(theme).not.toContain("data-dsh-claude-style");
    for (const role of [
      "--cairn-surface-base",
      "--cairn-surface-sidebar",
      "--cairn-surface-card",
      "--cairn-surface-raised",
      "--cairn-text-primary",
      "--cairn-text-secondary",
      "--cairn-text-muted",
      "--cairn-border-subtle",
      "--cairn-border-control",
      "--cairn-accent-ink",
    ]) {
      expect(theme, `角色 ${role} 未定义`).toContain(role);
    }
  });
});

describe("强调色收敛与单色高对比按钮", () => {
  const styles = readWorkbenchStyles();
  const home = readFileSync(new URL("../src/renderer/components/home-stage.css", import.meta.url), "utf8");

  it("--accent-brand 在亮暗两套中均定向到中性选中面（不染橙）", () => {
    expect(themeBlock("dark")).toContain("--accent-brand: var(--cairn-surface-selected);");
    expect(themeBlock("light")).toContain("--accent-brand: var(--cairn-surface-selected);");
    expect(themeBlock("dark")).toContain("--accent-brand-ink: var(--cairn-text-primary);");
  });

  it("首页锚与主发送钮采用 Codex 单色高对比（不再依赖旧 44px 橙标）", () => {
    expect(home).toContain("color: hsl(var(--cairn-text-primary));");
    expect(home).not.toContain('[data-quick="auto"]');
    expect(theme).toContain(".composer-chin .send-btn");
    expect(theme).toContain("background: var(--btn-primary-bg);");
    expect(styles).toContain("background: hsl(var(--cairn-accent)); color: hsl(var(--fg-on-accent));");
  });

  it("发送按钮不走被重定向的 --accent-brand（那是选中状态位）", () => {
    const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");
    const sendBtn = stripComments(styles.slice(styles.indexOf(".send-btn {"), styles.indexOf(".send-btn:hover")));
    expect(sendBtn).toContain("--cairn-accent");
    expect(sendBtn).not.toContain("--accent-brand");
  });
});

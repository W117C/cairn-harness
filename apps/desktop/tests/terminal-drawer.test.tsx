import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  clampTerminalDrawerHeight,
  TERMINAL_DRAWER_DEFAULT,
  TERMINAL_DRAWER_MAX,
  TERMINAL_DRAWER_MIN,
  TerminalDrawer,
} from "../src/renderer/components/TerminalDrawer";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

describe("TerminalDrawer（底部终端抽屉）", () => {
  it("height 夹取在 [140, 520]，非法值回退 240", () => {
    expect(clampTerminalDrawerHeight(240)).toBe(TERMINAL_DRAWER_DEFAULT);
    expect(clampTerminalDrawerHeight(80)).toBe(TERMINAL_DRAWER_MIN);
    expect(clampTerminalDrawerHeight(900)).toBe(TERMINAL_DRAWER_MAX);
    expect(clampTerminalDrawerHeight(Number.NaN)).toBe(TERMINAL_DRAWER_DEFAULT);
  });

  it("未挂载且关闭时不渲染；首次展开后收起保留 DOM 以保活 PTY", () => {
    const unmounted = renderToStaticMarkup(
      <TerminalDrawer
        open={false}
        mounted={false}
        height={240}
        onHeightChange={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(unmounted).toBe("");

    const hiddenMounted = renderToStaticMarkup(
      <TerminalDrawer
        open={false}
        mounted={true}
        height={240}
        onHeightChange={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(hiddenMounted).toContain('data-terminal-drawer="true"');
    expect(hiddenMounted).toContain('data-open="false"');
    expect(hiddenMounted).toContain('aria-hidden="true"');

    const opened = renderToStaticMarkup(
      <TerminalDrawer
        open={true}
        mounted={true}
        height={260}
        onHeightChange={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(opened).toContain('data-open="true"');
    expect(opened).toContain('height:260px');
    expect(opened).toContain('role="separator"');
    expect(opened).toContain('data-terminal-drawer-close="true"');
  });

  it("chrome.ts 将 openPane/togglePane(\"terminal\") 路由到底部终端抽屉", () => {
    const chromeSrc = read("../src/renderer/state/chrome.ts");
    expect(chromeSrc).toContain('if (kind === "terminal") { toggleTerminalDrawer(); return; }');
    expect(chromeSrc).toContain('if (kind === "terminal") {\n      openTerminalDrawer();');
  });
});

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { _electron } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { UiDialog, UiSelect, UiTooltip } from "../src/renderer/components/ui";

const options = [
  { value: "alpha", label: "Alpha" },
  { value: "beta", label: "Beta", disabled: true },
  { value: "gamma", label: "Gamma" },
] as const;

describe("可访问原语的渲染结构", () => {
  it("确认对话框引用同一份可见标题和说明，并等到挂载后开启", () => {
    const html = renderToStaticMarkup(
      <UiDialog role="alertdialog" title="Confirm" description="Important details" onClose={() => undefined}>
        <button>Cancel</button>
      </UiDialog>,
    );
    const labelledBy = /aria-labelledby="([^"]+)"/.exec(html)?.[1];
    const describedBy = /aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(html).toContain('<dialog');
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain(`id="${labelledBy}">Confirm</h2>`);
    expect(html).toContain(`id="${describedBy}">Important details</p>`);
    expect(html).not.toMatch(/<dialog\s[^>]*\sopen(?:=|\s|>)/);
  });

  it("选择框有可访问名称，折叠时只显示当前值", () => {
    const html = renderToStaticMarkup(<UiSelect label="Format" value="gamma" options={options} onChange={() => undefined} />);
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-label="Format"');
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Gamma");
    expect(html).not.toContain('role="listbox"');
  });

  it("提示内容用唯一 id 关联到触发按钮，默认隐藏", () => {
    const html = renderToStaticMarkup(
      <UiTooltip text="More information">
        {(id) => <button aria-describedby={id}>Info</button>}
      </UiTooltip>,
    );
    const id = /aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(html).toContain(`id="${id}" role="tooltip" hidden=""`);
    expect(html).toContain('role="tooltip" hidden=""');
    expect(html).toContain("More information");
  });
});

const fixture = `
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { UiDialog, UiSelect, UiTooltip } from "../src/renderer/components/ui";
import "../src/renderer/tokens.css";
import "../src/renderer/codex-palette.css";
import "../src/renderer/components/ui/ui.css";

function Fixture() {
  const [dialog, setDialog] = useState(false);
  const [value, setValue] = useState("alpha");
  const [escaped, setEscaped] = useState(0);
  return (
    <main style={{ margin: 100 }} onKeyDown={(e) => { if (e.key === "Escape") setEscaped((n) => n + 1); }}>
      <button onClick={() => setDialog(true)}>Open dialog</button>
      {dialog && (
        <UiDialog title="Example dialog" description="Important details" onClose={() => setDialog(false)}>
          <button>First action</button>
          <button onClick={() => setDialog(false)}>Close dialog</button>
        </UiDialog>
      )}
      <div style={{ overflow: "hidden", height: 40 }}>
        <UiSelect label="Format" value={value} options={${JSON.stringify(options)}} onChange={setValue} />
      </div>
      <UiTooltip text="More information">
        {(id) => <button aria-describedby={id}>Info</button>}
      </UiTooltip>
      <output aria-label="Escapes">${"{escaped}"}</output>
    </main>
  );
}
createRoot(document.getElementById("root")).render(<StrictMode><Fixture /></StrictMode>);
`;

it.runIf(process.env.CAIRN_UI_ELECTRON === "1")("Electron 实测焦点回环、选择键盘行为、提示悬停和退出", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cairn-ui-primitives-"));
  try {
    await build({
      stdin: { contents: fixture, loader: "tsx", resolveDir: dirname(fileURLToPath(import.meta.url)) },
      outfile: join(directory, "fixture.js"),
      bundle: true,
      jsx: "automatic",
      loader: { ".ttf": "file" },
    });
    mkdirSync(join(directory, "profile"));
    writeFileSync(join(directory, "index.html"), '<!doctype html><link rel="stylesheet" href="./fixture.css"><div id="root"></div><script src="./fixture.js"></script>');
    const launch = join(directory, "main.cjs");
    writeFileSync(launch, `
      const { app, BrowserWindow } = require("electron");
      const { join } = require("node:path");
      app.setPath("userData", join(__dirname, "profile"));
      app.whenReady().then(async () => {
        const win = new BrowserWindow({ width: 760, height: 500, show: false });
        await win.loadFile(join(__dirname, "index.html"));
      }).catch(error => { console.error(error); app.exit(1); });
    `);
    // 本仓常从 Electron 主机进程里起 shell（DSH 桌面端），会继承 ELECTRON_RUN_AS_NODE=1——
    // 那会把 Electron 当 Node 跑，playwright 传的 --remote-debugging-port 直接报 bad option。
    // 这里显式剥掉，保证「CAIRN_UI_ELECTRON=1 就能跑」在任何父进程下都成立。
    const launchEnv = { ...process.env } as Record<string, string>;
    delete launchEnv.ELECTRON_RUN_AS_NODE;
    const app = await _electron.launch({ args: [launch], env: launchEnv, timeout: 10000 });
    try {
      const page = await app.firstWindow();
      const launchButton = page.getByRole("button", { name: "Open dialog" });
      const dialog = page.getByRole("dialog", { name: "Example dialog" });
      const focus = () => page.evaluate(() => document.activeElement?.textContent);
      await launchButton.click();
      await dialog.waitFor();
      expect(await dialog.evaluate((node) => node.matches(":modal"))).toBe(true);
      expect(await dialog.getAttribute("aria-modal")).toBe("true");
      expect(await focus()).toBe("First action");
      await page.keyboard.press("Shift+Tab");
      expect(await focus()).toBe("Close dialog");
      await page.keyboard.press("Tab");
      expect(await focus()).toBe("First action");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      expect(await focus()).toBe("Open dialog");
      expect(await page.getByLabel("Escapes").textContent()).toBe("0");
      await launchButton.click();
      await dialog.waitFor();
      await page.mouse.click(5, 5);
      await dialog.waitFor({ state: "hidden" });
      expect(await focus()).toBe("Open dialog");

      const select = page.getByRole("combobox", { name: "Format" });
      const selectedOption = page.locator('[role="option"][data-active="true"]');
      await select.focus();
      await select.press("ArrowDown");
      expect(await select.getAttribute("aria-expanded")).toBe("true");
      expect(await select.getAttribute("aria-activedescendant")).toBe(await selectedOption.getAttribute("id"));
      expect(await selectedOption.textContent()).toBe("Alpha");
      await select.press("End");
      expect(await selectedOption.textContent()).toBe("Gamma");
      await select.press("Home");
      expect(await selectedOption.textContent()).toBe("Alpha");
      await select.press("ArrowDown");
      expect(await selectedOption.textContent()).toBe("Gamma");
      await select.press("ArrowUp");
      expect(await selectedOption.textContent()).toBe("Alpha");
      await select.press("End");
      await select.press("Escape");
      expect(await select.getAttribute("aria-expanded")).toBe("false");
      expect(await select.textContent()).toBe("Alpha");
      await select.press("Enter");
      await select.press("End");
      await select.press("Space");
      expect(await select.getAttribute("aria-expanded")).toBe("false");
      expect(await select.textContent()).toBe("Gamma");
      await select.press("Space");
      await page.getByRole("option", { name: "Alpha" }).click();
      expect(await select.textContent()).toBe("Alpha");

      await page.emulateMedia({ reducedMotion: "reduce" });
      const info = page.getByRole("button", { name: "Info" });
      const tip = page.getByRole("tooltip");
      await info.focus();
      await tip.waitFor();
      expect(await info.getAttribute("aria-describedby")).toBe(await tip.getAttribute("id"));
      expect(await focus()).toBe("Info");
      expect(await tip.evaluate((node) => getComputedStyle(node).animationName)).toBe("none");
      await info.press("Escape");
      await tip.waitFor({ state: "hidden" });
      expect(await focus()).toBe("Info");
      await launchButton.focus();
      await info.hover();
      await tip.waitFor();
      await tip.hover();
      expect(await tip.isVisible()).toBe(true);
      await page.keyboard.press("Escape");
      await tip.waitFor({ state: "hidden" });
      expect(await page.getByLabel("Escapes").textContent()).toBe("0");
    } finally {
      await app.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 25000);

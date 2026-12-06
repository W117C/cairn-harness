import "./helpers/dom-host-install";
import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ComposerDeveloperTools } from "../src/renderer/components/composer/ComposerDeveloperTools";
import { ComposerDeveloperToolsMenu } from "../src/renderer/components/composer/ComposerDeveloperToolsMenu";
import { fire, type ElementNode } from "./helpers/dom-host";

// 2026-12-06 业主裁定后，扳手弹层**只剩工作树**：
//   · 任务模式分段 + 权限芯片并入权限弹层（同一个问题的两半）；
//   · 文件夹引用只留「+」菜单（两处调的是同一个 addAttachment）。
// 原先在这里的「分段可点、焦点进弹层」覆盖**没有删**，搬到了 composer-permission-chip.test.tsx。
describe("ComposerDeveloperTools", () => {
  it("opens a named dialog that carries only the worktree control", async () => {
    const host = document.createElement("div") as unknown as ElementNode;
    (document.body as unknown as ElementNode).appendChild(host);
    let root: Root | null = null;
    const descendants = (node: ElementNode): ElementNode[] => node.childNodes.flatMap((child) => {
      if (child.nodeType !== 1) return [];
      const element = child as ElementNode;
      return [element, ...descendants(element)];
    });
    try {
      await act(async () => {
        root = createRoot(host as unknown as HTMLElement);
        root.render(<ComposerDeveloperToolsMenu worktree={<button type="button">Worktree</button>} />);
      });
      const trigger = descendants(host).find((node) => node.getAttribute("aria-haspopup") === "dialog")!;
      act(() => { fire(trigger, "onClick"); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      const panel = descendants(host).find((node) => node.getAttribute("data-composer-developer-tools") === "true")!;
      expect(panel).toBeTruthy();
      expect(panel.textContent).toContain("Worktree");
      expect(panel.textContent).not.toContain("Folder");
      expect(panel.textContent).not.toContain("Permissions");
      expect(descendants(panel).some((node) => node.getAttribute("data-surface-mode-control") === "true")).toBe(false);
    } finally {
      act(() => { root?.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });

  it("keeps workspace controls behind a named contextual panel", () => {
    const html = renderToStaticMarkup(
      <ComposerDeveloperTools worktree={<button type="button">Worktree</button>} />,
    );
    expect(html).toContain('data-composer-developer-tools="true"');
    expect(html).toContain('aria-label="开发工具"');
    expect(html).toContain("Worktree");
    // 搬走的三样一个都不许留在这儿（否则就是同一件事两个入口）。
    expect(html).not.toContain('data-surface-mode-control="true"');
    expect(html).not.toContain("Folder");
    expect(html).not.toContain("Permissions");
    // 2026-12-01 规范：「选择项目」已提到主行，不再在这个弹层里。
    expect(html).not.toContain("Environment");
  });
});
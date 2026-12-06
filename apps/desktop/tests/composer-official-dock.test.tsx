import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { render } from "./helpers/render";
import { ComposerDock } from "../src/renderer/components/composer/ComposerDock";
import { ComposerEditor } from "../src/renderer/components/composer/ComposerEditor";
import { ComposerChin } from "../src/renderer/components/composer/ComposerChin";
import { readAppSurface } from "./helpers/app-surface";

const controls = {
  // 2026-12-06：auto 槽位已删（并入权限芯片）；folder 已删（只留「+」菜单）。
  add: <button type="button">Add</button>,
  tools: <button type="button">Tools</button>,
  environment: <button type="button">Environment</button>,
  folder: <button type="button">Folder</button>,
  worktree: <button type="button">Worktree</button>,
  model: <button type="button">Model</button>,
  permissions: <button type="button">Permissions</button>,
  usage: <button type="button">Usage</button>,
  send: <button type="button">Send</button>,
};

describe("official Composer surface", () => {
  it("keeps the unified Claude toolbar in official DOM order as real buttons", () => {
    const host = document.createElement("div");
    render(
      <ComposerDock running={false}>
        <ComposerChin {...controls} />
      </ComposerDock>,
      host,
    );

    const names = [...host.querySelectorAll("[data-composer-control]")].map((node) => node.getAttribute("data-composer-control"));
    // 2026-12-01 规范：「选择项目」从开发工具弹层提到主行，**放在模型选择旁边**。
    // 2026-12-06 业主：左 = +/扳手/模型/项目/权限；右 = 用量环/发送。
    // 「开启自动模式」已删——它就是权限档的 auto 档，芯片常驻后它没有存在理由。
    expect(names).toEqual(["add", "tools", "model", "environment", "permissions", "usage", "send"]);
    const modelAt = names.indexOf("model");
    const envAt = names.indexOf("environment");
    expect(envAt - modelAt, "environment 必须紧挨 model（规范：作为另一个按钮放在它旁边）").toBe(1);

    const labels = ["Add", "Model", "Usage", "Send"];
    const nodes = [...host.querySelectorAll("[data-composer-control]")];
    for (const node of nodes) {
      expect(node.querySelector("button")?.tagName).toBe("BUTTON");
    }
    expect(nodes.find((node) => node.getAttribute("data-composer-control") === "tools")?.querySelector("button")?.getAttribute("aria-label")).toBe("开发工具");
    for (const [index, name] of ["add", "model", "usage", "send"].entries()) {
      expect(nodes.find((node) => node.getAttribute("data-composer-control") === name)?.textContent).toBe(labels[index]);
    }
    expect(host.querySelector('[data-cds="ChatComposerDock"]')).not.toBeNull();
    expect(host.querySelector('[data-cds="ChatComposerChin"]')).not.toBeNull();
    // 2026-12-06 业主裁定：权限芯片提到主行常驻（安全事实不该藏两层）。
    // 项目仍在主行（第二批上移顶栏）；folder 已删（与「+」菜单重复）；worktree 仍在扳手弹层。
    expect(host.querySelector('[data-composer-control="environment"]')).not.toBeNull();
    expect(host.querySelector('[data-composer-control="permissions"]')).not.toBeNull();
    expect(host.querySelector('[data-composer-control="folder"]')).toBeNull();
    expect(host.querySelector('[data-composer-control="worktree"]')).toBeNull();
    expect(host.querySelector('[data-composer-control="auto"]')).toBeNull();
  });

  it("does not keep a persistent read-only sentence in the toolbar", () => {
    const host = document.createElement("div");
    render(
      <ComposerDock running={false}>
        <ComposerChin {...controls} />
      </ComposerDock>,
      host,
    );
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it("nests queued messages inside the official dock above the editor", () => {
    const html = renderToStaticMarkup(
      <ComposerDock running queued={<div data-testid="queued">Queued</div>}>
        <span data-testid="editor">Editor</span>
      </ComposerDock>,
    );
    expect(html).toContain('data-cds="ChatComposerDock"');
    expect(html.indexOf('data-testid="queued"')).toBeLessThan(html.indexOf('data-testid="editor"'));
  });

  it("wires the real QueueDock through the Composer queued slot", () => {
    const surface = readAppSurface();
    expect(surface).toContain("queued={activeId !== null ? (");
    expect(surface).toContain("<QueueDock");
    expect(surface.indexOf("queued={activeId !== null ? (")).toBeLessThan(surface.indexOf("<QueueDock"));
  });

  it("marks dock notices with the official component boundary", () => {
    const host = document.createElement("div");
    render(<ComposerDock running={false} notices={<div role="status">Notice</div>}><span>Editor</span></ComposerDock>, host);
    expect(host.querySelector('[data-cds="ChatComposerNotices"]')?.textContent).toBe("Notice");
  });

  it("does not mount an empty notices wrapper", () => {
    for (const notices of [undefined, null, false]) {
      const host = document.createElement("div");
      render(<ComposerDock running={false} notices={notices}><span>Editor</span></ComposerDock>, host);
      expect(host.querySelector('[data-cds="ChatComposerNotices"]')).toBeNull();
    }
  });

  it("mounts the controlled editor, textarea ref, and attachment slot under the official marker", () => {
    const host = document.createElement("div");
    const textareaRef = createRef<HTMLTextAreaElement>();
    render(
      <ComposerDock running={false}>
        <ComposerEditor
          value="draft"
          onChange={() => undefined}
          onKeyDown={() => undefined}
          placeholder="Write a message"
          disabled
          textareaRef={textareaRef}
          attachments={<button type="button">Attachment</button>}
        />
      </ComposerDock>,
      host,
    );

    const editor = host.querySelector('[data-cds="ChatComposerEditor"]');
    const textarea = editor?.querySelector("textarea");
    expect(editor).not.toBeNull();
    expect(textarea?.tagName).toBe("TEXTAREA");
    expect(textarea?.getAttribute("data-composer-input")).toBe("true");
    expect((textarea as HTMLTextAreaElement).value).toBe("draft");
    expect(textarea?.getAttribute("placeholder")).toBe("Write a message");
    expect(textarea?.hasAttribute("disabled")).toBe(true);
    expect(textareaRef.current).toBe(textarea);
    expect(editor?.querySelector("button")?.textContent).toBe("Attachment");
  });
});

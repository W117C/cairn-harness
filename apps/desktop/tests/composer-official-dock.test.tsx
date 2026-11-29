import { createRef } from "react";
import { describe, expect, it } from "vitest";
import { render } from "./helpers/render";
import { ComposerDock } from "../src/renderer/components/composer/ComposerDock";
import { ComposerEditor } from "../src/renderer/components/composer/ComposerEditor";
import { ComposerChin } from "../src/renderer/components/composer/ComposerChin";

const controls = {
  add: <button type="button">Add</button>,
  environment: <button type="button">Environment</button>,
  folder: <button type="button">Folder</button>,
  worktree: <button type="button">Worktree</button>,
  model: <button type="button">Model</button>,
  permissions: <button type="button">Permissions</button>,
  usage: <button type="button">Usage</button>,
  send: <button type="button">Send</button>,
};

describe("official Composer surface", () => {
  it("keeps Code controls in official DOM order as real buttons", () => {
    const host = document.createElement("div");
    render(
      <ComposerDock running={false}>
        <ComposerChin surfaceMode="code" readOnlyNotice="只读" {...controls} />
      </ComposerDock>,
      host,
    );

    const names = [...host.querySelectorAll("[data-composer-control]")].map((node) => node.getAttribute("data-composer-control"));
    expect(names).toEqual(["add", "environment", "folder", "worktree", "model", "permissions", "usage", "send"]);

    const labels = ["Add", "Environment", "Folder", "Worktree", "Model", "Permissions", "Usage", "Send"];
    for (const [index, node] of [...host.querySelectorAll("[data-composer-control]")].entries()) {
      expect(node.querySelector("button")?.tagName).toBe("BUTTON");
      expect(node.textContent).toBe(labels[index]);
    }
    expect(host.querySelector('[data-cds="ChatComposerDock"]')).not.toBeNull();
    expect(host.querySelector('[data-cds="ChatComposerChin"]')).not.toBeNull();
  });

  it("keeps Claude controls in official order and exposes the read-only status", () => {
    const host = document.createElement("div");
    render(
      <ComposerDock running={false}>
        <ComposerChin surfaceMode="claude" readOnlyNotice="只读" {...controls} />
      </ComposerDock>,
      host,
    );

    expect([...host.querySelectorAll("[data-composer-control]")].map((node) => node.getAttribute("data-composer-control")))
      .toEqual(["add", "model", "usage", "send"]);
    for (const name of ["environment", "folder", "worktree", "permissions"]) {
      expect(host.querySelector(`[data-composer-control="${name}"]`)).toBeNull();
    }
    const status = host.querySelector('[role="status"]');
    expect(status?.textContent).toBe("只读");
    for (const [index, node] of [...host.querySelectorAll("[data-composer-control]")].entries()) {
      expect(node.querySelector("button")?.tagName).toBe("BUTTON");
      expect(node.textContent).toBe(["Add", "Model", "Usage", "Send"][index]);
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

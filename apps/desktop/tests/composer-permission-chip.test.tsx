// 底栏常驻权限芯片与合并后的弹层（2026-12-06 业主裁定）。
//
// 钉四件事：
//   ① 对话模式芯片**仍在**且可读（「只读 · 对话」），不再整个消失；
//   ② 运行中**不再禁用**——切档本来就是下一条消息起生效；
//   ③ 任务模式分段在同一个弹层里，可点、真的回调；
//   ④ 首页锁「完全允许」，对话模式锁四档，且锁的理由写在行上。
import "./helpers/dom-host-install";
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ComposerPermissionMenu } from "../src/renderer/components/ComposerPermissionMenu";
import { fire, type ElementNode } from "./helpers/dom-host";
import type { PermissionMode } from "../../../src/permissions/modes";
import type { SessionSurfaceMode } from "../../../src/surface-mode";

const descendants = (node: ElementNode): ElementNode[] => node.childNodes.flatMap((child) => {
  if (child.nodeType !== 1) return [];
  const element = child as ElementNode;
  return [element, ...descendants(element)];
});

function chip(over: {
  mode?: PermissionMode;
  defaultMode?: PermissionMode;
  surfaceMode?: SessionSurfaceMode;
  isHome?: boolean;
  disabled?: boolean;
  open?: boolean;
  onModeChange?: (m: PermissionMode) => void;
  onSurfaceModeChange?: (m: SessionSurfaceMode) => void;
  onOpenSettings?: () => void;
} = {}): React.JSX.Element {
  return (
    <ComposerPermissionMenu
      wrapRef={null}
      onKeyDown={() => undefined}
      open={over.open ?? false}
      onToggle={() => undefined}
      onClose={() => undefined}
      mode={over.mode ?? "default"}
      defaultMode={over.defaultMode ?? "default"}
      onModeChange={over.onModeChange ?? (() => undefined)}
      disabled={over.disabled ?? false}
      surfaceMode={over.surfaceMode ?? "code"}
      onSurfaceModeChange={over.onSurfaceModeChange ?? (() => undefined)}
      isHome={over.isHome ?? false}
      {...(over.onOpenSettings !== undefined ? { onOpenSettings: over.onOpenSettings } : {})}
    />
  );
}

async function mount(node: React.JSX.Element): Promise<{ host: ElementNode; root: Root }> {
  const host = document.createElement("div") as unknown as ElementNode;
  (document.body as unknown as ElementNode).appendChild(host);
  let root: Root = null as unknown as Root;
  await act(async () => {
    root = createRoot(host as unknown as HTMLElement);
    root.render(node);
    await Promise.resolve();
  });
  return { host, root };
}

describe("底栏权限芯片", () => {
  it("工作区模式：色点 + 档名，可点开", () => {
    const html = renderToStaticMarkup(chip({ mode: "auto" }));
    expect(html).toContain('data-perm-chip="true"');
    expect(html).toContain("自动模式");
    expect(html).toContain('class="mode-dot"');
    expect(html).not.toContain("disabled");
  });

  it("对话模式：芯片仍在，读作「只读 · 对话」并带锁", () => {
    const html = renderToStaticMarkup(chip({ surfaceMode: "claude", mode: "read-only" }));
    expect(html).toContain('data-perm-chip="true"');
    expect(html).toContain("只读 · 对话");
    expect(html).toContain("对话模式固定只读，切到工作区可调");
    expect(html).toContain('data-surface="claude"');
  });

  it("运行中不再禁用（切档下一条消息起生效，禁用没有保护价值）", async () => {
    const { host, root } = await mount(chip({ disabled: false }));
    try {
      const trigger = descendants(host).find((n) => n.getAttribute("data-perm-chip") === "true")!;
      expect(trigger.getAttribute("disabled")).toBeNull();
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });

  it("输入框被锁时芯片才禁用", () => {
    const html = renderToStaticMarkup(chip({ disabled: true }));
    expect(html).toContain("disabled");
  });
});

describe("合并后的权限弹层", () => {
  it("任务模式分段在弹层里，点「工作区」真的回调", async () => {
    const onSurfaceModeChange = vi.fn();
    const { host, root } = await mount(chip({ open: true, surfaceMode: "claude", mode: "read-only", onSurfaceModeChange }));
    try {
      expect(descendants(host).some((n) => n.getAttribute("data-surface-mode-control") === "true")).toBe(true);
      const code = descendants(host).find((n) => n.getAttribute("data-surface-mode") === "code")!;
      act(() => { fire(code, "onClick"); });
      expect(onSurfaceModeChange).toHaveBeenCalledExactlyOnceWith("code");
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });

  it("对话模式：四档全锁，每行写明为什么", () => {
    const html = renderToStaticMarkup(chip({ open: true, surfaceMode: "claude", mode: "read-only" }));
    for (const m of ["read-only", "default", "auto", "full-access"]) {
      expect(html).toContain(`data-mode="${m}"`);
    }
    // 2026-12-06（1.5-3）：那一句上提到顶部 notice，只出现一次；
    // 四行恢复各自原本的说明（不再被同一句盖掉），并置灰。
    expect((html.match(/data-perm-notice="true"/g) ?? []).length).toBe(1);
    expect(html).toContain("对话模式固定只读，切到「工作区」可调整权限");
    expect((html.match(/perm-item is-locked/g) ?? []).length).toBe(4);
    expect(html).toContain("只看不动：不改文件、不跑命令");
    expect(html).toContain("改文件、跑命令前逐次问你");
    expect(html).toContain("按风险自动放行：低风险直接做，高风险操作仍会先问你");
    expect((html.match(/aria-disabled="true"/g) ?? []).length).toBe(4);
  });

  it("首页：只锁「完全允许」，其余三档可选", () => {
    const html = renderToStaticMarkup(chip({ open: true, isHome: true }));
    expect(html).toContain("只能在任务里开启");
    expect((html.match(/aria-disabled="true"/g) ?? []).length).toBe(1);
    expect(html).toContain("默认权限档（新任务的起点）");
    expect(html).toContain("只影响以后新建的任务");
  });

  it("首页分段有可见标题「新任务起始模式」；任务态不加（1.5-7）", () => {
    const home = renderToStaticMarkup(chip({ open: true, isHome: true }));
    expect(home).toContain('class="surface-mode-label"');
    expect(home).toContain("新任务起始模式");
    // 它设的是下一条新任务的起始模式（run-queue 建会话时真的落上去），不是当前任务。
    const task = renderToStaticMarkup(chip({ open: true, isHome: false }));
    expect(task).toContain('data-surface-mode-control="true"');
    expect(task).not.toContain('class="surface-mode-label"');
  });

  it("任务里：底部报出默认档，并给「修改默认档…」入口", async () => {
    const onOpenSettings = vi.fn();
    const { host, root } = await mount(chip({ open: true, mode: "auto", defaultMode: "default", onOpenSettings }));
    try {
      const scope = descendants(host).find((n) => n.getAttribute("data-perm-scope") === "true")!;
      expect(scope.textContent).toContain("仅影响本任务");
      expect(scope.textContent).toContain("需要审批");
      const link = descendants(scope).find((n) => n.textContent === "修改默认档…")!;
      act(() => { fire(link, "onClick"); });
      expect(onOpenSettings).toHaveBeenCalledOnce();
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });

  it("任务里选档真的回调（危险档仍先出确认卡）", async () => {
    const onModeChange = vi.fn();
    const { host, root } = await mount(chip({ open: true, mode: "default", onModeChange }));
    try {
      const readOnly = descendants(host).find((n) => n.getAttribute("data-mode") === "read-only")!;
      act(() => { fire(readOnly, "onClick"); });
      expect(onModeChange).toHaveBeenCalledExactlyOnceWith("read-only");
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });

  it("选自动模式先出确认卡，确认前绝不落档", async () => {
    const onModeChange = vi.fn();
    const { host, root } = await mount(chip({ open: true, mode: "default", onModeChange }));
    try {
      const auto = descendants(host).find((n) => n.getAttribute("data-mode") === "auto")!;
      act(() => { fire(auto, "onClick"); });
      await act(async () => { await Promise.resolve(); });
      expect(onModeChange).not.toHaveBeenCalled();
      expect(descendants(host).some((n) => n.getAttribute("data-esc-owns") === "true")).toBe(true);
    } finally {
      act(() => root.unmount());
      host.parentNode?.removeChild(host);
    }
  });
});
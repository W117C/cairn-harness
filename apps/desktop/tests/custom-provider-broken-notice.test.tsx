// broken `.agent/providers.json` 的渲染层判卷（2026-12-04 业主裁决）：
//   providerCustomList 回 broken ⇒ 全局提示出现（标题 + path + 原始 message + 「打开供应商设置」）；
//   点关闭 ⇒ 当前工作区不再出现；切工作区会重新评估；配置修好后再坏会重新出现；
//   absent / ok ⇒ 不出现。
//
// 用现有最小 DOM 宿主 + 真 React root 挂载「hook + 通知组件」整条链；不靠源码字符串。
import "./helpers/dom-host-install";
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ProviderCustomListResult } from "../../../src/main/ipc-protocol";
import type { ElementNode } from "./helpers/dom-host";
import { fire } from "./helpers/dom-host";
import { useProviderCatalog } from "../src/renderer/state/use-provider-catalog";
import { CustomProviderBrokenBanner } from "../src/renderer/components/CustomProviderBrokenBanner";
import { customProvidersBrokenNotice } from "../src/renderer/provider-failure";
import type { SurfaceErrorAction } from "../src/renderer/surface-error";
import { STR } from "../src/renderer/strings";

const PATH = "/tmp/cairn-fixture/.agent/providers.json";
const MESSAGE = "JSON 解析失败：Unexpected token } in JSON at position 18";

function elementNodes(root: ElementNode): ElementNode[] {
  const out: ElementNode[] = [];
  const walk = (node: ElementNode): void => {
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

function byClass(root: ElementNode, name: string): ElementNode | undefined {
  return elementNodes(root).find((node) => String(node.className).split(/\s+/).includes(name));
}

const DEMO_INFO = {
  kind: "demo",
  providers: [],
  provider: "demo",
  model: "demo",
  modelId: null,
  models: [],
  keyConfigured: true,
};

let customListResult: ProviderCustomListResult = { ok: true, entries: [] };

function Probe(props: { workspace: string; onAction: (action: SurfaceErrorAction) => void }): React.JSX.Element {
  const { customProviderBroken, refreshProviderInfo } = useProviderCatalog(() => undefined, props.workspace);
  return (
    <div>
      <button data-refresh onClick={() => { void refreshProviderInfo(); }}>refresh</button>
      <CustomProviderBrokenBanner
        broken={customProviderBroken.broken}
        onDismiss={customProviderBroken.dismiss}
        onAction={props.onAction}
      />
    </div>
  );
}

interface Mounted {
  host: ElementNode;
  root: Root;
  rerender: (workspace: string) => Promise<void>;
  refresh: () => Promise<void>;
  unmount: () => void;
}

async function mountProbe(workspace: string, onAction: (action: SurfaceErrorAction) => void): Promise<Mounted> {
  const host = globalThis.document.createElement("div") as unknown as ElementNode;
  (globalThis.document.body as unknown as ElementNode).appendChild(host);
  let root: Root = null as unknown as Root;
  await act(async () => {
    root = createRoot(host as unknown as HTMLElement);
    root.render(<Probe workspace={workspace} onAction={onAction} />);
  });
  const refresh = async (): Promise<void> => {
    const button = elementNodes(host).find((node) => node.tagName === "BUTTON" && node.textContent === "refresh");
    expect(button).toBeDefined();
    await act(async () => {
      fire(button as ElementNode, "onClick");
      await Promise.resolve();
      await Promise.resolve();
    });
  };
  return {
    host,
    root,
    async rerender(next): Promise<void> {
      await act(async () => {
        root.render(<Probe workspace={next} onAction={onAction} />);
      });
    },
    refresh,
    unmount(): void {
      act(() => { root.unmount(); });
      host.parentNode?.removeChild(host);
    },
  };
}

afterEach(() => {
  (globalThis.window as unknown as { agent?: unknown }).agent = undefined;
  customListResult = { ok: true, entries: [] };
});

describe("broken providers.json · 全局提示", () => {
  it("broken ⇒ 出现标题/path/原始消息；动作是「打开供应商设置」并回报 action id", async () => {
    customListResult = { ok: true, entries: [], broken: { path: PATH, message: MESSAGE } };
    const actions: SurfaceErrorAction[] = [];
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = {
      getProviderInfo: async () => DEMO_INFO,
      providerCustomList: async () => customListResult,
    };
    const w = await mountProbe("ws-a", (action) => actions.push(action));
    try {
      await w.refresh();
      const strip = byClass(w.host, "error-strip");
      expect(strip).toBeDefined();
      expect(strip?.textContent).toContain(STR.providerFailure.customConfigBrokenTitle);
      expect(strip?.textContent).toContain(PATH);
      expect(strip?.textContent).toContain(MESSAGE);
      const action = byClass(w.host, "error-act");
      expect(action?.textContent).toBe(STR.providerFailure.actionOpenCustomSettings);
      expect(action?.textContent).toBe("打开供应商设置");
      expect(actions).toEqual([]);
      if (action !== undefined) {
        await act(async () => { fire(action, "onClick"); });
      }
      expect(actions).toEqual(["open-custom-provider-settings"]);
    } finally {
      w.unmount();
    }
  });

  it("关闭后该工作区不再出现；刷新仍坏也不回来；修好后再坏会重新出现", async () => {
    customListResult = { ok: true, entries: [], broken: { path: PATH, message: MESSAGE } };
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = {
      getProviderInfo: async () => DEMO_INFO,
      providerCustomList: async () => customListResult,
    };
    const w = await mountProbe("ws-a", () => undefined);
    try {
      await w.refresh();
      expect(byClass(w.host, "error-strip")).toBeDefined();
      const close = elementNodes(w.host).find((node) => node.tagName === "BUTTON" && node.getAttribute("aria-label") === STR.logViewer.errorDismiss);
      expect(close).toBeDefined();
      await act(async () => { fire(close as ElementNode, "onClick"); });
      expect(byClass(w.host, "error-strip")).toBeUndefined();

      await w.refresh();
      expect(byClass(w.host, "error-strip")).toBeUndefined();

      // 配置修好：读到干净结果 ⇒ 关闭记录清掉。
      customListResult = { ok: true, entries: [] };
      await w.refresh();
      expect(byClass(w.host, "error-strip")).toBeUndefined();

      // 同一个工作区再坏（同一份错误）：重新提示。
      customListResult = { ok: true, entries: [], broken: { path: PATH, message: MESSAGE } };
      await w.refresh();
      expect(byClass(w.host, "error-strip")).toBeDefined();
    } finally {
      w.unmount();
    }
  });

  it("absent / ok ⇒ 不出现；切到另一个坏工作区会重新评估", async () => {
    let result: ProviderCustomListResult = { ok: true, entries: [] };
    (globalThis.window as unknown as { agent: Record<string, unknown> }).agent = {
      getProviderInfo: async () => DEMO_INFO,
      providerCustomList: async () => result,
    };
    const w = await mountProbe("ws-a", () => undefined);
    try {
      await w.refresh();
      expect(byClass(w.host, "error-strip")).toBeUndefined();

      // A 坏 → 出现；关闭。
      result = { ok: true, entries: [], broken: { path: PATH, message: MESSAGE } };
      await w.refresh();
      expect(byClass(w.host, "error-strip")).toBeDefined();
      const close = elementNodes(w.host).find((node) => node.tagName === "BUTTON" && node.getAttribute("aria-label") === STR.logViewer.errorDismiss);
      await act(async () => { fire(close as ElementNode, "onClick"); });
      expect(byClass(w.host, "error-strip")).toBeUndefined();

      // 切到 B：A 的 broken 不许挂在 B 的屏幕上；B 自己的坏配置读出来后要出现。
      const pathB = "/tmp/cairn-fixture-b/.agent/providers.json";
      result = { ok: true, entries: [], broken: { path: pathB, message: "读取失败：EACCES" } };
      await w.rerender("ws-b");
      expect(byClass(w.host, "error-strip")).toBeUndefined();
      await w.refresh();
      const strip = byClass(w.host, "error-strip");
      expect(strip?.textContent).toContain(pathB);
      expect(strip?.textContent).toContain("EACCES");
    } finally {
      w.unmount();
    }
  });
});

describe("customProvidersBrokenNotice（纯载荷）", () => {
  it("title 是「自定义供应商配置不可用」，path/message 分行给出，动作固定", () => {
    const notice = customProvidersBrokenNotice({ path: PATH, message: MESSAGE });
    expect(notice.title).toBe("自定义供应商配置不可用");
    expect(notice.body).toContain(PATH);
    expect(notice.reasons).toEqual([MESSAGE]);
    expect(notice.actions).toEqual(["open-custom-provider-settings"]);
    expect(notice.tone).toBe("warning");
  });
});

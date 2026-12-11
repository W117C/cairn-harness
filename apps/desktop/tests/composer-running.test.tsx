// v2.17 运行中可沟通：DOM 级判卷（与 render-structure.test.tsx 同法：react-dom/server 出真 HTML）。
// 钉的是用户实际看得见的两件事：
//   ① 运行中 textarea 不再禁用，占位与空闲同款（v7.1 业主裁：不摆「回车排队」常驻提示）；
//   ② 运行中入队按钮**有话说才出现**（空输入只留打断钮，不摆禁用灰钟）；权限档维持
//      「运行中 disabled」；模型选择器 v7.2 业主裁改为**可开**——思考档要能调（模型档位在菜单内锁定）。
// 队列条（SendQueueStrip）的条目形态与队列纯函数另见 send-queue.test.ts。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer } from "../src/renderer/components/Composer";
import { SendQueueStrip } from "../src/renderer/components/SendQueueStrip";
import { STR } from "../src/renderer/strings";

const base = {
  mode: "default" as const,
  surfaceMode: "code" as const,
  onSurfaceModeChange: () => undefined,
  activeId: "s1",
  providerInfo: null,
  pickerValue: null,
  events: [],
  usage: { inputTokens: 0, outputTokens: 0, usageCount: 0, cacheReadTokens: 0, lastInputTokens: 0 },
  phaseLabel: "执行工具",
  phase: "tool" as const,
  elapsedSec: 3,
  steps: 2,
  onSend: () => undefined,
  onCancel: () => undefined,
  onModeChange: () => undefined,
  onModelChange: () => undefined,
  onCompact: () => undefined,
};

describe("Composer 运行中可沟通（C-18 / C-22）", () => {
  it("运行中使用明确的停止方块，保留停止按钮语义", () => {
    const html = renderToStaticMarkup(<Composer {...base} running stopped={false} />);
    const stop = html.match(/<button class="send-btn stop"[\s\S]*?<\/button>/)?.[0] ?? "";
    expect(stop).toContain(`aria-label="${STR.composer.stopAria}"`);
    expect(stop).toContain("lucide-square");
    expect(stop).not.toContain("lucide-loader");
  });

  it("运行中：输入可用，空输入只留打断钮（不摆禁用灰钟），占位明说排队（2026-11-04 截图新裁）", () => {
    const html = renderToStaticMarkup(<Composer {...base} running disabled={false} stopped={false} />);
    const ta = /<textarea[^>]*>/.exec(html)?.[0] ?? "";
    expect(ta).not.toBe("");
    expect(ta).not.toContain("disabled");
    // 2026-11-04 业主截图：运行中占位 = 「继续输入以排队后续修改」（撤销 v7.1 的「不摆常驻提示」裁）。
    expect(ta).toContain(STR.composer.queuePlaceholder);
    // 空输入：加入队列钮不出现；停止钮在位。
    expect(html).not.toContain(`aria-label="${STR.composer.queueAria}"`);
    expect(html).toContain(`aria-label="${STR.composer.stopAria}"`);
  });

  it("运行中 + 有话说：入队钮出现（判据纯函数钉死；SSR 下草稿恒空、交互态由判据+真机复检兜）", async () => {
    const { showQueueButton } = await import("../src/renderer/components/Composer");
    expect(showQueueButton(true, true)).toBe(true);
    expect(showQueueButton(true, false)).toBe(false);
    expect(showQueueButton(false, true)).toBe(false);
  });

  it("空闲：没有入队按钮，发送按钮在位", () => {
    const html = renderToStaticMarkup(<Composer {...base} running={false} disabled={false} stopped={false} />);
    expect(html).not.toContain('aria-label="加入队列"');
    expect(html).toContain('aria-label="发送"');
  });

  it("运行中：权限芯片**不再禁用**（2026-12-06 业主推翻旧裁）；模型选择器可开", () => {
    const html = renderToStaticMarkup(<Composer {...base} running disabled={false} stopped={false} />);
    const modeBtn = /<button[^>]*data-perm-chip="true"[^>]*>/.exec(html)?.[0] ?? "";
    const picker = /<button[^>]*aria-label="模型选择"[^>]*>/.exec(html)?.[0] ?? "";
    // 匹配不到时 modeBtn 是 ""，否定断言会空过——先钉它在场。
    expect(modeBtn).toContain('data-perm-chip="true"');
    expect(modeBtn).not.toContain("disabled");
    // 选择器没匹配到时 picker 是 ""，否定断言会空过。
    expect(picker).toContain('aria-label="模型选择"');
    expect(picker).not.toContain("disabled");
  });

  it("门槛中（disabled+running=澄清/方案门）：输入禁用，占位「等待你的决定…」，入队钮不在场", () => {
    const html = renderToStaticMarkup(<Composer {...base} running disabled stopped={false} />);
    const ta = /<textarea[^>]*>/.exec(html)?.[0] ?? "";
    expect(ta).toContain("disabled");
    expect(ta).toContain(STR.composer.placeholderGate);
    expect(html).not.toContain(`aria-label="${STR.composer.queueAria}"`);
    expect(html).toContain(`aria-label="${STR.composer.stopAria}"`);
  });
});

describe("SendQueueStrip（队列条）", () => {
  const items = [
    { id: 1, text: "先跑一遍测试", attachments: [] },
    { id: 2, text: "然后把 README 改了", attachments: [{ path: "/tmp/a.md", kind: "file" as const, explicit: true }] },
  ];

  it("空队列不渲染任何东西", () => {
    expect(renderToStaticMarkup(<SendQueueStrip items={[]} running onInterruptSend={() => undefined} onRemove={() => undefined} />)).toBe("");
  });

  it("运行中：每行 = 立即 + 移出；附件行给文件名本体；头部不摆（占位句已说明状态）", () => {
    const html = renderToStaticMarkup(
      <SendQueueStrip items={items} running sendNowEnabled onInterruptSend={() => undefined} onRemove={() => undefined} />,
    );
    expect(html).toContain("先跑一遍测试");
    expect(html).toContain("a.md");
    expect(html).not.toContain("queue-head");
    expect(html.match(/立即发送：/g)?.length).toBe(2);
    expect(html).toContain('aria-label="移出队列：先跑一遍测试"');
  });

  it("不在运行中：头部带「等待恢复发送」；「立即」默认禁用（门面由 QueueDock 递入）", () => {
    const html = renderToStaticMarkup(
      <SendQueueStrip items={items} running={false} onInterruptSend={() => undefined} onRemove={() => undefined} />,
    );
    expect(html).toContain("等待恢复发送");
    expect(html).toMatch(/class="q-sendnow" disabled/);
    expect(html).toContain('aria-label="移出队列：然后把 README 改了"');
  });

  it("编辑入口：给了 onEdit 才出现；没给不出现（旧用法字节不变）", () => {
    const plain = renderToStaticMarkup(
      <SendQueueStrip items={items} running onInterruptSend={() => undefined} onRemove={() => undefined} />,
    );
    expect(plain).not.toContain("编辑排队项");
    const editable = renderToStaticMarkup(
      <SendQueueStrip items={items} running onInterruptSend={() => undefined} onRemove={() => undefined} onEdit={() => undefined} />,
    );
    expect(editable).toContain('aria-label="编辑排队项：先跑一遍测试"');
    expect(editable.match(/编辑排队项/g)?.length).toBe(2);
  });

  it("排序入口：给了 onMove 才出现；首项不能上移、末项不能下移", () => {
    const plain = renderToStaticMarkup(
      <SendQueueStrip items={items} running onInterruptSend={() => undefined} onRemove={() => undefined} />,
    );
    expect(plain).not.toContain("上移排队项");
    const movable = renderToStaticMarkup(
      <SendQueueStrip items={items} running onInterruptSend={() => undefined} onRemove={() => undefined} onMove={() => undefined} />,
    );
    expect(movable.match(/上移排队项/g)?.length).toBe(2);
    expect(movable.match(/下移排队项/g)?.length).toBe(2);
    expect(movable).toContain('aria-label="上移排队项：先跑一遍测试"');
    expect(movable).toMatch(/aria-label="上移排队项：先跑一遍测试"[^>]*disabled=""/);
    expect(movable).toMatch(/aria-label="下移排队项：然后把 README 改了"[^>]*disabled=""/);
    expect(movable).not.toMatch(/aria-label="上移排队项：然后把 README 改了"[^>]*disabled=""/);
    expect(movable).not.toMatch(/aria-label="下移排队项：先跑一遍测试"[^>]*disabled=""/);
  });

  it("恢复态：不运行且有恢复入口时，显示「继续发送」", () => {
    const html = renderToStaticMarkup(
      <SendQueueStrip
        items={items}
        running={false}
        onInterruptSend={() => undefined}
        onRemove={() => undefined}
        onResume={() => undefined}
      />,
    );
    expect(html).toContain('aria-label="继续发送队列"');
    expect(html).toContain("继续发送");
  });
});

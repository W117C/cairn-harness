/** 运行中的三个入口不许混（第 9 点，2026-10-23；2026-12-07 业主裁改写）。
 *
 *  动因：运行中的 onSend 被三种意图共用——回车（默认）、「加入队列」钮、⌘↩ 打断并发送。
 *  任何一处传错意图，用户在界面上都看不出来（三种结局都显示「发出去了」），
 *  而后果差一整轮的工作：话可能插进正在跑的那轮，也可能排在老消息后面。
 *
 *  2026-12-07 之后的分岔：**回车=排队**（不再默认插话），插话=「插话」钮显式传 steer，
 *  队列钮传 forceQueue，⌘↩ 传 forceQueue+front。本判据钉的就是这四个岔口。
 *
 *  本仓无 jsdom（见 render-structure.test.tsx 头注），所以走 SSR 结构 + 源码断言两面。
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Composer } from "../src/renderer/components/Composer";
import { STR } from "../src/renderer/strings";
import { showQueueButton } from "../src/renderer/components/Composer";

const composerSrc = readFileSync(fileURLToPath(new URL("../src/renderer/components/Composer.tsx", import.meta.url)), "utf8");

describe("运行中：排队 / 插话 / 打断并发送 三个入口不混", () => {
  it("队列钮的点击传 forceQueue（否则「加入队列」实际会插话）", () => {
    // 源码面：队列钮那一行的 onClick 必须带 forceQueue: true
    expect(composerSrc).toMatch(/showQueueButton[\s\S]{0,400}submit\(\{\s*forceQueue:\s*true\s*\}\)/);
  });

  it("普通 Enter 走默认（排队）；⌘↩ 必须传 forceQueue（先排队再打断）", () => {
    // submit 的缺省调用点（Enter / 发送钮）不带强制参数 <<<
    expect(composerSrc).toMatch(/const submit = \(opts\?: \{ interrupt\?: boolean; forceQueue\?: boolean; front\?: boolean; steer\?: boolean \}\)/);
    // 两处显式 forceQueue：队列钮 + ⌘↩（打断并发送必须先排队，否则 onCancel 会把插进去的话一起杀掉）
    const occurrences = composerSrc.match(/forceQueue:\s*true/g) ?? [];
    expect(occurrences).toHaveLength(2);
    expect(composerSrc).toContain("e.metaKey || e.ctrlKey ? { interrupt: true, forceQueue: true, front: true }");
  });

  it("回车默认分支不携带插话意图；插话只走「插话」钮", () => {
    const enterLine = composerSrc.split("\n").find((line) => line.includes("submit(e.metaKey || e.ctrlKey"));
    expect(enterLine).toBeDefined();
    expect(enterLine).not.toContain("steer");
    // 显式插话：按钮存在，且点击真的把 steer 交给 submit。
    expect(composerSrc).toMatch(/showSteerButton[\s\S]{0,600}submit\(\{\s*steer:\s*true\s*\}\)/);
  });

  it("⌘↩ 的 front 与插话的 steer 必须真的交给 onSend", () => {
    // 第三参 forceQueue、第四参 front、第五参 forceSteer：只改字面量不传下去，意图就丢在半路。
    expect(composerSrc).toContain("opts?.front === true");
    expect(composerSrc).toContain("opts?.steer === true");
    expect(composerSrc).toMatch(/props\.onSend\(outgoing, stripRenderFields\(attachments\), opts\?\.forceQueue === true \|\| opts\?\.interrupt === true, opts\?\.front === true, opts\?\.steer === true\)/);
  });

  it("运行中且有草稿 ⇒ 队列钮出现（与插话钮同一判据，附件除外）", () => {
    expect(showQueueButton(true, true)).toBe(true);
    expect(showQueueButton(true, false)).toBe(false); // 空输入只留打断钮
    expect(showQueueButton(false, true)).toBe(false); // 空闲时不需要队列钮
  });

  it("运行中 SSR：打断钮在位、输入可用、不摆常驻「回车排队」", () => {
    // props 形状照 composer-running.test.tsx 的 base（Composer 有多处必填的读数面）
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
    const html = renderToStaticMarkup(<Composer {...base} running disabled={false} stopped={false} />);
    expect(html).toContain(`aria-label="${STR.composer.stopAria}"`);
    expect(html).not.toContain("回车排队");
    const ta = /<textarea[^>]*>/.exec(html)?.[0] ?? "";
    // 匹配落空时 ta 是 ""，否定断言会空过。
    expect(ta).toContain("<textarea");
    expect(ta).not.toContain("disabled"); // 运行中仍可打字（插话的前提）
  });
});

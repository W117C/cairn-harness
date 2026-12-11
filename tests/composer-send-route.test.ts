import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { steerRouteOf } from "../apps/desktop/src/renderer/send-queue";
import { showQueueButton, showSteerButton } from "../apps/desktop/src/renderer/components/composer-helpers";

// 2026-12-07 业主裁：**运行中回车=排队，插话=显式动作**。
// 事故形状：输入框占位一直写着「继续输入以排队后续修改」，代码却把运行中的回车
// 送进当前轮（插话）——文案与行为互相打脸。本文件钉住修正后的三条路。

const running = { sessionId: "s-1", running: true, forceQueue: false, attachmentCount: 0 } as const;

describe("运行中发送去向：默认排队，插话只认显式意图", () => {
  it("空闲（不在跑）：起新一轮", () => {
    expect(steerRouteOf({ ...running, running: false })).toBe("run");
  });

  it("空屏（没有活动会话）：起新一轮", () => {
    expect(steerRouteOf({ ...running, sessionId: null })).toBe("run");
  });

  it("运行中、无显式意图：排队——不再默认插话（本批核心）", () => {
    expect(steerRouteOf(running)).toBe("queue");
  });

  it("显式插话且无附件：steer", () => {
    expect(steerRouteOf({ ...running, forceSteer: true })).toBe("steer");
  });

  it("显式插话但带附件：回落 queue（附件要过下一轮的引用校验与装载）", () => {
    expect(steerRouteOf({ ...running, forceSteer: true, attachmentCount: 1 })).toBe("queue");
  });

  it("forceQueue（加入队列钮 / ⌘↩）优先于插话", () => {
    expect(steerRouteOf({ ...running, forceQueue: true, forceSteer: true })).toBe("queue");
  });

  it("带附件且无显式意图：排队", () => {
    expect(steerRouteOf({ ...running, attachmentCount: 2 })).toBe("queue");
  });
});

describe("按钮显隐判据（按钮不许说谎）", () => {
  it("插话钮：运行中 + 有话说 + 无附件才出现", () => {
    expect(showSteerButton(true, true, 0)).toBe(true);
    expect(showSteerButton(false, true, 0)).toBe(false);
    expect(showSteerButton(true, false, 0)).toBe(false);
    // 带附件时点它只会变成排队——不摆，免得按钮写着「插话」却做了别的事。
    expect(showSteerButton(true, true, 1)).toBe(false);
  });

  it("排队钮：运行中 + 有话说（既有口径不变）", () => {
    expect(showQueueButton(true, true)).toBe(true);
    expect(showQueueButton(true, false)).toBe(false);
    expect(showQueueButton(false, true)).toBe(false);
  });
});

describe("接线存在（纯函数写过但没人调用的回归）", () => {
  const composer = readFileSync(
    join(import.meta.dirname, "..", "apps/desktop/src/renderer/components/Composer.tsx"),
    "utf8",
  );

  it("Composer 确实渲染了插话钮并走 submit({ steer: true })", () => {
    expect(composer).toContain('className="send-btn steer"');
    expect(composer).toContain("submit({ steer: true })");
    expect(composer).toContain("showSteerButton(props.running, canSend");
  });

  it("回车默认分支不携带插话意图", () => {
    // ⌘↩ 只传 interrupt/forceQueue/front；回车传 undefined。任何一条带上 steer 都会让
    // 「默认排队」失效。
    const enterLine = composer.split("\n").find((line) => line.includes("submit(e.metaKey || e.ctrlKey"));
    expect(enterLine).toBeDefined();
    expect(enterLine).not.toContain("steer");
  });
});

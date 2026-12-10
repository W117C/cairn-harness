// 记忆沉淀不挡对话判卷（v7.3，owner 实证 2026-10-15「记忆沉淀挡住正常对话了」）。
// 病灶（真机勘定）：主会话 run 从不发 agent_status ⇒ 渲染层摘「运行中」的终态判据断粮；
// 用户切走会话（非活动事件路径点亮）后 run 收束永不清位 ⇒ send 只入队没人派（main 侧
// cancel 已「会话不在运行」，渲染层仍在转）。修法两层：
//   ① kernel-host run 收束补发合成终态（push-only）+ openSession 返回 running 实况；
//   ② 渲染层开会对账收敛陈旧标记；对话优先跳沉（onAsk 队列在场即拒 / send 运行中即拒）。
// 本文件判纯判据与接线哨兵；收束推送与 running 的语义断言在 kernel-host.test.ts。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { isSessionEndDistillAsk } from "../src/renderer/send-queue";
import { readAppShell } from "./helpers/app-surface";

describe("isSessionEndDistillAsk（沉淀审批辨识）", () => {
  it("distill 合并审批（args.trigger=session_end_distill）命中", () => {
    expect(isSessionEndDistillAsk({ tool: "remember", args: { trigger: "session_end_distill" } })).toBe(true);
  });

  it("手打记忆写入审批（同 tool、args 无 trigger）不命中——用户主动写记忆照常弹卡", () => {
    expect(isSessionEndDistillAsk({ tool: "remember", args: { path: "notes.md", content: "x" } })).toBe(false);
    expect(isSessionEndDistillAsk({ tool: "remember", args: {} })).toBe(false);
    expect(isSessionEndDistillAsk({ tool: "remember" })).toBe(false);
  });

  it("判据看 tool 与 args 两段：别的 tool 带同名 trigger、或 trigger 值不同，都不命中", () => {
    expect(isSessionEndDistillAsk({ tool: "bash", args: { trigger: "session_end_distill" } })).toBe(false);
    expect(isSessionEndDistillAsk({ args: { trigger: "session_end_distill" } })).toBe(false);
    expect(isSessionEndDistillAsk({ tool: "remember", args: { trigger: "manual" } })).toBe(false);
  });
});

describe("接线哨兵（源码级）", () => {
  const appSrc = readAppShell();
  const hostSrc = readFileSync(new URL("../src/main/kernel-host.ts", import.meta.url), "utf8");
  const queueSrc = readFileSync(new URL("../src/renderer/send-queue.ts", import.meta.url), "utf8");

  it("判据唯一处：触发串只在 send-queue.ts 出现一次，App/kernel-host 不得复制", () => {
    expect(queueSrc).toContain("isSessionEndDistillAsk");
    expect(queueSrc.match(/session_end_distill/g)?.length).toBe(1);
    expect(appSrc).not.toContain("session_end_distill");
    expect(hostSrc).not.toContain("session_end_distill");
  });

  it("onAsk：队列在场即拒沉淀审批（快销 + notice 明示），不占卡位不上屏", () => {
    expect(appSrc).toContain("isSessionEndDistillAsk(p)");
    // 2026-10-28（第 750 页）：读队列表必须与写**同键**——写方按 `runKey(workspace, sid)`
    // （限定键）存，此前这里按**裸 sid** 读 ⇒ 永远读到 undefined ⇒ 这条守卫**从不触发**
    // ⇒ 本该被快销的沉淀审批卡照样弹出来，挡住用户已经排队的下一条消息。
    // 哨兵因此从「裸 id 读」升到「限定键读」：钉住的是**意图**（守卫要读对那张表），
    // 不是某一行写法。
    expect(appSrc).toContain("const askKey = sid === \"\" ? \"\" : runKey(askWorkspace, sid);");
    expect(appSrc).toContain("sendQueue.current.get(askKey)");
    expect(appSrc).not.toContain("sendQueue.current.get(sid)");
    expect(appSrc).toContain('window.agent.decide(p.askId, false, "once", "superseded")');
    expect(appSrc).toContain("已跳过本轮全局记忆写入（你在继续对话；下次收尾再试）");
  });

  it("send：运行中发送时，仍在等待的沉淀审批按新消息作废", () => {
    // 同拍入队后，收尾记忆卡跟其他待批卡一起作废。
    expect(appSrc).toContain("const pendingAsks = askById.current.get(sendKey) ?? [];");
    expect(appSrc).toContain("pendingAsks.find((ask) => isSessionEndDistillAsk(ask))");
    expect(appSrc).toContain('window.agent.decide(ask.askId, false, "once", "superseded")');
  });

  it("openSession 开会对账：running 实况收敛陈旧标记（在跑补上、已收束摘掉）", () => {
    expect(appSrc).toContain("running?: boolean");
    expect(appSrc).toContain('typeof r.running === "boolean"');
    // 2026-12-07 第一批 b：对账从「删 runningSet」升到「状态机 reconcile」——真在跑时
    // 连 runId/startedAt 一并认领（同一轮才接得上）。
    expect(appSrc).toContain("runStore.reconcile(openKey, {");
    expect(appSrc).toContain("running: r.running");
  });

  it("kernel-host 收束补发合成终态：三态映射 + openSession.running/runId 实况", () => {
    expect(hostSrc).toContain("let settledOk = false");
    expect(hostSrc).toContain("settledOk = res.ok === true");
    expect(hostSrc).toContain('controller.signal.aborted ? "cancelled" : deniedByUser ? "denied" : settledOk ? "done" : "failed"');
    // push-only 的机械面：直调 deps.outbox（不经 setAppHooks.onEvent 的 ownAppends 计数链）——
    // 「不落 JSONL」由 kernel-host.test.ts 的盘面语义断言钉住。
    expect(hostSrc).toContain('deps.outbox("onEvent", {');
    // 2026-12-07 第一批 b：主会话终态换成 run_finished（带身份），不再发无身份的 agent_status。
    expect(hostSrc).toContain('type: "run_finished"');
    expect(hostSrc).toContain("run_id: runId");
    expect(hostSrc).toContain("const live = runControllers.get(id);");
    expect(hostSrc).toContain("runId: live.runId");
  });
});

// 第十一遍分层裁决（项目层免批 / 全局层合并批）的接线哨兵；语义判卷在根仓
// tests/distill.test.ts（gate 四型 + 无审批口 fail-closed）与 tests/memory-runner.test.ts（落盘面）。
describe("沉淀分层审批（接线哨兵）", () => {
  const distillSrc = readFileSync(new URL("../../../src/agent/memory/distill.ts", import.meta.url), "utf8");
  const runnerSrc = readFileSync(new URL("../../../src/main/agent-runner.ts", import.meta.url), "utf8");
  const tailSrc = readFileSync(new URL("../../../src/main/runner-post-loop.ts", import.meta.url), "utf8");

  it("distill.ts：按 args.scope 分流（项目层免批直写 / 全局层合并审批问一次）", () => {
    expect(distillSrc).toContain('out.args.scope === "global"');
    expect(distillSrc).toContain("let globalApproval: boolean | null = null");
    expect(distillSrc).toContain('auto: { layer: "X-distill", verdict: "auto-approved" }');
  });

  it("agent-runner：全局层送审带 scope=global 标记（对话优先跳沉的 trigger 判据仍命中）", () => {
    expect(runnerSrc).toContain("await scheduleSessionEndDistill({");
    expect(tailSrc).toContain('{ trigger: "session_end_distill", scope: "global" }');
  });
});

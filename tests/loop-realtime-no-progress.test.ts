import { describe, expect, it } from "vitest";
import { DELIVERY_GUARD_CALL_ID, UNSEEN_PAGE_DELIVERY } from "../src/agent/delivery-guard";
import { HARNESS_VERIFY_CALL_ID, runLoop, type LoopOptions } from "../src/agent/loop";
import { HookEngine } from "../src/agent/plugins/hooks";
import { createSteeringChannel } from "../src/agent/steering-channel";
import type { AgentEvent } from "../src/events";
import type { ModelOutput, Provider, ProviderMessage } from "../src/providers";
import type { Tool } from "../src/tools";

const READ_PLAN = [
  { name: "grep", args: { pattern: "alpha" } },
  { name: "read_file", args: { path: "note.txt" } },
  { name: "grep", args: { pattern: "alpha" } },
  { name: "read_file", args: { path: "note.txt" } },
  { name: "grep", args: { pattern: "alpha" } },
  { name: "read_file", args: { path: "note.txt" } },
] as const;

const readTool = (name: string): Tool => ({
  name,
  async run() {
    return { ok: true, output: name === "grep" ? "ALPHA_RESULT" : "NOTE_RESULT" };
  },
});

type PlanStep = Pick<Extract<ModelOutput, { type: "tool_call" }>, "name" | "args"> & { id?: string };
const VERIFY = { name: "verify", args: {} };
const redVerify = {
  async run() { return { ok: false, results: [{ command: "check", ok: false, output: "red" }] }; },
};

function hookAtSix(effect: "block" | "post-block" | "context" | AbortController) {
  const hooks = new HookEngine({ workspace: "/tmp", pluginDataRoot: "/tmp", mode: "auto", hooks: [] });
  const run = hooks.run.bind(hooks);
  hooks.run = async (event, payload) => {
    const result = await run(event, payload);
    if (payload.tool_use_id === "read-6") {
      if (event === "PreToolUse" && effect === "block") result.blocked = true;
      if (event === "PostToolUse" && effect === "post-block") result.blocked = true;
      if (event === "PostToolUse" && effect === "context") result.additionalContext = "新线索";
      if (event === "PostToolUse" && effect instanceof AbortController) effect.abort();
    }
    return result;
  };
  return hooks;
}

async function runAlternating(options: Partial<LoopOptions> = {}, plan: readonly PlanStep[] = READ_PLAN) {
  const log: AgentEvent[] = [];
  const requests: ProviderMessage[][] = [];
  let request = 0;
  const provider: Provider = {
    async *stream(messages) {
      requests.push(messages);
      request += 1;
      const next = plan[request - 1];
      if (next !== undefined) {
        yield { type: "tool_call", id: next.id ?? "read-" + String(request), name: next.name, args: next.args };
      } else {
        yield { type: "assistant_message", content: "收工" };
      }
    },
  };

  await runLoop({
    provider,
    events: { async append(event) { log.push(event); } },
    workspace: "/tmp",
    userMessage: "查一下",
    stuckNudge: true,
    tools: { grep: readTool("grep"), read_file: readTool("read_file") },
    ...options,
  });
  return { log, requests };
}

const toolResults = (log: AgentEvent[]) =>
  log.filter((event) => event.type === "tool_result") as Extract<AgentEvent, { type: "tool_result" }>[];

const hintedCalls = (log: AgentEvent[]) => toolResults(log).filter((event) => "progressHint" in event).map((event) => event.callId);

function expectTwoHintedSegments(log: AgentEvent[], afterSix: ProviderMessage[], afterTwelve: ProviderMessage[]) {
  const output = "NOTE_RESULT\n[no-progress] 两项查找已交替 3 轮，结果未变。建议换条件或说明缺什么。";
  const segment = ["ALPHA_RESULT", "NOTE_RESULT", "ALPHA_RESULT", "NOTE_RESULT", "ALPHA_RESULT", output];
  const hint = { kind: "alternating_thrash", cycles: 3 };
  const results = toolResults(log);
  expect(log.filter((e) => e.type === "tool_call")).toMatchObject(
    [...READ_PLAN, ...READ_PLAN].map((step, i) => ({ ...step, id: `read-${i + 1}` })),
  );
  expect(results).toMatchObject([...segment, ...segment].map((text, i) => ({ callId: `read-${i + 1}`, ok: true, output: text })));
  expect(hintedCalls(log)).toEqual(["read-6", "read-12"]);
  expect([results[5]!.progressHint, results[11]!.progressHint]).toStrictEqual([hint, hint]);
  expect(afterSix).toContainEqual({ role: "tool", tool_call_id: "read-6", content: output });
  expect(afterTwelve).toContainEqual({ role: "tool", tool_call_id: "read-12", content: output });
}

async function runClosingBoundary(before: number, boundary: "surface-error" | "no-surface" | "delivery") {
  const log: AgentEvent[] = [];
  const requests: ProviderMessage[][] = [];
  const page = boundary === "delivery";
  const write = { type: "tool_call", id: "write", name: "write_file", args: { path: page ? "virtual.html" : "virtual.txt" } } as const;
  // 连续取同一串交替查找：前段为 5 步时，续跑必须从 read_file 而非 grep 开始。
  const reads = [...READ_PLAN, ...READ_PLAN].slice(0, before + 6).map((step, i) => ({
    type: "tool_call" as const, id: `read-${i + 1}`, ...step,
  }));
  const close: ModelOutput = page
    ? { type: "assistant_message", content: "页面写好了" }
    : { type: "turn_truncated", callId: "cut", outcome: "output_budget", stop_reason: "max_tokens" };
  const script: ModelOutput[] = [write, ...reads.slice(0, before), close, ...reads.slice(before), { type: "assistant_message", content: "收工" }];
  let probes = 0;
  await runLoop({
    workspace: import.meta.dirname, userMessage: page ? "做一个网页" : "写入后查一下",
    mode: "auto", interactive: true, stuckNudge: true, autoVerify: !page,
    verify: { ...redVerify, async surface() {
      probes++;
      if (boundary === "surface-error" && probes === 1) throw new Error("probe failed");
      return false;
    } },
    tools: {
      grep: readTool("grep"), read_file: readTool("read_file"), render_image: readTool("render_image"),
      write_file: { name: "write_file", async run() { return { ok: true, output: "已写入", change: "created" as const }; } },
    },
    events: { async append(event) { log.push(event); } },
    provider: { async *stream(messages) {
      requests.push(messages);
      yield script[requests.length - 1]!;
    } },
  });
  expect(probes).toBe(page ? 0 : 2);
  expect(requests).toHaveLength(script.length);
  expect(log.filter((e) => e.type === "tool_call")).toEqual([write, ...reads]);
  expect(toolResults(log)[0]).toMatchObject({ callId: "write", ok: true, change: "created", output: "已写入" });
  const atClose = log.indexOf(toolResults(log)[before]!);
  expect(log[atClose]).toMatchObject({ callId: `read-${before}` });
  expect(log[atClose + 1]).toEqual(close);
  const next = log.findIndex((e) => e.type === "tool_call" && e.id === `read-${before + 1}`);
  return { log, requests, before, evidence: log.slice(atClose + 2, next), resumed: requests[before + 2]! };
}

function expectClosingHints({ log, requests, before }: Awaited<ReturnType<typeof runClosingBoundary>>, hints: string[]) {
  expect(hintedCalls(log)).toEqual(hints);
  const results = toolResults(log).filter((e) => e.callId.startsWith("read-"));
  expect(results).toHaveLength(before + 6);
  for (const [i, receipt] of results.entries()) {
    const callId = `read-${i + 1}`;
    const hinted = hints.includes(callId);
    const output = (i % 2 === 0 ? "ALPHA_RESULT" : "NOTE_RESULT")
      + (hinted ? "\n[no-progress] 两项查找已交替 3 轮，结果未变。建议换条件或说明缺什么。" : "");
    expect(receipt).toMatchObject({ callId, ok: true, output });
    if (hinted) expect(receipt.progressHint).toStrictEqual({ kind: "alternating_thrash", cycles: 3 });
    // 一次写入，前后段之间还有一次无工具收束；读回执必须出现在紧邻的自然请求里。
    expect(requests[i + (i < before ? 2 : 3)]!.at(-1)).toEqual({ role: "tool", tool_call_id: callId, content: output });
  }
}

describe("runLoop 实时交替无进展提示", () => {
  it("实时提示紧跟手动验证红：只补往返事实，不再给 R3 指令；事件配对与请求数不变", async () => {
    const plan = [...READ_PLAN, VERIFY];
    const { log, requests } = await runAlternating({ verify: redVerify }, plan);
    const off = await runAlternating({ verify: redVerify, stuckNudge: false }, plan);
    expect(requests).toHaveLength(8);
    expect(off.requests).toHaveLength(8);
    expect(log.map((event) => event.type)).toEqual(off.log.map((event) => event.type));
    expect(log.slice(-4)).toMatchObject([
      { type: "tool_call", id: "read-7", name: "verify" },
      { type: "verify_result", callId: "read-7", ok: false, attempt: 1 },
      { type: "tool_result", callId: "read-7", ok: false },
      { type: "assistant_message" },
    ]);
    expect(hintedCalls(log)).toEqual(["read-6"]);
    expect(hintedCalls(off.log)).toEqual([]);
    expect(toolResults(off.log)[6]!.output).toMatch(/\[no-progress\].*往返.*换一个探针/);
    const receipt = toolResults(log)[6]!.output;
    expect(receipt).toContain("red");
    expect(receipt).toContain("此前两项查找往返 3 轮");
    expect(receipt).not.toMatch(/\[no-progress\]|换|建议|说明卡点/);
    expect(requests[7]).toContainEqual({ role: "tool", tool_call_id: "read-7", content: receipt });
  });

  it("同段持续 16 步仍只提示一次，末尾验证保留往返事实和独立 R1 连红", async () => {
    const plan = [VERIFY, ...READ_PLAN, ...READ_PLAN, ...READ_PLAN.slice(0, 4), VERIFY];
    const { log, requests } = await runAlternating({ verify: redVerify }, plan);
    expect(requests).toHaveLength(19);
    expect(hintedCalls(log)).toEqual(["read-7"]);
    const results = toolResults(log);
    expect(results.slice(0, -1).filter((r) => r.output.includes("[no-progress]"))).toHaveLength(1);
    expect(results[17]!.output).toMatch(/\[no-progress\].*连红 2 次/);
    expect(results[17]!.output).toContain("此前两项查找往返 3 轮");
    expect(results[17]!.output.match(/\[no-progress\]/g)).toHaveLength(1);
  });

  it.each([
    { reason: "人工审批通过", extra: { gate: { layer: "L4-risk", verdict: "approved" } } },
    { reason: "审批拒绝", extra: { ok: false, gate: { layer: "L4-risk", verdict: "rejected" } } },
    { reason: "工具失败", extra: { ok: false } },
    { reason: "融合写入", extra: { fusedWrite: true } },
    { reason: "变更清单", extra: { changedPaths: ["note.txt"] } },
    { reason: "附图", extra: { images: [{ type: "image" as const, dataUrl: "data:image/png;base64,AA==" }] } },
    { reason: "图像产物", extra: { artifact: { kind: "image" as const, path: "out.png" } } },
    { reason: "自报拦截与成功矛盾", extra: { blockedBy: "permission" } },
    { reason: "自报提示字段", extra: { progressHint: { kind: "alternating_thrash", cycles: 3 } } },
    { reason: "工具附加上下文", extra: { additionalContext: "新线索" } },
  ])("第六步$reason：该步不计，接下来完整 6 步才报", async ({ extra }) => {
    const { log } = await runAlternating({
      tools: {
        grep: readTool("grep"),
        read_file: { name: "read_file", async run(_, ctx) {
          return { ok: true, output: "NOTE_RESULT", ...(ctx.callId === "read-6" ? extra : {}) };
        } },
      },
    }, [...READ_PLAN, ...READ_PLAN]);
    expect(hintedCalls(log)).toEqual(["read-12"]);
    expect(toolResults(log).filter((r) => r.output.includes("[no-progress]")).map((r) => r.callId)).toEqual(["read-12"]);
  });

  it("自动放行且未用动态解析的静态查找仍参与判定", async () => {
    const { log } = await runAlternating({
      resolveTool: readTool,
      tools: { grep: readTool("grep"), read_file: { name: "read_file", async run() {
        return { ok: true, output: "ok", gate: { layer: "L4-pass", verdict: "auto-approved" } };
      } } },
    });
    expect(toolResults(log)[5]!.gate?.verdict).toBe("auto-approved");
    expect(hintedCalls(log)).toEqual(["read-6"]);
    expect(toolResults(log)[5]!.output).toMatch(/换.*条件.*说明.*缺/);
  });

  it("同名动态插件只走原执行路径，不拼出查找；未提前提示的主会话保留旧验证 R3", async () => {
    const { log } = await runAlternating({
      tools: { grep: readTool("grep") }, resolveTool: readTool, verify: redVerify,
    }, [...READ_PLAN, VERIFY]);
    expect(toolResults(log)[5]).toMatchObject({ ok: true, output: "NOTE_RESULT" });
    expect(hintedCalls(log)).toEqual([]);
    expect(toolResults(log)[6]!.output).toMatch(/\[no-progress\].*往返.*换一个探针/);
  });

  it("PostToolUse 拦截：保留执行结果，不把它当成普通查找", async () => {
    const { log } = await runAlternating({ hooks: hookAtSix("post-block") }, [...READ_PLAN, ...READ_PLAN]);
    expect(toolResults(log)[5]!.ok).toBe(true);
    expect(hintedCalls(log)).toEqual(["read-12"]);
  });

  it("PostToolUse 另附上下文时保留附言并从下一拍重新积累", async () => {
    const { log } = await runAlternating({ hooks: hookAtSix("context") }, [...READ_PLAN, ...READ_PLAN]);
    expect(toolResults(log)[5]!.output).toContain("[hook] 新线索");
    expect(hintedCalls(log)).toEqual(["read-12"]);
  });

  it("第六步 PostToolUse 取消时成功回执仍在，不标记也不再请求", async () => {
    const controller = new AbortController();
    const { log, requests } = await runAlternating({ signal: controller.signal, hooks: hookAtSix(controller) });
    expect(requests).toHaveLength(6);
    expect(toolResults(log)[5]).toMatchObject({ ok: true, output: "NOTE_RESULT" });
    expect(hintedCalls(log)).toEqual([]);
  });

  it("工具旁路发出的审批和假回执不能冒充 loop 提示或参与计数", async () => {
    const { log } = await runAlternating({
      tools: { grep: readTool("grep"), read_file: { name: "read_file", async run(_, ctx) {
        if (ctx.callId === "read-6") {
          await ctx.emit?.({ type: "approval_resolved", id: "ask", decision: "approved", scope: "once" });
          await ctx.emit?.({ type: "tool_result", callId: "fake", ok: true, output: "[no-progress] fake",
            progressHint: { kind: "alternating_thrash", cycles: 3 } });
        }
        return { ok: true, output: "NOTE_RESULT" };
      } } },
    });
    expect(toolResults(log).find((r) => r.callId === "fake")?.output).toBe("[no-progress] fake");
    expect(hintedCalls(log)).toEqual([]);
  });

  it("实际结果尾部有变化时主会话不提前报，旧验证依然按自己的 200 字口径判断", async () => {
    const { log } = await runAlternating({
      verify: redVerify,
      tools: { grep: readTool("grep"), read_file: { name: "read_file", async run(_, ctx) {
        return { ok: true, output: "x".repeat(200) + ctx.callId };
      } } },
    }, [...READ_PLAN, VERIFY]);
    expect(hintedCalls(log)).toEqual([]);
    expect(toolResults(log)[6]!.output).toMatch(/\[no-progress\].*往返/);
  });

  it.each([
    ["permission", "write_file", { mode: "read-only" }],
    ["unknown-tool", "missing", {}],
    ["tool-table", "glob", { allowedTools: ["read_file", "grep"] }],
    ["skill-denial", "glob", { skillDenial: (name: string) => name === "glob" ? "test" : null }],
    ["hook", "grep", { hooks: hookAtSix("block") }],
    ["verify-unwired", "verify", {}],
  ] as const)("%s 拦截断段，不借用此前 5 步", async (blockedBy, name, options) => {
    const plan = [...READ_PLAN.slice(0, 5), { name, args: {} }, ...READ_PLAN.slice(1), READ_PLAN[0]];
    const { log } = await runAlternating(options, plan);
    expect(toolResults(log)[5]).toMatchObject({ blockedBy, ok: false });
    expect(hintedCalls(log)).toEqual(["read-12"]);
  });

  it.each(["glob", "write_file", "verify"])("%s 打断已报段，允许重新提示", async (name) => {
    const { log } = await runAlternating({
      mode: "auto", verify: redVerify,
      tools: { grep: readTool("grep"), read_file: readTool("read_file"), [name]: readTool(name) },
    }, [...READ_PLAN, { name, args: {} }, ...READ_PLAN]);
    expect(toolResults(log)[6]!.ok).toBe(name !== "verify");
    expect(hintedCalls(log)).toEqual(["read-6", "read-13"]);
  });

  it("第 5 步后实际插话才断段，空白插话不打断", async () => {
    let step = 0;
    const { log } = await runAlternating({ steering: { take() {
      step++;
      return step === 6 ? ["先看另一处"] : ["  "];
    } } }, [...READ_PLAN, ...READ_PLAN]);
    expect(log.filter((e) => e.type === "user_message")).toHaveLength(2);
    expect(hintedCalls(log)).toEqual(["read-11"]);
  });

  it("同一日志的新 run 不借上一轮末尾 5 步", async () => {
    const log: AgentEvent[] = [];
    const events = { async append(e: AgentEvent) { log.push(e); } };
    await runAlternating({ events, runId: "run:1" }, READ_PLAN.slice(0, 5));
    await runAlternating({ events, runId: "run:13" }, [...READ_PLAN.slice(1), READ_PLAN[0]]);
    expect(hintedCalls(log)).toEqual(["read-6"]);
  });

  it("第 6 步已提示后实际插话，原样继续到第 12 步才再次提示", async () => {
    const log: AgentEvent[] = [];
    const steering = createSteeringChannel();
    const { requests } = await runAlternating({
      steering,
      events: { async append(event) {
        log.push(event);
        if (event.type === "tool_result" && event.callId === "read-6") steering.push("原样再查一次");
      } },
    }, [...READ_PLAN, ...READ_PLAN]);
    expect(log.slice(12, 15)).toMatchObject([
      { type: "tool_result", callId: "read-6" },
      { type: "user_message", content: "原样再查一次", origin: { kind: "steering", step: 6 } },
      { type: "tool_call", id: "read-7" },
    ]);
    expect(requests).toHaveLength(13);
    expect(requests[6]!.at(-1)).toEqual({ role: "user", content: "原样再查一次" });
    expectTwoHintedSegments(log, requests[6]!, requests[12]!);
  });

  it("第 6 步已提示后同一日志开新 run，原样再走满 6 步才再次提示", async () => {
    const log: AgentEvent[] = [];
    const events = { async append(e: AgentEvent) { log.push(e); } };
    const first = await runAlternating({ events, runId: "run:1" });
    const nextPlan = READ_PLAN.map((step, i) => ({ ...step, id: `read-${i + 7}` }));
    const second = await runAlternating({ events, runId: "run:15" }, nextPlan);
    expect(log.slice(12, 16)).toMatchObject([
      { type: "tool_result", callId: "read-6" },
      { type: "assistant_message", content: "收工" },
      { type: "user_message", content: "查一下" },
      { type: "tool_call", id: "read-7" },
    ]);
    expect(first.requests).toHaveLength(7);
    expect(second.requests).toHaveLength(7);
    expectTwoHintedSegments(log, first.requests[6]!, second.requests[6]!);
  });

  it("第 5 步后重放一次不推进也不打断，真正的新提交才提示", async () => {
    const { log, requests } = await runAlternating({}, [
      ...READ_PLAN.slice(0, 5), { ...READ_PLAN[5], id: "read-2" }, READ_PLAN[5],
    ]);
    expect(requests).toHaveLength(8);
    expect(toolResults(log)).toHaveLength(6);
    expect(hintedCalls(log)).toEqual(["read-7"]);
  });

  it("自动验证红后原路返修，不把验证前后的查找拼成一段", async () => {
    let request = 0;
    const { log } = await runAlternating({
      mode: "auto", autoVerify: true, autoVerifyRepair: true, verify: redVerify,
      tools: { grep: readTool("grep"), read_file: readTool("read_file"), write_file: readTool("write_file") },
      provider: { async *stream() {
        request++;
        if (request === 1) {
          yield { type: "tool_call", id: "write", name: "write_file", args: {} };
          for (const [i, step] of READ_PLAN.slice(0, 5).entries()) yield { type: "tool_call", id: String(i), ...step };
        } else if (request === 3) yield { type: "tool_call", id: "repair", ...READ_PLAN[5] };
        else yield { type: "assistant_message", content: "收工" };
      } },
    });
    expect(request).toBe(4);
    expect(log.filter((e) => e.type === "verify_result")).toMatchObject([{ auto: true, ok: false }]);
    expect(toolResults(log).at(-1)?.callId).toBe("repair");
    expect(hintedCalls(log)).toEqual([]);
  });

  const closingCases = [
    { before: 5, hints: ["read-11"] },
    { before: 6, hints: ["read-6", "read-12"] },
  ];

  it.each(closingCases)("查找 $before 步后自动验证探测抛错，截断续跑满 6 步才提示", async ({ before, hints }) => {
    const control = await runClosingBoundary(before, "no-surface");
    expect(control.evidence).toEqual([]);
    expect(control.log.filter((e) => e.type === "verify_result")).toEqual([]);
    expect(control.resumed.at(-1)).toMatchObject({ role: "user", content: expect.stringContaining("别当成已答完") });
    expectClosingHints(control, ["read-6"]);

    const trace = await runClosingBoundary(before, "surface-error");
    expect(trace.evidence).toEqual([{
      type: "verify_result", callId: HARNESS_VERIFY_CALL_ID, auto: true, ok: false, cause: "hook-error",
      attempt: 1, maxAttempts: 3,
      results: [{ command: "(verify surface)", ok: false, output: "probe failed", cause: "hook-error", exitCode: null }],
    }]);
    expect(trace.log.filter((e) => e.type === "verify_result")).toHaveLength(1);
    expect(trace.resumed.slice(-2)).toMatchObject([
      { role: "user", content: expect.stringContaining("别当成已答完") },
      { role: "user", content: expect.stringContaining("probe failed") },
    ]);
    expectClosingHints(trace, hints);
  });

  it.each(closingCases)("查找 $before 步后未渲染网页触发交付断言，返修满 6 步才提示", async ({ before, hints }) => {
    const trace = await runClosingBoundary(before, "delivery");
    expect(trace.log.filter((e) => e.type === "verify_result" || e.type === "turn_truncated")).toEqual([]);
    expect(trace.evidence).toEqual([{ type: "tool_result", callId: DELIVERY_GUARD_CALL_ID, ok: false, output: UNSEEN_PAGE_DELIVERY }]);
    expect(toolResults(trace.log).filter((e) => !e.ok)).toEqual(trace.evidence);
    expect(trace.resumed.at(-1)).toEqual({ role: "user", content: UNSEEN_PAGE_DELIVERY });
    expectClosingHints(trace, hints);
  });

  it("第六个成功只读回执才提示一次，下一次自然请求能看到提示且不增加请求", async () => {
    const { log, requests } = await runAlternating();
    const results = toolResults(log);

    expect(requests).toHaveLength(7);
    expect(results).toHaveLength(6);
    expect(results.slice(0, 5).every((event) => !event.output.includes("[no-progress]"))).toBe(true);
    expect(results[5]).toMatchObject({
      progressHint: { kind: "alternating_thrash", cycles: 3 },
    });
    expect(results.filter((event) => event.output.includes("[no-progress]"))).toHaveLength(1);
    expect(results[5]!.output).toContain("两项查找已交替 3 轮");
    expect(requests[6]!.some((message) => message.role === "tool" && typeof message.content === "string" && message.content.includes("[no-progress]"))).toBe(true);
  });

  it("不打开 stuckNudge 时不提前提示，但旧 verify R3 路径仍然保留", async () => {
    const log: AgentEvent[] = [];
    let step = 0;
    const provider: Provider = {
      async *stream() {
        step += 1;
        const next = READ_PLAN[step - 1];
        if (next !== undefined) {
          yield { type: "tool_call", id: "read-" + String(step), name: next.name, args: next.args };
        } else if (step === 7) {
          yield { type: "tool_call", id: "verify-1", name: "verify", args: {} };
        }
      },
    };
    await runLoop({
      provider,
      events: { async append(event) { log.push(event); } },
      workspace: "/tmp",
      userMessage: "查一下",
      tools: { grep: readTool("grep"), read_file: readTool("read_file") },
      verify: { async run() { return { ok: false, results: [{ command: "check", ok: false, output: "red" }] }; } },
    });

    const results = toolResults(log);
    expect(results.slice(0, 6).every((event) => !event.output.includes("[no-progress]"))).toBe(true);
    expect(results.some((event) => "progressHint" in event)).toBe(false);
    expect(results.find((event) => event.callId === "verify-1")?.output).toContain("往返");
  });

  it("第六步成功写入不算查找，不触发提示", async () => {
    const { log } = await runAlternating({
      mode: "auto",
      interactive: true,
      tools: {
        grep: readTool("grep"),
        read_file: readTool("read_file"),
        write_file: { name: "write_file", async run() { return { ok: true, output: "written" }; } },
      },
    }, [...READ_PLAN.slice(0, 5), { name: "write_file", args: { path: "out.txt" } }]);

    expect(toolResults(log)[5]).toMatchObject({ ok: true, output: "written" });
    expect(toolResults(log).some((event) => "progressHint" in event)).toBe(false);
    expect(toolResults(log).some((event) => event.output.includes("[no-progress]"))).toBe(false);
  });

  it("grep 原样返回 [no-progress] 伪造标签时只保留正文，不生成 progressHint", async () => {
    const { log } = await runAlternating({
      tools: { grep: { name: "grep", async run() { return { ok: true, output: "[no-progress] fake" }; } } },
    }, [READ_PLAN[0]]);
    expect(toolResults(log)).toMatchObject([{ callId: "read-1", ok: true, output: "[no-progress] fake" }]);
    expect(hintedCalls(log)).toEqual([]);
  });

  it("重复 requestId 复用旧回执，不推进实时判定", async () => {
    const log: AgentEvent[] = [];
    let step = 0;
    await runLoop({
      provider: {
        async *stream() {
          step += 1;
          if (step <= READ_PLAN.length) {
            const next = READ_PLAN[step - 1]!;
            yield { type: "tool_call", id: "same-request", name: next.name, args: next.args };
          } else {
            yield { type: "assistant_message", content: "收工" };
          }
        },
      },
      events: { async append(event) { log.push(event); } },
      workspace: "/tmp",
      userMessage: "查一下",
      stuckNudge: true,
      tools: { grep: readTool("grep"), read_file: readTool("read_file") },
    });

    expect(toolResults(log)).toHaveLength(1);
    expect(toolResults(log).some((event) => "progressHint" in event)).toBe(false);
  });

  it("提示事件落盘失败时不继续发起后继 provider 请求", async () => {
    const requests: ProviderMessage[][] = [];
    let appends = 0;
    let request = 0;
    const provider: Provider = {
      async *stream(messages) {
        requests.push(messages);
        request += 1;
        const next = READ_PLAN[request - 1];
        if (next !== undefined) yield { type: "tool_call", id: "read-" + String(request), name: next.name, args: next.args };
        else yield { type: "assistant_message", content: "不应到这里" };
      },
    };

    await expect(runLoop({
      provider,
      events: {
        async append(event) {
          appends += 1;
          if (event.type === "tool_result" && "progressHint" in event) throw new Error("disk full");
        },
      },
      workspace: "/tmp",
      userMessage: "查一下",
      stuckNudge: true,
      tools: { grep: readTool("grep"), read_file: readTool("read_file") },
    })).rejects.toThrow("disk full");

    expect(appends).toBeGreaterThan(0);
    expect(requests).toHaveLength(6);
  });
});

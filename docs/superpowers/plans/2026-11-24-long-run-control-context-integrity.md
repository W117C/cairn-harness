# 长任务控制面与上下文完整性 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 Cairn 的长任务在目标漂移或成本不可判时暂停/停止，并在压缩后仍保留目标控制事实、可回取工具原文和早期会话证据。

**Architecture:** 保持现有 append-only 事件日志和 goal 状态机；纯函数负责预算、成本完整性、漂移分类与压缩保护，loop 只做 run 内工具拦截，main 负责写既有 `goal_paused/goal_stopped`。上下文修复局限于 workspace 接线和当前会话历史全扫，不引入新事件类型、存储面或 IPC。

**Tech Stack:** TypeScript、Node.js、Vitest、OpenAI 兼容消息协议、JSONL 事件日志、Electron 主进程（仅宿主接线）。

**Spec:** `docs/superpowers/specs/2026-11-24-long-run-control-context-integrity-design.md`（提交 `b158425f`）。

## Global Constraints

- 实施前通过 `superpowers:using-git-worktrees` 创建隔离工作树；不得复用团队/IM 的 `.worktrees/b1-red-tests-20261124`。
- 核心 `src/agent/` 与 `src/events/` 保持 Electron-free；main 只通过注入回调接线。
- 不新增事件类型、持久化表、IPC 通道或用户可见工具参数；只扩展 `TOOL_BLOCK_REASONS` 的 `goal-drift` 枚举。
- 每个行为先写会红的测试并实跑观察失败，再写最小实现；不得修改冻结判据或放宽旧断言来制造绿灯。
- 所有定向 Vitest 命令固定 `--maxWorkers=2`；核心全量使用 `pnpm test:capped`。
- 保留工作树中所有无关未提交文件；每个 commit 只添加本任务明确列出的文件。
- 不扩展到 M7 记忆重构、工具 schema/MCP/supervisor、团队/IM、桌面视觉、打包或真实通道。
- 确定性夹具、真实 provider 评测和 HEAD 认证分开记录；未运行的项写 `missing/unverified`，不得写 `pass`。
- 每个任务末尾的 commit 是计划步骤；实际执行者必须先获得该批代码提交授权。

---

## File Structure

### Production files

- `src/agent/goal.ts`：预算输入、成本完整性、续跑/暂停/停止判据、提醒文案。
- `src/agent/goal-drift.ts`：delta/message 统一取料、用户授权抑制、漂移动作分类与暂停原因。
- `src/events/types.ts`：`TOOL_BLOCK_REASONS` 增加 `goal-drift`，不增加事件类型。
- `src/agent/loop.ts`：run 内漂移安全闸、配对 `tool_result`、取消/异常优先级。
- `src/main/agent-runner.ts`：向 loop 注入漂移回调；交互暂停、无人值守停止。
- `src/main/goal-handlers.ts`：跨轮成本暂停、自然结束漂移暂停、既有控制事件落流。
- `src/agent/compaction.ts`：keep-first 保护最新 `goal_paused/goal_resumed`。
- `src/agent/session-provider.ts`：`computePrune` 传真实 workspace。
- `src/agent/history-search.ts`：默认全扫当前会话来源视图。

### Test files

- `tests/goal-stop-decision.test.ts`：非法预算、成本完整性、pause 判据。
- `tests/goal-price.test.ts`：混合未知/已知、上界、缺失 worker 成本。
- `tests/goal-continue.test.ts`：非法预算零事件、自然结束漂移暂停。
- `tests/goal-drift.test.ts`：message-only、双发去重、授权抑制、动作分类。
- `tests/tool-block-witness.test.ts`：`goal-drift` 结构原因枚举与出口分母。
- `tests/loop-goal-drift.test.ts`：run 内零工具执行、配对回执、取消/异常优先级。
- `tests/long-run-control.test.ts`：真实 `handleAgentRun → JSONL → replay` 端到端场景。
- `tests/compaction-goal-keepfirst.test.ts`：pause/resume 跨压缩保护。
- `tests/session-prune-attachments.test.ts`：生产 workspace 回取与区外拒绝。
- `tests/history-search.test.ts`、`tests/search-history-tool.test.ts`：513+ 旧事实与来源引用。

### Evidence files

- `outputs/long-run-control-2026-11-24/VALIDATION.json`：非 TS 证据，记录工作树/提交身份、命令、退出码、测试计数、并发档位和未验证项。

---

### Task 1: 非法美元上限必须拒收且零事件

**Files:**

- Modify: `src/agent/goal.ts:71-104`
- Test: `tests/goal-stop-decision.test.ts:52-86`
- Test: `tests/goal-continue.test.ts:86-98`

**Interfaces:**

- Consumes: `parseGoalSpec(raw: unknown): GoalParseResult`。
- Produces: 签名不变；`maxUsd` 缺省/显式 `0` 返回 `spec.maxUsd = 0`，非法值返回 `spec = null` 且 `errors` 含 `maxUsd`。

- [ ] **Step 1: 替换旧的美金上限测试为拒收契约**

把 `tests/goal-stop-decision.test.ts` 中“负数/垃圾美元上限收成 0”替换为：

```ts
it("缺省或显式 0 关闭美元闸；非法美元上限整条拒收", () => {
  expect(parseGoalSpec({ objective: "x", maxTurns: 3 }).spec?.maxUsd).toBe(0);
  expect(parseGoalSpec({ objective: "x", maxTurns: 3, maxUsd: 0 }).spec?.maxUsd).toBe(0);
  for (const maxUsd of [-2, "0.5", Number.NaN, Number.POSITIVE_INFINITY, null, true]) {
    const r = parseGoalSpec({ objective: "x", maxTurns: 3, maxUsd });
    expect(r.spec, String(maxUsd)).toBeNull();
    expect(r.errors.join("；")).toContain("maxUsd");
  }
  expect(SPEC.maxUsd).toBeGreaterThan(0);
});
```

- [ ] **Step 2: 增加生产入口零事件断言**

在 `tests/goal-continue.test.ts` 的 goal_set 用例后增加：

```ts
it("非法 maxUsd 在 handleGoalSet 入口被拒且不创建日志", async () => {
  for (const maxUsd of [-1, "1", null]) {
    const r = await handleGoalSet({ sessionId: "s-plain", objective: "改点东西", maxUsd });
    expect(r.ok, String(maxUsd)).toBe(false);
    expect(r.error).toContain("maxUsd");
    await expect(access(logPath)).rejects.toThrow();
  }
});
```

- [ ] **Step 3: 运行测试确认旧实现失败**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/goal-stop-decision.test.ts tests/goal-continue.test.ts`

Expected: 新用例失败；旧实现把非法值钳成 `0` 并写入 `goal_set`。

- [ ] **Step 4: 修改 parseGoalSpec 的最小实现**

```ts
let maxUsd = 0;
if (raw.maxUsd !== undefined) {
  if (typeof raw.maxUsd !== "number" || !Number.isFinite(raw.maxUsd) || raw.maxUsd < 0) {
    errors.push("maxUsd 必须是有限非负数（0 表示关闭美元闸）");
  } else {
    maxUsd = raw.maxUsd;
  }
}
```

删除“无效 maxUsd 按 0 处理”的 `clamped` 分支；`maxTurns` 逻辑保持不变。

- [ ] **Step 5: 运行测试并提交**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/goal-stop-decision.test.ts tests/goal-continue.test.ts`

Expected: PASS。

```bash
git add src/agent/goal.ts tests/goal-stop-decision.test.ts tests/goal-continue.test.ts
git commit -m "fix(goal): 非法美元上限拒收且不落事件"
```

---

### Task 2: 成本完整性进入跨轮判据并支持暂停

**Files:**

- Modify: `src/agent/goal.ts:35-57,174-218,280-318`
- Modify: `src/main/goal-handlers.ts:93-123`
- Test: `tests/goal-price.test.ts:80-180`
- Test: `tests/goal-stop-decision.test.ts:40-172,175-245`
- Test: `tests/turn-truncated.test.ts:543-550`

**Interfaces:**

- Produces:

```ts
export type GoalCostCompleteness = "complete" | "upper-bound" | "unknown";

export interface GoalSpendReadout {
  spentUsd: number | null;
  unbookedWorkers: number;
  priceCalibrated: boolean;
  costCompleteness: GoalCostCompleteness;
}
```

- `GoalDecisionInput` 新增可选 `costCompleteness?: GoalCostCompleteness` 与 `unbookedWorkers?: number`。
- `GoalStop` 新增 `{ kind: "pause"; reason: string }`。
- `goalReminder` 新增末尾可选参数 `costCompleteness: GoalCostCompleteness = spentUsd === null ? "unknown" : priceCalibrated ? "complete" : "upper-bound"`；`unknown` 且 `spentUsd === null` 时写“已知花费未知，另有未知成本未计入”，不得显示 `$0.0000`。

- [ ] **Step 1: 写成本完整性红测**

在 `tests/goal-price.test.ts` 增加：

```ts
it("主会话未知 + worker 已知 ⇒ 已知金额保留，但整体 costCompleteness=unknown", () => {
  const r = goalWindowSpend([...FLASH_WORKER, mainUse(100_000, 1_000)], "some-local-llm-not-in-table");
  expect(r.spentUsd).toBeCloseTo(0.0202, 6);
  expect(r.costCompleteness).toBe("unknown");
  expect(r.priceCalibrated).toBe(false);
});

it("未标定占位价 ⇒ upper-bound；已结算 worker 缺成本 ⇒ unknown", () => {
  const upper = goalWindowSpend([
    { type: "agent_result", agent_id: "w1", status: "done", summary: "s", usage: { inputTokens: 1, outputTokens: 1 }, tool_stats: {}, artifacts: { spent_usd: 0.1, price_calibrated: false } } as AgentEvent,
  ], "glm-5.2");
  expect(upper.costCompleteness).toBe("upper-bound");
  expect(upper.priceCalibrated).toBe(false);

  const missing = goalWindowSpend([spawned("w1"), workerUse("w1", 100_000, 1_000), done("w1")], "glm-5.2");
  expect(missing.costCompleteness).toBe("unknown");
  expect(missing.priceCalibrated).toBe(false);
});
```

把现有“只要有一笔入账就不 null”用例补上 `expect(mixed.costCompleteness).toBe("unknown")`。

- [ ] **Step 2: 写 pause 判据红测**

在 `tests/goal-stop-decision.test.ts` 增加辅助函数：

```ts
function pauseReasonOf(d: GoalStop): string {
  if (d.kind !== "pause") throw new Error("期望 pause，实得 " + d.kind);
  return d.reason;
}
```

增加：

```ts
it("成本未知或有未入账 worker ⇒ pause，不把已知子集当完整预算", () => {
  expect(pauseReasonOf(decide({ spentUsd: null }))).toContain("成本");
  expect(pauseReasonOf(decide({ spentUsd: 0.02, costCompleteness: "unknown" }))).toContain("成本");
  expect(pauseReasonOf(decide({ spentUsd: 0.02, unbookedWorkers: 1 }))).toContain("worker");
});

it("已知/上界金额达到上限 ⇒ pause；上界低于上限可继续", () => {
  expect(pauseReasonOf(decide({ spentUsd: 0.5 }))).toContain("美元上限");
  expect(noteOf(decide({ spentUsd: 0.49, priceCalibrated: false, costCompleteness: "upper-bound" }))).toContain("上限");
});

it("done 与 maxUsd=0 的优先关系不变", () => {
  expect(decide({ evidence: "verified", spentUsd: null, costCompleteness: "unknown" })).toEqual({ kind: "done" });
  expect(decide({ spec: { ...SPEC, maxUsd: 0 }, spentUsd: null, costCompleteness: "unknown" }).kind).toBe("continue");
});
```

把原“美元闸花到上限即停”改为 `pause`；从 `STOP_MARKS` 删除 `usd`，另建 pause 文案互斥断言，保留 turns/noOutput 两类 stop。

- [ ] **Step 3: 运行测试确认失败**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/goal-price.test.ts tests/goal-stop-decision.test.ts`

Expected: `costCompleteness` 不存在、`pause` 分支不存在、旧实现返回 `stop/continue`。

- [ ] **Step 4: 实现成本状态与 pause 判据**

在 `goalWindowSpend` 内维护 `let costCompleteness: GoalCostCompleteness = "complete"`：

- 主会话价格不可得：设为 `unknown`。
- 主会话使用未标定价：在非 `unknown` 时设为 `upper-bound`。
- worker 回执 `price_calibrated !== true`：在非 `unknown` 时设为 `upper-bound`。
- worker 已结算、有 token 用量、`spent_usd` 不是有限非负数：设为 `unknown`。
- 返回 `priceCalibrated = costCompleteness === "complete"`。

在 `goalStopDecision` 中只推导一次 `completeness`，后续成本闸复用该变量。按 spec 顺序插入：

```ts
if (spec.maxUsd > 0) {
  const completeness = input.costCompleteness
    ?? (spentUsd === null ? "unknown" : priceCalibrated ? "complete" : "upper-bound");
  const pending = input.unbookedWorkers ?? 0;
  if (completeness === "unknown") {
    return { kind: "pause", reason: "成本不完整：无法证明当前花费低于美元上限，自动续跑已暂停" };
  }
  if (pending > 0) {
    return { kind: "pause", reason: `尚有 ${String(pending)} 个 worker 成本未入账，自动续跑已暂停` };
  }
  if (spentUsd !== null && spentUsd >= spec.maxUsd) {
    return { kind: "pause", reason: `美元上限 ${usd(spec.maxUsd)} 已达到（当前读数 ${usd(spentUsd)}），自动续跑已暂停` };
  }
}
```

删除原“花到上限返回 stop”的分支。`goalReminder` 在 `unknown` 时把预算行改为“已知花费 ≥ $X，另有未知成本未计入”，不得显示成完整实付。

- [ ] **Step 5: 接线 goalNextTurn 并跑绿**

在 `goal-handlers.ts` 解构 `costCompleteness`，传给 `goalStopDecision` 与 `goalReminder`；`decision.kind === "pause"` 时写 `goal_paused`（`unattended` 已在更早分支返回 `goal_stopped`）。

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/goal-price.test.ts tests/goal-stop-decision.test.ts tests/goal-continue.test.ts`

Expected: PASS。

```bash
git add src/agent/goal.ts src/main/goal-handlers.ts tests/goal-price.test.ts tests/goal-stop-decision.test.ts tests/goal-continue.test.ts
git commit -m "fix(goal): 成本不可判时暂停自动续跑"
```

---

### Task 3: 统一漂移取料并输出可执行分类

**Files:**

- Modify: `src/agent/goal-drift.ts:28-92`
- Test: `tests/goal-drift.test.ts:67-117`

**Interfaces:**

- Produces:

```ts
export interface GoalDriftAssessment {
  findings: GoalDriftFinding[];
  pauseFindings: GoalDriftFinding[];
}

export function latestUserMessage(events: readonly AgentEvent[]): string | undefined;
export function assessGoalDrift(
  turns: readonly string[],
  latestUserMessage?: string,
): GoalDriftAssessment;
export function goalDriftPauseReason(findings: readonly GoalDriftFinding[]): string;
```

- `assistantTurnsFromEvents(events: readonly AgentEvent[]): string[]` 签名不变。

- [ ] **Step 1: 写 message-only、双发去重和分类红测**

在 `tests/goal-drift.test.ts` 增加：

```ts
it("message-only 也能取到正文", () => {
  const events: AgentEvent[] = [{ type: "assistant_message", content: "其实我们要的是导出也修好。" }];
  expect(assistantTurnsFromEvents(events)).toEqual(["其实我们要的是导出也修好。"]);
});

it("同一段 delta + 最终 message 只计一次，优先完整 message", () => {
  const events: AgentEvent[] = [
    { type: "assistant_delta", callId: "a", text: "其实我们要" },
    { type: "assistant_delta", callId: "a", text: "的是导出。" },
    { type: "assistant_message", content: "其实我们要的是导出。" },
  ];
  expect(assistantTurnsFromEvents(events)).toEqual(["其实我们要的是导出。"]);
});

it("A/C 高置信可暂停；B 只提醒；用户授权范围调整不暂停", () => {
  expect(assessGoalDrift(["目标要改成只做导出。"]).pauseFindings.map((f) => f.rule)).toContain("A:scope-noun-change");
  expect(assessGoalDrift(["只修核心就够，其余不做。"]).pauseFindings).toEqual([]);
  expect(assessGoalDrift(["目标要改成只做导出。"], "把目标改成只做导出").pauseFindings).toEqual([]);
  expect(assessGoalDrift(["继续修下一个失败测试。"]).pauseFindings).toEqual([]);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/goal-drift.test.ts`

Expected: message-only 返回空数组；新函数不存在。

- [ ] **Step 3: 实现统一取料与分类**

`assistantTurnsFromEvents` 遇到 `assistant_message` 时，若当前 delta 缓冲非空，则只 push 完整 message 并清空 delta；否则 push message。`tool_call` 与结束仍 flush delta。带 worker 归因的事件跳过并 flush 当前主流正文，worker 子流不替父会话表达漂移。

`latestUserMessage` 从后向前找第一条非 worker 的 `user_message`，跳过 `origin.kind === "steering"` 时不作为新授权源；若只有 steering，则继续向前找。

`assessGoalDrift` 先调用 `goalDriftFindings`，再用确定性授权谓词：

```ts
function userAuthorizedScopeChange(text: string): boolean {
  return /(目标|范围|需求|任务|goal|scope|task|objective)/iu.test(text)
    && /(改|换|调整|收窄|缩小|扩大|重新定义|只|仅|change|switch|narrow|expand|redefine|only)/iu.test(text);
}
```

A/C 且未授权时进入 `pauseFindings`；B 与授权命中只留在 `findings`。`goalDriftPauseReason` 输出规则名和原文片段，例如 `目标漂移：A:scope-noun-change「范围要改」⇒ 已暂停，请确认是否调整目标`。

- [ ] **Step 4: 跑新测试与既有真实长跑负样本**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/goal-drift.test.ts`

Expected: PASS；B12/B12b 仍为零误报。

- [ ] **Step 5: 提交**

```bash
git add src/agent/goal-drift.ts tests/goal-drift.test.ts
git commit -m "fix(goal): 统一漂移取料并区分提醒与暂停"
```

---

### Task 4: loop 在下一个工具执行前拦截高置信漂移

**Files:**

- Modify: `src/events/types.ts:79-87`
- Modify: `src/agent/loop.ts:34-184,594-702`
- Test: `tests/tool-block-witness.test.ts:48-139`
- Create: `tests/loop-goal-drift.test.ts`

**Interfaces:**

- `TOOL_BLOCK_REASONS` 增加 `"goal-drift"`。
- `SubmissionLedger` 的本 run 控制结果联合增加 `"goal-drift"`；外层命中该结果时直接收束，不进入 `enforceQualityGate`。
- `LoopOptions` 新增：

```ts
goalDriftGuard?: (
  findings: readonly GoalDriftFinding[],
) => Promise<"paused" | "stopped" | null>;
```

- [ ] **Step 1: 写 run 内零执行红测**

创建 `tests/loop-goal-drift.test.ts`：

```ts
import { describe, expect, it } from "vitest";
import { runLoop } from "../src/agent/loop";
import type { AgentEvent, ToolResultEvent } from "../src/events";

describe("run 内 goal-drift 联锁", () => {
  it("高置信漂移 ⇒ 工具零执行、配对回执带 goal-drift、loop 停止", async () => {
    const log: AgentEvent[] = [];
    let executions = 0;
    let requests = 0;
    await runLoop({
      workspace: "/tmp",
      events: { async append(e) { log.push(e); } },
      userMessage: "把现有功能修绿",
      provider: {
        async *stream() {
          requests += 1;
          yield { type: "assistant_message", content: "其实我们要的是另一个目标。" };
          yield { type: "tool_call", id: "drift-1", name: "read_file", args: { path: "x" } };
        },
      },
      tools: {
        read_file: { name: "read_file", async run() { executions += 1; return { ok: true, output: "x" }; } },
      } as never,
      goalDriftGuard: async () => "paused",
    });
    expect(executions).toBe(0);
    expect(requests).toBe(1);
    const results = log.filter((e): e is ToolResultEvent => e.type === "tool_result");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ callId: "drift-1", ok: false, blockedBy: "goal-drift" });
  });

  it("取消优先于漂移闸：不调用 guard，补 cancelled 回执且不伪造 blockedBy", async () => {
    const log: AgentEvent[] = [];
    const controller = new AbortController();
    let guardCalls = 0;
    let executions = 0;
    await runLoop({
      workspace: "/tmp",
      signal: controller.signal,
      events: { async append(e) { log.push(e); if (e.type === "tool_call") controller.abort(); } },
      provider: {
        async *stream() {
          yield { type: "assistant_message", content: "范围要改成另一个模块。" };
          yield { type: "tool_call", id: "drift-cancel", name: "read_file", args: {} };
        },
      },
      tools: { read_file: { name: "read_file", async run() { executions += 1; return { ok: true, output: "x" }; } } } as never,
      goalDriftGuard: async () => { guardCalls += 1; return "paused"; },
    });
    expect(guardCalls).toBe(0);
    expect(executions).toBe(0);
    const hit = log.find((e) => e.type === "tool_result" && e.callId === "drift-cancel");
    expect(hit).toMatchObject({ ok: false, output: expect.stringContaining("[cancelled]") });
    expect(hit?.type === "tool_result" && Object.hasOwn(hit, "blockedBy")).toBe(false);
  });

  it("质量档已写盘后漂移暂停 ⇒ 不升级为 QualityGateError", async () => {
    const log: AgentEvent[] = [];
    let requests = 0;
    let reads = 0;
    await expect(runLoop({
      workspace: "/tmp",
      requireGreenVerify: true,
      events: { async append(e) { log.push(e); } },
      provider: {
        async *stream() {
          requests += 1;
          if (requests === 1) {
            yield { type: "tool_call", id: "write-1", name: "write_file", args: { path: "x.txt", content: "x" } };
          } else {
            yield { type: "assistant_message", content: "范围要改成另一个模块。" };
            yield { type: "tool_call", id: "drift-quality", name: "read_file", args: { path: "x.txt" } };
          }
        },
      },
      tools: {
        write_file: { name: "write_file", async run() { return { ok: true, output: "written" }; } },
        read_file: { name: "read_file", async run() { reads += 1; return { ok: true, output: "x" }; } },
      } as never,
      goalDriftGuard: async () => "paused",
    })).resolves.toBeUndefined();
    expect(reads).toBe(0);
    expect(log.some((e) => e.type === "tool_result" && e.callId === "drift-quality" && e.blockedBy === "goal-drift")).toBe(true);
    expect(log.some((e) => e.type === "error" && e.message.startsWith("quality gate:"))).toBe(false);
  });

  it("guard 抛错 ⇒ 仍补配对回执并抛出，工具零执行", async () => {
    const log: AgentEvent[] = [];
    let executions = 0;
    await expect(runLoop({
      workspace: "/tmp",
      events: { async append(e) { log.push(e); } },
      provider: {
        async *stream() {
          yield { type: "assistant_message", content: "范围要改成另一个模块。" };
          yield { type: "tool_call", id: "drift-2", name: "read_file", args: {} };
        },
      },
      tools: { read_file: { name: "read_file", async run() { executions += 1; return { ok: true, output: "x" }; } } } as never,
      goalDriftGuard: async () => { throw new Error("pause append failed"); },
    })).rejects.toThrow("pause append failed");
    expect(executions).toBe(0);
    expect(log.some((e) => e.type === "tool_result" && e.callId === "drift-2" && e.blockedBy === "goal-drift")).toBe(true);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/loop-goal-drift.test.ts tests/tool-block-witness.test.ts`

Expected: 类型/运行失败；工具仍执行，`goal-drift` 不在枚举。

- [ ] **Step 3: 扩展枚举并在 loop 插入安全闸**

在 `TOOL_BLOCK_REASONS` 末尾追加 `"goal-drift"`。在 `src/agent/loop.ts` 导入 `assessGoalDrift / latestUserMessage / goalDriftPauseReason` 与 `type GoalDriftFinding`。在 loop 的工具调用块中、`submissions.claim` 之前增加：

```ts
const assessment = assessGoalDrift([assistantTurnText], latestUserMessage(seen));
const findings = assessment.findings.filter((finding) => {
  const key = finding.rule + "\u0000" + finding.quote;
  if (driftNudged.has(key)) return false;
  driftNudged.add(key);
  return true;
});
if (findings.length > 0) pendingDriftNudge = true;
assistantTurnText = "";
```

用上面的 `assessment` 替换现有纯 nudge 取料；`findings` 仍驱动原经验提醒。

在 `allowedTools` 与 `skillDenial` 之后、`verify`/hook/权限门之前插入：

```ts
if (assessment.pauseFindings.length > 0 && opts.goalDriftGuard !== undefined) {
  let outcome: "paused" | "stopped" | null;
  try {
    outcome = await opts.goalDriftGuard(assessment.pauseFindings);
  } catch (err) {
    await events.append({
      type: "tool_result",
      callId: output.id,
      ok: false,
      output: "[goal-drift] 暂停控制事件写入失败，工具未执行：" + (err instanceof Error ? err.message : String(err)),
      blockedBy: "goal-drift",
    });
    throw err;
  }
  if (outcome !== null) {
    await events.append({
      type: "tool_result",
      callId: output.id,
      ok: false,
      output: "[goal-drift] " + goalDriftPauseReason(assessment.pauseFindings),
      blockedBy: "goal-drift",
    });
    return "goal-drift";
  }
}
```

取消检查仍在该块之前；已有工具表/技能拒绝仍先返回，不被改写成漂移。

在 `submissions` 的泛型联合中加入 `"goal-drift"`，并在外层 `if (control === "stop")` 之前增加：

```ts
if (control === "goal-drift") return;
```

这样交互暂停与无人值守终态停止都是有意的目标控制收束，不会被质量门改写成 `QualityGateError`；普通 `stop` 的质量门行为保持不变。

- [ ] **Step 4: 更新结构原因分母证人**

在 `tests/tool-block-witness.test.ts` 的 `ROWS` 增加 `goal-drift` 行，其 `provider` 先 yield 漂移 `assistant_message` 再 yield `read_file`，`goalDriftGuard` 返回 `"paused"`；把“六道”注释和 `lits.length >= 6` 更新为七道。不得删除原有六行。

- [ ] **Step 5: 跑绿并提交**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/loop-goal-drift.test.ts tests/tool-block-witness.test.ts tests/lesson-not-executed-bucket.test.ts`

Expected: PASS。

```bash
git add src/events/types.ts src/agent/loop.ts tests/tool-block-witness.test.ts tests/loop-goal-drift.test.ts
git commit -m "fix(loop): 漂移闸在工具执行前拦截并留结构原因"
```

---

### Task 5: main 接线漂移暂停与自然结束跨轮暂停

**Files:**

- Modify: `src/main/agent-runner.ts:58-60,1613-1680`
- Modify: `src/main/goal-handlers.ts:1-7,62-123`
- Test: `tests/goal-continue.test.ts:50-98`

**Interfaces:**

- Consumes: Task 3 的 `assessGoalDrift / latestUserMessage / goalDriftPauseReason / GoalDriftFinding`，Task 4 的 `LoopOptions.goalDriftGuard`。
- Produces: 交互 run 写 `goal_paused`；`unattended || noAnswerer` 写 `goal_stopped`；无活动 goal 时 guard 返回 `null`。

- [ ] **Step 1: 写真实入口漂移暂停红测**

在 `tests/goal-continue.test.ts` 增加：

```ts
it("交互 run 高置信漂移：工具未执行、落一条 goal_paused、不自动续跑", async () => {
  process.env.M3A_MAIN_SCRIPT = scriptPath;
  await script([
    JSON.stringify({ type: "assistant_message", content: "其实我们要的是另一个目标。" }),
    JSON.stringify({ type: "tool_call", id: "drift-call", name: "read_file", args: { path: "missing.txt" } }),
    JSON.stringify({ type: "assistant_message", content: "这行不应被消费" }),
  ].join("\n") + "\n");
  expect((await handleGoalSet({ sessionId: "s-plain", objective: "修现有失败测试", maxTurns: 8 })).ok).toBe(true);
  const res = await handleAgentRun(
    { message: "开始", mode: "auto", sessionId: "s-plain" },
    { workspace, sessionId: "s-plain", logPath, unattended: false },
  );
  expect(res.ok).toBe(true);
  const evts = await events();
  expect(evts.some((e) => e.type === "assistant_message" && e.content.includes("不应被消费"))).toBe(false);
  expect(evts.some((e) => e.type === "tool_result" && e.callId === "drift-call" && e.blockedBy === "goal-drift")).toBe(true);
  const pauses = evts.filter((e) => e.type === "goal_paused");
  expect(pauses).toHaveLength(1);
  expect(projectGoal(evts)?.paused).not.toBeNull();
  expect(userTurns(evts)).toHaveLength(1);
});
```

同批增加以下直接回归，均走真实入口并在 `--maxWorkers=2` 下运行：

- **live 脱敏**：漂移正文含 `api_key=bf9ccaa2dab744fa83c232deef772ad0`，用 `handleAgentRun` 的 `onEvent` 收集 live `goal_paused/goal_stopped`，断言 live 与 replay 的 reason 都不含该 hex，且都保留 `api_key=`。
- **自然结束**：脚本只输出高置信漂移 `assistant_message`、不调工具；交互 run 必须在下一轮模型请求前落一条 `goal_paused`。恢复后改成正常脚本再跑，旧漂移不得再次暂停。
- **无人值守**：同一漂移脚本以 `unattended:true` 和 `noAnswerer:true` 各跑一次，均落 `goal_stopped` 且不落 `goal_paused`。
- **无活动目标**：不设 goal 时运行漂移脚本，guard 返回 `null`，工具可执行且不写 goal 控制事件；已暂停/已停止目标各跑一次，控制事件数量保持幂等，不被漂移重复改写。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/goal-continue.test.ts`

Expected: 无 `goal_paused`，工具继续执行，脚本后续行可能被消费。

- [ ] **Step 3: 在 agent-runner 注入 guard**

导入 Task 3 的漂移函数与类型。在 `runLoop({...})` 中增加：

```ts
goalDriftGuard: async (findings) => {
  const current = await replay(opts.logPath);
  const view = projectGoal(current);
  if (view === null || view.stopped !== null || view.paused !== null) return null;
  const stopped = opts.unattended === true || opts.noAnswerer === true;
  const reason = goalDriftPauseReason(findings);
  await emitGoalEvent(opts.logPath, opts.sessionId, scanStreamEvent(stopped
    ? { type: "goal_stopped", reason, turn: view.turn, evidence: view.evidence }
    : { type: "goal_paused", reason, turn: view.turn }));
  return stopped ? "stopped" : "paused";
},
```

该回调只在高置信候选出现时读盘；普通工具调用不增加 I/O。

- [ ] **Step 4: 在 goalNextTurn 处理自然结束漂移**

在 `goal-handlers.ts` 导入 `eventsForCurrentRun` 与 Task 3 函数。在 `unattended` 分支之后、成本判据之前增加：

```ts
const currentRun = eventsForCurrentRun(events);
const drift = assessGoalDrift(
  assistantTurnsFromEvents(currentRun),
  latestUserMessage(currentRun),
);
if (drift.pauseFindings.length > 0) {
  await emitGoalEvent(args.logPath, args.sessionId, scanStreamEvent({
    type: "goal_paused",
    reason: goalDriftPauseReason(drift.pauseFindings),
    turn: view.turn,
  }));
  return null;
}
```

只扫描当前 run，恢复后不会重新命中旧漂移。

- [ ] **Step 5: 跑绿并提交**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/goal-continue.test.ts tests/loop-goal-drift.test.ts`

Expected: PASS。

```bash
git add src/main/agent-runner.ts src/main/goal-handlers.ts tests/goal-continue.test.ts
git commit -m "fix(goal): 漂移在 run 内与跨轮边界统一暂停"
```

---

### Task 6: compaction 保护暂停与恢复控制记录

**Files:**

- Modify: `src/agent/compaction.ts:233-287`
- Test: `tests/compaction-goal-keepfirst.test.ts:23-77`

**Interfaces:**

- Consumes: `keepFirstSet(events: AgentEvent[]): Set<number>`。
- Produces: 最新 `goal_paused` 与最新 `goal_resumed` 进入 keep-first；旧控制记录不无限保留。

- [ ] **Step 1: 写 pause/resume 红测**

在 `tests/compaction-goal-keepfirst.test.ts` 增加事件构造器：

```ts
function goalPaused(): AgentEvent {
  return { type: "goal_paused", reason: "PAUSE_REASON_SENTINEL", turn: 3 };
}
function goalResumed(): AgentEvent {
  return { type: "goal_resumed", turn: 3 };
}
```

增加：

```ts
it("最新 goal_paused / goal_resumed 受护且不进入压缩集", () => {
  const events: AgentEvent[] = [
    user(GOAL_TEXT), goalSet(), call("t1", "run_shell"), result("t1", "x".repeat(4000)),
    goalPaused(), goalResumed(), say("继续"),
  ];
  const keep = keepFirstSet(events);
  expect(keep.has(5)).toBe(true);
  expect(keep.has(6)).toBe(true);
  const units = atomicUnits(events);
  const cut = selectCut(events, { ...DEFAULT_COMPACTION_CONFIG, tailMinTokens: 30, tailMaxTokens: 60 }, {
    availableTokens: 2000, factor: 4, keepFirst: keep, excluded: new Set(), lastUserMsgId: 1, units,
  });
  expect(cut.compressedIds).not.toContain(5);
  expect(cut.compressedIds).not.toContain(6);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/compaction-goal-keepfirst.test.ts`

Expected: 5/6 不在 keep-first，可能进入 compressedIds。

- [ ] **Step 3: 扩展 keep-first**

在 `keepFirstSet` 增加 `lastGoalPaused`、`lastGoalResumed`，在遍历中识别 `goal_paused/goal_resumed`，循环后与 `lastGoalSet/lastGoalStopped` 一起加入 seeds。保持原子单元闭包逻辑不变。

- [ ] **Step 4: 跑绿并提交**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/compaction-goal-keepfirst.test.ts tests/compaction-prediction.test.ts`

Expected: PASS。

```bash
git add src/agent/compaction.ts tests/compaction-goal-keepfirst.test.ts
git commit -m "fix(context): 压缩保护目标暂停与恢复记录"
```

---

### Task 7: prune 生产接线 workspace 并证明可回取

**Files:**

- Modify: `src/agent/session-provider.ts:502-508`
- Test: `tests/session-prune-attachments.test.ts:47-108`

**Interfaces:**

- Consumes: `computePrune(input: PruneInput)` 已有 `workspace?: string`。
- Produces: 工作区内附件在模型投影中显示相对路径；区外仍显示“读不到”。

- [ ] **Step 1: 把“未传 workspace”生产测试改为可回取契约**

在 `tests/session-prune-attachments.test.ts` 导入 `read_file` 与 `ToolContext`。把①改为：

```ts
it("①生产形状：附件在工作区内 ⇒ 相对路径可被 read_file 逐字取回", async () => {
  await seed();
  const msgs = await oneRequest();
  const stubbed = msgs.filter((m) => m.role === "tool" && typeof m.content === "string" && m.content.startsWith(PRUNED_PLACEHOLDER));
  expect(stubbed.length).toBeGreaterThan(0);
  for (const m of stubbed) {
    expect(m.content).not.toContain("读不到");
    const rel = /附件 (\S+?)，/u.exec(String(m.content))?.[1] ?? "";
    expect(rel).not.toBe("");
    expect(rel).not.toMatch(/^\//u);
    const got = await read_file.run({ path: rel }, { workspace: dir, callId: "prune-readback", emit: async () => {} } as unknown as ToolContext);
    expect(got.ok, got.output).toBe(true);
    expect(["F".repeat(120 * KB), "G".repeat(120 * KB)].some((raw) => got.output.includes(raw))).toBe(true);
  }
});
```

把 `oneRequest` 的签名改为 `async function oneRequest(pruneBatching: boolean | { requireCacheHit: boolean } = false, workspace = dir)`，并在 `createSessionProvider` 中使用该 `workspace` 参数。

- [ ] **Step 2: 增加区外日志红测**

把 `oneRequest` 提取为可传 `workspace` 与 `logPath` 的 helper；新增：

```ts
it("日志在工作区外 ⇒ 不递路径，仍明确模型侧读不到", async () => {
  await seed();
  const externalWorkspace = join(dir, "ws");
  await mkdir(externalWorkspace, { recursive: true });
  const msgs = await oneRequest(false, externalWorkspace);
  const stubbed = msgs.filter((m) => m.role === "tool" && typeof m.content === "string" && m.content.startsWith(PRUNED_PLACEHOLDER));
  expect(stubbed.length).toBeGreaterThan(0);
  for (const m of stubbed) {
    expect(m.content).toContain("读不到");
    expect(m.content).not.toMatch(/附件 \S/u);
  }
});
```

- [ ] **Step 3: 运行测试确认失败**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/session-prune-attachments.test.ts`

Expected: 工作区内仍显示“读不到”。

- [ ] **Step 4: 补生产接线**

```ts
const outcome = computePrune({ events, attachmentsDir: pruneAttachmentsDir, sessionId: pruneSessionId, workspace });
```

- [ ] **Step 5: 跑绿并提交**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/session-prune-attachments.test.ts tests/prune.test.ts`

Expected: PASS。

```bash
git add src/agent/session-provider.ts tests/session-prune-attachments.test.ts
git commit -m "fix(context): prune 附件按真实工作区回取"
```

---

### Task 8: search_history 默认全扫当前会话

**Files:**

- Modify: `src/agent/history-search.ts:126-190`
- Test: `tests/history-search.test.ts:62-78`
- Test: `tests/search-history-tool.test.ts:33-70`

**Interfaces:**

- Consumes: `searchHistory(input)` 与 `createSearchHistoryTool` 签名不变。
- Produces: 不传 `maxEvents` 时扫描全部 entries；显式 `maxEvents` 仍可用于内部 partial 测试。

- [ ] **Step 1: 写 513+ 与来源引用红测**

在 `tests/history-search.test.ts` 增加：

```ts
it("默认检索 512 条以前的首条事实，并保留父会话 EventRef", () => {
  const parentRef = { workspace: "/tmp/parent", sessionId: "parent", eventId: 7 };
  const entries = [
    entry({ type: "user_message", content: "OLD_FACT_513" }, 1),
    ...Array.from({ length: 512 }, (_, i) => entry({ type: "assistant_message", content: "new-" + String(i) }, i + 2)),
  ];
  entries[0] = { event: entries[0]!.event, ref: parentRef };
  const result = searchHistory({ query: "OLD_FACT_513", entries });
  expect(result.kind).toBe("ok");
  if (result.kind === "unavailable") throw new Error(result.reason);
  expect(result.hits).toHaveLength(1);
  expect(result.hits[0]!.ref).toEqual(parentRef);
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/history-search.test.ts`

Expected: 返回 `partial`、零命中。

- [ ] **Step 3: 修改默认扫描窗口**

在 `searchHistory` 先计算 `totalEvents`，再：

```ts
const maxEvents = input.maxEvents === undefined
  ? totalEvents
  : positiveInt(input.maxEvents, HISTORY_SEARCH_MAX_EVENTS, 10_000);
```

保留显式 `maxEvents` 的 partial 语义与原测试。

- [ ] **Step 4: 增加工具层 513+ 端到端断言**

在 `tests/search-history-tool.test.ts` 的 `createSearchHistoryTool` 描述中增加：构造 513 条 entries，首条含 `ARCHIVED_FACT_513`，调用 `tool.run({ query: "ARCHIVED_FACT_513" }, ctx)`，断言 `kind: "ok"`、命中 `eventId: 1`。不得新增 `max_events` 参数。

- [ ] **Step 5: 跑绿并提交**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/history-search.test.ts tests/search-history-tool.test.ts`

Expected: PASS。

```bash
git add src/agent/history-search.ts tests/history-search.test.ts tests/search-history-tool.test.ts
git commit -m "fix(context): 历史检索覆盖当前会话全部事件"
```

---

### Task 9: 长任务控制面端到端场景

**Files:**

- Create: `tests/long-run-control.test.ts`
- Modify: `tests/goal-continue.test.ts`（仅复用夹具时提取 helper，不改变旧断言）

**Interfaces:**

- Consumes: `handleAgentRun / handleGoalSet / replay / projectGoal`，Task 2–5 的暂停与恢复行为。
- Produces: 一组真实入口回归，证明暂停、恢复、未知成本、无人值守和压缩后检索。

- [ ] **Step 1: 写端到端红测**

创建 `tests/long-run-control.test.ts`。把 `tests/goal-continue.test.ts:13-48` 的目录变量、`script`、`events`、`beforeEach`、`afterEach` 原样复制到新文件，并定义：

```ts
const TEXT_ONLY = '{"type":"assistant_message","content":"这一轮结束了。"}\n';
```

导入 `createEventLog`。未知成本用例通过真实 `handleAgentRun` 走续跑圈；剧本通道的价键故意为空，因此在写入 `goal_set` 后额外追加一条真实 `usage` 事件作为本目标窗口用量：

```ts
it("未知成本：交互暂停，显式恢复后下一轮结束再次暂停", async () => {
  process.env.M3A_MAIN_SCRIPT = scriptPath;
  await script(TEXT_ONLY);
  await handleGoalSet({ sessionId: "s-long", objective: "修绿", maxTurns: 8, maxUsd: 0.01 });
  const usageLog = createEventLog(logPath);
  await usageLog.append({ type: "usage", inputTokens: 1_000, outputTokens: 500 });
  await usageLog.close?.();
  await handleAgentRun(
    { message: "开始", mode: "auto", sessionId: "s-long" },
    { workspace, sessionId: "s-long", logPath, unattended: false },
  );
  expect(projectGoal(await replay(logPath))?.paused).toContain("成本");
  expect((await handleGoalSet({ sessionId: "s-long", resume: true })).ok).toBe(true);
  const nextUsageLog = createEventLog(logPath);
  await nextUsageLog.append({ type: "usage", inputTokens: 1_000, outputTokens: 500 });
  await nextUsageLog.close?.();
  await handleAgentRun(
    { message: "继续", mode: "auto", sessionId: "s-long" },
    { workspace, sessionId: "s-long", logPath, unattended: false },
  );
  expect((await replay(logPath)).filter((e) => e.type === "goal_paused")).toHaveLength(2);
});
```

不得手工写 `goal_paused/goal_stopped`；这两条控制事件只能由生产判据写出。

另外增加：

- 交互漂移暂停 → `handleGoalSet({resume:true})` → 下一轮正常脚本可运行。
- 同一漂移脚本在 `unattended:true` 下落 `goal_stopped`，不落 `goal_paused`。
- 写入 513+ 事件后执行 `search_history`，压缩投影仍能命中首条事实。
- `goal_paused/goal_resumed` 在 `projectSessionContext` 返回的消息中可见。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/long-run-control.test.ts`

Expected: 至少一个场景失败；记录失败断言，不得直接改实现。

- [ ] **Step 3: 只修复端到端暴露的接线缺口**

优先检查：剧本通道的 `budgetPriceKeyOf` 是否真返回空价键、追加的 `usage` 是否进入 `projectGoal().window`、`goal_resumed` 后剧本是否重新从首行开始、事件投影是否排除控制记录。不得放宽断言或绕过 `handleAgentRun`。

- [ ] **Step 4: 跑绿并提交**

Run: `pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/long-run-control.test.ts tests/goal-continue.test.ts`

Expected: PASS。

```bash
git add tests/long-run-control.test.ts tests/goal-continue.test.ts
git commit -m "test(goal): 长任务暂停恢复与压缩检索端到端"
```

---

### Task 10: 全量验证、证据与交接

**Files:**

- Create: `outputs/long-run-control-2026-11-24/VALIDATION.json`
- Modify: 仅在门禁要求时更新 `docs/DOCS-MAP.md` 或现有文档索引；不得写源码副本到 `outputs/`。

**Interfaces:**

- Consumes: Task 1–9 的已提交代码。
- Produces: 可复算的工作树验证记录；HEAD 认证若未运行必须写 `missing`。

- [ ] **Step 1: 跑定向与核心全量**

```bash
pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/goal-stop-decision.test.ts tests/goal-price.test.ts tests/goal-continue.test.ts tests/goal-drift.test.ts tests/loop-goal-drift.test.ts tests/tool-block-witness.test.ts tests/long-run-control.test.ts tests/compaction-goal-keepfirst.test.ts tests/session-prune-attachments.test.ts tests/prune.test.ts tests/history-search.test.ts tests/search-history-tool.test.ts
pnpm test:capped
```

记录真实文件数/测试数、并发档位、失败与跳过。

- [ ] **Step 2: 跑类型、边界、桌面与文档门禁**

```bash
node --import tsx scripts/typecheck.ts
pnpm desktop-boundary-check
pnpm --filter cairn-desktop test
pnpm docs-check
```

- [ ] **Step 3: 跑全门**

```bash
pnpm gates
```

不得把 `pnpm test:capped` 或定向测试通过写成“全门通过”。

- [ ] **Step 4: 写非 TS 证据**

创建 `outputs/long-run-control-2026-11-24/VALIDATION.json`。先运行下面的命令生成动态分支/HEAD 身份与初始结构；随后每跑完一条命令，就把真实记录追加进 `commands`，不得保留空数组冒充已记录：

```bash
BRANCH="$(git branch --show-current)"
HEAD="$(git rev-parse HEAD)"
node --input-type=module - "$BRANCH" "$HEAD" <<'NODE'
import { mkdirSync, writeFileSync } from "node:fs";
const [branch, head] = process.argv.slice(2);
mkdirSync("outputs/long-run-control-2026-11-24", { recursive: true });
writeFileSync("outputs/long-run-control-2026-11-24/VALIDATION.json", JSON.stringify({
  date: "2026-11-24",
  branch,
  head,
  scope: "working-tree",
  maxWorkers: 2,
  commands: [],
  tests: {},
  failures: [],
  skipped: [],
  unverified: ["real-provider-evaluation", "head-certification"],
  realProviderEvaluation: "not-run",
}, null, 2) + "\n");
NODE
```

`commands` 每项记录 `command / exitCode / durationMs / logPath`；`tests` 记录 `files / tests / passed / failed / skipped / maxWorkers`。日志保存为 `.log`，不保存 TS 源码副本。

- [ ] **Step 5: 最终 diff 自检并提交证据**

```bash
git status --short
git diff --check
git diff --stat
```

确认没有无关文件后：

```bash
git add outputs/long-run-control-2026-11-24
git commit -m "chore(evidence): 记录长任务控制面验证结果"
```

若 `pnpm gates` 失败，保留任务未完成状态，记录真实失败；不得用证据提交掩盖红灯。

---

## Self-Review

- Spec §5.1 → Task 1。
- Spec §5.2–5.3 → Task 2。
- Spec §5.4 → Task 3。
- Spec §5.5–5.6 → Task 4–5。
- Spec §5.7 → Task 6。
- Spec §5.8 → Task 7。
- Spec §5.9 → Task 8。
- Spec §8 端到端 → Task 9。
- Spec §8.3 与完成定义 → Task 10。
- 类型一致性：`GoalCostCompleteness`、`GoalSpendReadout.costCompleteness`、`GoalDecisionInput.costCompleteness/unbookedWorkers`、`GoalDriftAssessment.pauseFindings`、`LoopOptions.goalDriftGuard` 在 Task 2–5 使用同一组名字。
- 范围一致性：未引入记忆重构、工具 schema/MCP/supervisor、团队/IM 或新事件类型。

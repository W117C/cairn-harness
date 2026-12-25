# Run 状态机设计（一次任务）

- 状态：**已实现**（`src/agent/run-state.ts`；接线在 `agent-runner` / `kernel-host` / `ask-gate` / `tool-gates` / renderer `derived/run.ts`）。本文件保留为设计依据与不变量清单，行为以代码与判卷为准。
- 日期：2026-12-23
- 基线：`e110ea68`（工作树含未提交改动）
- 来源：《Cairn 优化建议》运行内核 #1 与文末「下一步」

## 0. 一句话

`runStateOf(events, pending, live)` 是**唯一**的 run 状态来源：从主会话事件流推出七种相位之一；
主会话终态写进事件流（复用既有 `agent_status`，不是新事件型）；审批带 `runId + callId`，run 一 ended 就作废；
界面的转圈与按钮只读 `RunState`。

硬规则（先背下来）：

1. **不新增事件型**（ADR 0005）：状态是投影；唯一新增的落盘事实是主会话 `agent_status` 终态记录（既有事件型，`agent_id` 缺席）。
2. **状态只在 `runStateOf` 一处推导**：`deriveRunPhase`、`runPhaseLabel` 的布尔拼装、`runningSet` 全部收编，不许第二份。
3. **ended 是吸收态**：终态记录之后的事件（尾工、迟到输出）不改状态；只有新的开轮 `user_message` 开下一个 run。
4. **审批只在它所属的 run 里有命**：`runId` 对不上、run 已 ended → `decide` 返回 `false`，不 resolve。
5. **不读时钟**：`Date.now()` 的 1.5s「安静窗」从状态推导里删掉。
6. **缺席不猜**：没有终态记录的旧日志且不 live → `ended(unknown)`，不显示转圈。

## 1. 现状缺口（已核实）

| 缺口 | 证据 |
| --- | --- |
| 没有 run 级状态机：`RunPhase` 是尾扫六值（无终态、无 verifying） | `apps/desktop/src/renderer/derived/run.ts:7,16-36` |
| 主会话终态不落盘：kernel-host finally 合成 push-only `agent_status` | `apps/desktop/src/main/kernel-host.ts:738-751`；`openSession.running` 读内存 `runControllers`（:1056-1063） |
| 审批无 run 归属：`AskRequest` 只有 askId/sessionId；pending 只按进程内自增 askId 键控；`decide` 不校验会话/run | `src/main/ask-gate.ts:7-31,56,70,126`；`src/main/card-action-handlers.ts:42-44` |
| 失效只有 abort 一条路：`ctx.signal` abort 才 reject pending | `src/main/ask-gate.ts:68-69`；`src/main/tool-gates.ts` 的 `signal: ctx.signal` |
| 转圈/按钮五路拼：`runningSet` ref、`stoppedIds`、`Date.now()` 1.5s 窗、`modelWaiting`、尾扫 `phaseLabel` | `apps/desktop/src/renderer/state/run-readings.ts:30,46,51,55` |
| 没有随机事件序列测试（无 fast-check；只有取消后 decide=false 的确定性断言） | `package.json`；`apps/desktop/tests/approval-e2e.test.ts:123,172` |

## 2. 状态集

| phase | 含义 | 进入判据（§4 的优先级） | UI |
| --- | --- | --- | --- |
| `idle` | 会话里没有 run（没有开轮 `user_message`） | — | 就绪；不转圈 |
| `generating` | 模型在产出 / 等下一次模型调用（含 thinking） | 默认兜底 | 「思考中」；转圈 |
| `waiting_approval` | 一张主会话审批卡在等 | `pending.ask.runId === runId` | 「等待审批」；锁输入 |
| `waiting_input` | clarify 表单 / plan 批准在等用户 | `pendingClarifyOf` / `pendingPlanOf` | 「等你回复」/「等你批准」 |
| `executing` | 有未回执的 `tool_call` | 尾扫：`tool_call.id ∉ seenResultIds` | 「执行中 · <tool>」；转圈 |
| `verifying` | 有未回执的 verify 工具调用 | 尾扫：`tool_call.name === "verify"` 且未回执 | 「验证中」；转圈 |
| `ended` | 本轮有终态记录；`outcome` ∈ success / failed / cancelled（旧日志为 unknown） | §5 | 终态；不转圈 |

对建议表的三处说明，都写明理由：

- **多一个 `waiting_input`**：clarify / plan 在等用户，和「等审批」不是一回事（没有风险放行动作，按钮是填空/批准计划）。并进 `waiting_approval` 会让文案撒谎。
- **`idle` 不是 run 的状态**：它是「还没有 run」；`ended` 才是 run 的终态。
- **`verifying` 只认模型调的 verify**：harness 的自动验证拍没有 `tool_call`（`HARNESS_VERIFY_CALL_ID`，`src/agent/loop.ts:291-293`），该拍期间停在 `generating`；要单列得加开始标记，本设计不做。

## 3. 类型与入口

```ts
export type RunOutcome = "success" | "failed" | "cancelled" | "unknown";

export type RunState =
  | { phase: "idle"; runId: null }
  | { phase: "generating"; runId: string }
  | { phase: "waiting_approval"; runId: string; askId: string; callId?: string; tool?: string }
  | { phase: "waiting_input"; runId: string; callId: string; kind: "clarify" | "plan" }
  | { phase: "executing"; runId: string; callId: string; tool: string }
  | { phase: "verifying"; runId: string; callId: string }
  | { phase: "ended"; runId: string; outcome: RunOutcome; reason?: string };

export function runStateOf(
  events: readonly AgentEvent[],
  pending: { ask?: { askId: string; runId: string; callId?: string; tool?: string } | null } = {},
  live = true,
): RunState;
```

- 文件：**新建 `src/agent/run-state.ts`**（纯函数，只 import 类型与 `isWorkerSubflowEvent`）。渲染层 derived 直接 import（先例：`isWorkerSubflowEvent`）。
- **`runId` 是推导值**：`"run:" + eventIdAt(events, startIndex)`（1-based 行号口径，`src/agent/context.ts` 的 `eventIdAt` 同族）；来源视图（fork）下用 `EventRef` 的 `sessionId:eventId`。**不新增字段、不用随机 id**——重放必须得到同一个 id。
- **边界复用，不抄第二份**：把「当前 run 起点」从 `eventsForCurrentRun`（`src/agent/delivery-guard.ts:140-158`）抽成导出的纯函数 `currentRunStartIndex(events)`，`eventsForCurrentRun` 与 `runStateOf` 都调它。边界 = 最后一条主会话 `user_message`，且 `origin.kind !== "steering"`、非 paused bot_dispatch。
- 输入 = 与 UI 同一份**有效视图**（`effectiveEvents` 投影之后，`session_rewind` 已生效）；只筛 `isWorkerSubflowEvent(e) === false` 的主会话事件。

## 4. 判定顺序（优先级，先中先赢）

1. 找 `start = currentRunStartIndex(events)`。没有 → `{ phase: "idle", runId: null }`。
2. 在 `events[start..]` 里找**第一条主会话终态记录**（`type === "agent_status"`、无 `agent_id`、`status ∈ done|failed|cancelled`）→ `ended`，映射 `done→success / failed→failed / cancelled→cancelled`。**它一锤定音，后面的事件全不看**（吸收）。
3. 没有终态记录且 `live === false` → `{ phase: "ended", runId, outcome: "unknown" }`（旧日志 / 崩溃残留；**不转圈**）。
4. `pending.ask` 且 `pending.ask.runId === runId` → `waiting_approval`（带 askId/callId/tool）。`runId` 对不上 → **忽略**，不得进状态（§6 R4）。
5. `pendingClarifyOf(events)` → `waiting_input(kind:"clarify")`；`pendingPlanOf(events)` → `waiting_input(kind:"plan")`。两支现住 `derived/run.ts:96-112`，搬进 run-state 成为唯一份。
6. 尾扫（同 `deriveRunPhase` 的算法并补 verify）：从尾往前，`tool_result` / `verify_result` 的 callId 记进 `seen`；遇 `tool_call` 且 `id ∉ seen` ⇒ `name === "verify" ? verifying : executing`；`assistant_delta`（且没看过 result）⇒ 停。扫完没有 ⇒ `generating`。
7. 其它事件（`assistant_message`、`usage`、`compaction`、`session_meta*`、`error`、`routing_decision`…）不改变 phase。**`error` 不单独判失败**：败局由终态记录说，避免「落了一条 error 还在转」各地各算一遍。

### 4.1 状态转换表（从 → 触发 → 到）

| 从 | 触发 | 到 |
| --- | --- | --- |
| `idle` | 主会话开轮 `user_message` | `generating`（新 runId） |
| `generating` | `tool_call`（name ≠ verify，未回执） | `executing` |
| `generating` | `tool_call`（name = verify，未回执） | `verifying` |
| `generating` | `clarify_requested` | `waiting_input`（clarify） |
| `generating` | `plan_proposed` | `waiting_input`（plan） |
| `generating` | `pending.ask.runId === runId` | `waiting_approval` |
| `generating` | 主会话终态记录 | `ended` |
| `executing` | 同 callId 的 `tool_result` | `generating` |
| `executing` | 该 tool_call 的 pending ask | `waiting_approval` |
| `executing` | 主会话终态记录 | `ended` |
| `waiting_approval` | 批准（无回执的 `tool_call` 仍在） | `executing` / `verifying`（尾扫） |
| `waiting_approval` | 拒绝 / 超时 / 无人值守 → `tool_result` | `generating` |
| `waiting_approval` | `invalidateRun(runId)` | `ended` |
| `waiting_input` | clarify：同 callId 的 `tool_result`；plan：`plan_approved` | `generating` |
| `verifying` | 同 callId 的 `verify_result` | `generating` |
| 任意 active | 主会话终态记录（done / failed / cancelled） | `ended` |
| 任意 active | `live === false` 且无终态记录 | `ended`（unknown） |
| `ended` | 任何事件（尾工、迟到输出） | `ended`（**吸收**） |
| `ended` | 新的开轮 `user_message` | `generating`（新 runId） |
| 任意 | steering `user_message` | 不变（不开新 run） |
| 任意 | worker 子流事件（有 `agent_id`） | 不变 |

## 5. 终态记录（唯一新增的落盘事实）

形状（写进 JSONL）：

```json
{"type":"agent_status","status":"done|failed|cancelled","reason":"...","ts":1234567890}
```

无 `agent_id` ⇒ 主会话终态（`isWorkerSubflowEvent` 早已把缺/空 `agent_id` 当主会话，`src/agent/subflow.ts`）。
`isMainSessionTerminalEvent`（`apps/desktop/src/renderer/derived/session.ts:48-53`）已经认这个形状——**现在缺的就是把这条落盘**。

**写在哪（唯一写点，不许在 loop 的十来个 return 上各写）**：`runAgent` / `runValidatedRequest` 的收束 `finally`——它才知道 outcome：

- `signal.aborted` → `cancelled`
- 正常返回 → `done`
- 抛 → `failed`（`reason` 取错误摘要 / `max_steps` / `quality_gate` 的分类）
- **每条 run 恰好一条**：写前查本条 run 是否已有终态记录（幂等，防 double-settle 重写）。`ts` 走现有盖法。
- 同一瞬：`askGate.invalidateRun(runId)`（§6 R3）。

**类型**：`AgentStatusEvent.agent_id` 从必填改可选（`src/events/types.ts:601-607`），注释写明「缺席 = 主会话终态」。消费方用 `hasWorkerId()` 判——别再手写 `=== undefined`。

**旧 push-only 合成**（`kernel-host.ts:738-751`）保留为实时推送，payload 与落盘那条同值（或直接改从事件流出）。

**兼容**：旧日志没有终态记录 → §4 第 3 步 `ended(unknown)`。`replay()` 不动（逐字照读；这条只是普通 `agent_status`）。

## 6. 审批失效规则（R1–R9）

- **R1 绑定**：`AskRequest` / `AskPayload` 增 `runId: string`（必填）＋ `callId?: string`（工具审批必带，来自 `ToolContext.callId`，`src/tools/base.ts:54`）。`askId` 仍是 UI 的唯一 id（进程内 `ask-<seq>`），不复用、不保证跨进程——绑定靠 runId。**runId 只在会话内唯一**（`run:<事件 id>` 跨会话会撞号）⇒ 作废与校验一律按 `(sessionId, runId)` 配对。
- **R2 归属校验**：`AskGate` 的 pending 条目存 `{askId, runId, callId?, sessionId?}`；`decide(askId)` 先验该条目的 `runId === 该会话当前 runId`，不等即 `false`、不 resolve。
- **R3 run 结束即作废（核心）**：`runStateOf` 到 `ended` 的同一刻（写终态记录的 `finally`）调 `askGate.invalidateRun(runId)`：该 run 所有 pending 立刻收到 `{outcome:"rejected", reason:"run_ended"}` 并从 map 删掉；之后 `decide(askId)` 一律 `false`。`AskOutcomeReason` 增 `"run_ended"`。
- **R4 新 run 一律清旧账**：开轮 `user_message` 一出现，上一 run 的 pending 全部作废（哪怕上一 run 没留终态记录）。`askGate.invalidateOtherRuns(runId)`。
- **R5 取消**：既有 `ctx.signal` abort 立即 reject 的路径照旧；`ended(cancelled)` 同样触发 R3。
- **R6 超时**：60s 超时仍是 `reason: "timeout"`（不是 run_ended）。
- **R7 不落盘、不复活**：主会话审批只活在内存（今天就是）。重启后没有 pending ⇒ `waiting_approval` 不可能由日志重放出来（§4 只会走到 ended）。渲染层只渲染 `ask.runId === state.runId && state.phase !== "ended"` 的卡；`askBySid` 里不匹配的卡不显示、按钮不接线。
- **R8 尾工例外（不然会误杀）**：会话结束自动沉淀的全局记忆审批（`agent-runner.ts:2356-2368`）本来就发生在 run 收束之后（`runSessionEndDistill`），**不属于任何 run**：`runId: null` / `scope: "tail"`，不进 `waiting_approval`（state 仍 ended），不受 R3 影响；它由下一个 run 的 `awaitSessionTailWork` 中止。**不许**把它绑到刚结束的 runId 上——R3 会当场把它杀掉。
- **R9 决议幂等**：同一 `askId` 重复 `decide` → 第一次 true、其后 false（现有 map 删除即幂等）。已失效的 askId 永不复活（seq 单调；重启后 seq 重来也靠 runId 校验挡）。

## 7. UI：只从 RunState 推导

- `apps/desktop/src/renderer/derived/run.ts`：删 `deriveRunPhase`（改成 `runStateOf` 的薄包装）；`runPhaseLabel(phase, …)` 收缩为 `labelOf(state)` 一张表，不再是 5 个布尔。
- `apps/desktop/src/renderer/state/run-readings.ts`：`runningActive = state.phase ∉ {idle, ended}`；删 `answerQuiet`（`Date.now()` 1.5s 窗）与 `modelWaiting` 的判忙职责；`stoppedIds` 退出「是否在跑」的判定（`ended(cancelled)` 自己就是 ended）。
- `state/run-queue.ts` / `state/session-subscription.ts`：`runningSet` 的双写者（run promise 的 drain 与终态 event）删掉——`runningActive` 从 `runStateOf` 读。
- 按钮：可发送 = `phase ∈ {idle, ended}`；可停止 = `phase ∈ {generating, executing, verifying}`；`waiting_approval` / `waiting_input` 锁输入（沿用现状）。
- `openSession.running` 只当 `live` 事实用（§4 第 3 步），不再作第二份「在跑」来源。
- 任何新 UI 的 bool 不许自己扫 events。

## 8. 改动面（建议顺序，给 Codex 的切法）

1. 新建 `src/agent/run-state.ts`（纯）：`currentRunStartIndex`、`runIdOf`、`runStateOf`；把 `pendingClarifyOf` / `pendingPlanOf` 从 `apps/desktop/src/renderer/derived/run.ts` 搬来（渲染层 re-export）；`delivery-guard.ts` 的 `eventsForCurrentRun` 改调 `currentRunStartIndex`。
2. `src/events/types.ts`：`AgentStatusEvent.agent_id?: string`（+ 主会话终态注释）。
3. `src/main/ask-gate.ts`：`runId`/`callId` 字段；`invalidateRun` / `invalidateOtherRuns`；`decide` 的 runId 校验；`AskOutcomeReason` 加 `run_ended`。
4. 传参点：`src/main/tool-gates.ts` 的 `askGate.request(..., {..., runId, callId: ctx.callId})`（gatedTool / gatedMcpTool / gatedModuleTool 三处同形）；`verifyExec` 的 `verify_exec` 卡带 `runId`；`agent-runner.ts` 的 remember / obs_recall / distill 按 §6 R8 分类。
5. `src/main/agent-runner.ts` + `src/agent/loop.ts`：runId 传到 ToolContext（或 AskGate 闭包）；收束 finally 写终态记录 + `invalidateRun`。
6. renderer：`derived/run.ts` → `runStateOf`；`state/run-readings.ts`、`run-queue.ts`、`session-subscription.ts` 收编；`derived/model-waiting.ts` / `answerQuiet` 相关删。
7. 测试：见 §9。

## 9. 给 Codex 的验收用例

约定：给定 `events` 数组（主会话事件）直接调 `runStateOf`，断言 `{phase, runId?}` 或 `outcome`。
文件：`tests/run-state.test.ts`、`tests/run-state.random.test.ts`、`tests/ask-gate.test.ts`（扩）、`apps/desktop/tests/run-state-ui.test.ts`。
**不得新增依赖**：随机序列用测试内自带的带种子 LCG，不用 fast-check。

### A. 状态推导（确定性）

- **AC-01** `[]` → `phase: "idle"`, `runId: null`。
- **AC-02** `[user_message("hi")]` → `generating`，`runId === "run:1"`（1-based 事件 id）。
- **AC-03** `[user_message, assistant_delta]` → `generating`。
- **AC-04** `[user_message, tool_call{id:"c1",name:"read_file"}]` → `executing`，`callId: "c1"`，`tool: "read_file"`。
- **AC-05** AC-04 + `tool_result{callId:"c1"}` → `generating`。
- **AC-06** `[user_message, tool_call{id:"v1",name:"verify"}]` → `verifying`；再 `verify_result{callId:"v1"}` → `generating`。
- **AC-07** `[user_message, clarify_requested{callId:"q1"}]` → `waiting_input`（kind `clarify`）；再 `tool_result{callId:"q1"}` → `generating`。
- **AC-08** `[user_message, plan_proposed{callId:"p1"}]` → `waiting_input`（kind `plan`）；再 `plan_approved{callId:"p1"}` → `generating`。
- **AC-09** pending ask `{askId:"a1",runId:"run:1",callId:"c1"}` → `waiting_approval`（且优先于未回执 `tool_call` 的 `executing` 判定）；同 pending 但 `runId:"run:99"` → 与不传 pending 完全相同。
- **AC-10** `[user_message, agent_status{status:"done"}]` → `ended(success)`；`failed`→`failed`；`cancelled`→`cancelled`。
- **AC-11** ended 后追加 `assistant_delta` / `assistant_message` / `tool_call` / `tool_result` / `usage` → 仍 `ended`、outcome 不变；再追一条开轮 `user_message` → 新 `generating`，runId 不同。
- **AC-12** `user_message(origin:{kind:"steering"})` 不新起 run、phase 不变。
- **AC-13** 带 `agent_id` 的 worker 事件不影响主会话 state（与不插它们时相等）。
- **AC-14** 无终态记录 + `live=false` → `ended(unknown)`（不是 `generating`）。
- **AC-15** `live=true` 无终态 → 按 §4 第 6 步（generating / executing / verifying）推导。
- **AC-16** 同输入连调两次深相等；系统时间改到两个不同值 → 结果不变（不读钟）。

### B. 审批失效（`AskGate`）

- **AC-17** `request("run_shell", args, {runId:"run:1", callId:"c1"})` → pending 条目带 runId/callId，`pendingCount === 1`。
- **AC-18** `invalidateRun("run:1")` → `pendingCount === 0`；原 promise 解析为 `{outcome:"rejected", reason:"run_ended"}`；此后 `decide(askId)` 为 `false`。
- **AC-19** `invalidateRun("run:2")` 不影响 run:1 的 pending。
- **AC-20** 当前 run 已 ended（或无此 run）时 `decide(askId)` → `false`（即使 askId 在 map 中）。
- **AC-21** 新开轮 `user_message` 之后，上一 run 的 pending 全部被拒（`invalidateOtherRuns`）。
- **AC-22** 同一 `askId` 连调 `decide` 两次 → `true` 然后 `false`。
- **AC-23** 超时 → `reason: "timeout"`；abort → `reason: "user"`（不变）。
- **AC-24** 尾工 ask（`runId: null`）不被 run:1 的 `invalidateRun` 拒。

### C. 随机事件序列（种子固定，无新依赖）

- **AC-25** 生成器：固定 seed LCG；事件池 = `user_message`（含 steering 变体）、`assistant_delta`、`assistant_message`、`tool_call`（verify / 普通）、`tool_result`（随机 callId）、`clarify_requested`、`plan_proposed`、`verify_result`、`agent_status`（随机 status）、`usage`、`compaction`、worker 事件（带 agent_id）。长度 0..200，seed `0xC41A` 跑 1000 条。断言：
  - a. 每次返回合法 phase（枚举内、必需字段在）——全函数，不抛。
  - b. 若序列在某点已有主会话终态记录：其后任意后缀（不含新开轮 `user_message`）→ phase 恒为 `ended`，outcome 不变。
  - c. 若 `pending.ask.runId !== state.runId` → 结果与不传 `pending` 完全相等。
  - d. `runStateOf(seq)` 重复调用深相等（纯）。
  - e. 对同一 events 从空重算 === 逐条 append 后重算（无隐藏状态）。
  - f. `isActive(state) === false` 当且仅当 phase ∈ {idle, ended}。
- **AC-26** 在 AC-25 得到的每个 ended 状态上，随机拿旧 askId 调 `decide` → 100% `false`，无 callback 被 resolve。
- **AC-27** 任意序列上 `invalidateRun(state.runId)` 后，该 run 每个 pending 的 resolve 次数 ≤ 1 且 outcome 必为 rejected。

### D. 界面 / 回归

- **AC-28** `rg "deriveRunPhase" apps/desktop/src` → 0 命中（只许 `runStateOf` 的适配存在）。
- **AC-29** `run-readings` 的 `runningActive` 只等于 `phase ∉ {idle, ended}`；`answerQuiet` / `Date.now()` 不再参与状态判定。
- **AC-30** replay 含终态记录的会话 fixture → `ended` → 无 spinner；replay 旧日志（无终态、live=false）→ `ended(unknown)` → 无 spinner。
- **AC-31** `pnpm typecheck`、`pnpm test`、`pnpm --filter cairn-desktop test`、`pnpm renderer-layer-check` 全绿；`replay()` 不解释记录（既有测试不动）。
- **AC-32** 既有确定性断言保留：`apps/desktop/tests/approval-e2e.test.ts:123,172`（取消后 decide 为 false）仍绿。

## 10. 边界 / 不做

- worker 的 `AgentStatus` 五态（`src/events/types.ts:539`）不动：它是 worker 子流自己的状态机；主会话 run 状态不读它。
- 不改 loop 的语义；不给 auto-verify 加开始标记（§2 注）。
- 不把主会话审批写成 `approval_requested` 事件（那是 worker 的协议；主会话走 IPC AskGate）。要审批留痕另开一项。
- 不改 `replay()`。不改压缩 / 编排 / 验证语义。

# ADR 0010：任务验收合同闭环（考卷与盖章同源）

- 状态：**已接受（本轮实现）**——2026-11-15
- 日期：2026-11-15
- 决策者：仓库所有者（本次强化由「加强完善项目独特的任务能力和工具」发起）
- 取代：无（不推翻任何既有契约；只补既有链条上断掉的最后一环）
- 关联：`src/agent/goal.ts`、`src/main/goal-handlers.ts`、`src/events/verify-declaration.ts`、
  `src/agent/acceptance-contract.ts`、`src/agent/verify.ts`、`src/main/agent-runner.ts`、
  `tests/goal-stop-decision.test.ts`、`tests/goal-evidence-attribution.test.ts`、
  `tests/plan-persist-cross-run.test.ts`

## 一、问题：考卷与盖章不是同一份来源

Cairn 的差异化能力是「判据可重放、证据可归因、门不能被模型绕过」。这条链在 0.2.0
已经大半接通：

- 人可通过 CLI `--verify <cmd>` 把验收命令写进 `session_meta_update.verify`
  （`src/events/types.ts`）；`findEffectiveVerifyDeclaration` 按「当前任务窗口」投影出
  最后一份合法声明，goal 续跑与轮中插话不重置窗口，坏声明 fail-closed。
- `acceptanceContractNote` 把它渲染成模型可见的
  `[Task Acceptance Contract - Host Declaration]`，明写「完成必须这些命令跑绿」。
- `resolveVerifyConfig` 让任务声明优先于仓库配置/探测；`verify_result.source`
  把这一拍用的判据来源（`task` / `config` / `probed` / `none`）落进事件流。
- `projectGoal` 从父流事件投影证据四态；`goalStopDecision` 只认 `verified` 判 `done`。
- `tests/action-fusion.test.ts` 明确判死「模型提交的 plan.verify 不许变成 lint 命令」，
  `action-fusion.ts` 也钉住「探测命令永不由模型提供」——**模型不能自己出考卷**。

断口在最后一环：`goalStopDecision` 的 `done` 认的是「任意一拍绿验证」，并不要求那一拍
跑的是人声明的验收命令。于是模型看到合同说「必须跑 A」，却可以拿仓库自带 lint B 的绿拍
冒领完成；而 `tests/task-acceptance-contract.test.ts` 只证明了资料信封进上下文，
没有把信封接到完成判据上。

另一处相邻缺口：run 入口用
`seedPendingPlanFromEvents(await replay(...).catch(() => []))` 播种盘上待决方案，
把**所有**读盘错误（中段坏行、权限、软链）吞成「没有待决方案」⇒ 写禁静默敞开，
是 fail-open。

## 二、决策

### 2.1 完成判据绑定任务验收合同

- 新增纯函数 `acceptanceViewOf(events)`（`src/agent/goal.ts`）：与上下文层共用
  `findEffectiveVerifyDeclaration(events, effectiveBoundary(events), declarationExcludedIds(events))`
  的窗口口径，读出 `{required, verified}`；`verified` 只认父流最后一次
  `verify_result.ok && source === "task"`，worker 归因（`agent_id`）不替父会话答考卷，
  环境红（既有的 `isEnvVerifyCause`）不顶掉先前那份绿证据。
- `projectGoal` 把该读数挂到 `GoalView.acceptance`；`goalNextTurn` 把它喂给
  `goalStopDecision` 的两个**可选**输入 `acceptanceRequired` / `acceptanceVerified`。
- `done` 的条件收紧为：`verified` 且（没有合同 或 合同已答对）。有合同而绿证据来自
  别的面时，走既有的 `hint` 通道告诉模型「用 verify 重跑该判据」，不新增文本面参数
  （`scripts/lib/mutations/main.mjs` 的锚点逐字钉着 `goalReminder(...)` 调用串）。
- 该 `continue` 分支放在轮次/美元闸**之后**：合同未答不是无限续跑许可证，硬上限照旧收场。

### 2.2 读盘失败 fail loud

`agent-runner.ts` 的 `.catch(() => [])` 收窄为：仅 `ENOENT`（会话尚无日志）当空会话，
其余错误原样抛出，由 `runAgent` 的 catch/finally 收场。方案门禁闭，不静默敞开。
与 `goal-handlers.ts` 里 `goalViewOf` / `emitGoalStoppedOnThrow` 的 ENOENT 口径一致。

## 三、不变量与边界

- **零新事件、零新工具、零输出字节变化**：全部走既有事件字段
  （`session_meta*.verify`、`verify_result.source`、`agent_id`、`cause`）与可选入参。
  静态工具仍 19 个；`tools-check`、`readme-tool-count`、权限 GOLDEN 全不动。
- **旧日志逐字兼容**：没有 `session_meta*.verify` 的会话，`acceptance` 为
  `{required:false, verified:false}`，`goalStopDecision` 行为与改动前逐字相同；
  `verify_result.source` 缺席按「未标」处理，绝不猜成 `task`。
- **判据源仍只认人/宿主与仓库**：`plan.verify` 继续只解析不执行（安全裁决不变），
  模型不能通过 `propose_plan` 给自己换考卷。`--verify` 声明在 goal 循环每一轮都
  原样透传给 `runAgent`（`agent-runner.ts` 的 `over.verifyDeclaration`），
  `autoVerify` 补拍走同一个 hook，同样落 `source:"task"`。
- **父流归因不变**：worker 的绿拍（带 `agent_id`）既不替父会话判 `verified`，
  也不替它答合同；worker 自己的证据链仍走 `workerVerificationEvidence` 原判据。

## 四、验收证据（本轮实测）

- 定向行为测试：`10` 个文件 / `187` 条用例全绿；其中新增
  `验收合同闭环`（5 条）、`acceptanceViewOf / projectGoal`（8 条）、
  `待决方案读盘失败`（2 条，含 ENOENT 负控）。
- 全量核心套件：`pnpm test:capped` 等价命令，`647` 文件 / `7368` 条用例全绿
  （17:29，含本轮改动）。
- `node --import tsx scripts/typecheck.ts`：`tsc --noEmit` 0 报错。
- 变更相关契约门全绿：`prompt-surface-check`、`event-semantics-check`、
  `session-semantics-check`（43 项）、`replay-determinism-check`（4/4）、
  `tools-check`、`map-check`、`prune-check`、`gate-check`。
  `gate-check` 的 `UNVERIFIED=1` 是无 `CAIRN_API_KEY` 时暗卷跳过的既有诚实读数，
  不是失败，也与本轮改动无关。

## 五、后续（不在本 ADR 范围）

- 目标漂移 `goal-drift` 仍是 stderr/信号观测，未接回目标状态机；
- `Orchestrator` 与 `OrchestrationEngine` 两套证据/交付语义尚未统一；
- 工具底座的**错误码 / `signal` / 门超时**已于同日完成第一批（见 CHANGELOG「工具底座统一（第一批）」与
  `tests/tool-error-signal.test.ts`）：`tool_result.errorCode` 为增量可选字段，缺席即旧行为；
  生产装配根的门超时接线经复核原本就完好，本批只补工具层显式透传与行为证人。
- 工具层幂等键下沉（`ToolContext` 已可见 `requestId`，但 `submissionRequestId` 的「同 id
  复用原提交」按 ADR 0005 是刻意裁决，未加 args 摘要）、结果截断结构字段（`grep`/`glob`/
  `read_file` 已落 `truncation`）、rg/glob 取消信号（已接），均于 2026-11-15 第三批完成；
  见 CHANGELOG「工具底座统一（第三批）」与 `tests/tool-truncation-signal.test.ts`。
- `spawnTracked` 已于第四批（2026-11-15）新增可选 `signal`/`onAbort` 取消通道，
  `git_read` / `render_image` 已接入；其余 10 个调用点（verify / sandbox / 插件 hook /
  run_shell / 后台任务）不传 signal = 逐字旧行为，按各自领域另行裁决。
  `ToolResult.truncation` 覆盖到 6 把工具（grep/glob/read_file/git_read/list_dir/read_doc）。
- LSP 长驻 client 的 `AbortSignal` 取消与 MCP `tools/call` 返回体的 `truncation`
  已于 2026-11-15 第五批完成（见 CHANGELOG「工具底座统一（第五批）」、
  `tests/lsp-signal.test.ts`、`tests/mcp-bounds.test.ts`）；`plugins-check` 判卷夹具的
  信任表自撞按 [`0011-plugins-check-trust-file-location.md`](0011-plugins-check-trust-file-location.md)
  的裁决修好，`pnpm verify` 不再被这道门拖红。
- 仍未做：`truncation` 尚未覆盖其余静态工具与 hook `additionalContext`
  （后者不是 `ToolResult`，已有 `droppedContextHandlers`/`overflowFiles` 结构读数，
  若要结构化须另起一列）；`collectDiagnostics` / `prefetchLsp` 这两条写后诊断旁路
  没有 `ctx.signal`，按方案 C 的裁决留作独立一批。

# Task 4 报告：loop 在下一个工具执行前拦截高置信漂移

- 状态：**NEEDS_CONTEXT**
- 工作树：`/Users/ze/Downloads/Cairn/cairn/.worktrees/long-run-control-20261124`
- 分支：`long-run-control-20261124`
- Base：`eb490b7139f5cc064e065077540fd2b766ae921b`
- 提交：无（未提交不完整/被阻断的实现）

## 阻断结论

brief 的取消用例不能在现有 loop 提交控制流下成立；另外，brief 指定的 `return "stop"` 与质量档收束分支存在语义冲突。按任务要求，未猜测修改方案，未继续生产代码，未创建提交。

### 1. 取消用例在到达 `submissions.claim` 前就被流包装器吞掉

brief 的 provider 先 `controller.abort()`，再 yield `tool_call`。现有 `src/agent/loop.ts:553-558` 的 `streamFn` 在每次消费 raw output 后、yield 给外层前执行：

```ts
if (opts.signal?.aborted && output.type !== "usage") return;
yield output;
```

因此该迟到 `tool_call` 不会进入外层 `for await`，也不会落 `tool_call`，更不会进入 `submissions.claim` 内的取消分支（`src/agent/loop.ts:668-671`）。那条分支本来会调用 `cancelUnstartedTool` 并补配对回执，但 brief 的输入根本到不了那里。

RED 实测中，取消用例的 `hit` 为 `undefined`，与上述分支一致。要让该 exact 用例变绿，必须改变现有取消时迟到输出的过滤语义，或改写用例让取消发生在 tool_call 已进入提交块之后；两者都超出 brief 授权范围，故需要澄清，不能自行选择。

### 2. 指定 `return "stop"` 会误入质量门异常收束

漂移闸 proposed 分支位于 `submissions.claim` 内。返回 `"stop"` 后，外层 `src/agent/loop.ts:988-991` 执行：

```ts
if (control === "stop") {
  if (opts.requireGreenVerify === true) await enforceQualityGate(step);
  return;
}
```

`enforceQualityGate`（`src/agent/loop.ts:519-532`）只在 `wroteThisRun && !signal.aborted` 时提前返回。若本次 run 较早前已经写盘、尚未在写后取得绿验，且宿主开启 `requireGreenVerify`（生产质量档确实开启，见 `src/main/agent-runner.ts:1627`），漂移暂停回调成功写入 `goal_paused` 后仍会抛 `QualityGateError`。这把“已暂停等待用户确认”错误升级成质量门失败，可能触发 main 异常收场的 `goal_stopped`，与设计 §5.5/§5.6 的漂移暂停语义冲突。

取消路径因 `signal.aborted=true` 不会撞上这一问题；漂移暂停路径没有该标志。需要一个经确认的提交控制结果或明确的跳过质量门条件，不能靠猜测把 `"stop"` 改成新返回值。

## RED 证据

先按 brief 原文创建 `tests/loop-goal-drift.test.ts`，未改生产代码。

命令：

```bash
pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/loop-goal-drift.test.ts tests/tool-block-witness.test.ts
```

结果：退出码 1；2 个文件中 1 个失败；14 tests 中 3 failed / 11 passed。

- 高置信漂移用例：工具仍执行，最终因 `maxSteps=50` 抛错；符合缺失漂移闸的预期 RED。
- 取消用例：未产生 `tool_result`，`hit` 为 `undefined`；这是上述流包装器阻断，不是单纯缺失 guard。
- guard 抛错用例：未调用 guard，最终得到 `maxSteps=50` 而非 `pause append failed`；符合缺失 guard 的预期 RED。

包含 lesson-not-executed bucket 的聚焦命令：

```bash
pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/loop-goal-drift.test.ts tests/tool-block-witness.test.ts tests/lesson-not-executed-bucket.test.ts
```

结果：退出码 1；3 个文件中 1 个失败；17 tests 中 3 failed / 14 passed，0 skipped。既有 witness 11/11 与 lesson bucket 3/3 通过。

## GREEN 证据

无。由于 exact 取消用例在提交前被过滤，且 proposed `return "stop"` 存在质量门冲突，继续实现并宣称 GREEN 会掩盖真实控制流问题。未运行类型检查或全量门禁；未提交。

## 文件变更

仅新增 RED 证人：

- `/Users/ze/Downloads/Cairn/cairn/.worktrees/long-run-control-20261124/tests/loop-goal-drift.test.ts`

本任务报告：

- `/Users/ze/Downloads/Cairn/cairn/.worktrees/long-run-control-20261124/.superpowers/sdd/2026-11-24-long-run-control-context-integrity/task-4-report.md`

未修改 `src/events/types.ts`、`src/agent/loop.ts`、`tests/tool-block-witness.test.ts`，未触碰冻结 fixture、memory/tool-schema/MCP/supervisor/team-IM。

## 自审

- 已先读 task brief、Task 3 导出与实现、提交账本及 committed spec。
- TDD RED 已真实运行并记录；没有在生产代码前声称通过。
- 取消、工具表与 skill 拒绝优先级未被改动；没有新增事件类型。
- 没有为了复现 proposed 分支而放宽既有取消过滤，也没有把取消回执伪造到提交块之外。
- 检查了 proposed 返回值的所有直接消费者，发现质量门分支冲突并停止，未猜测新控制协议。
- 工作树仅新增上述测试文件；`git diff --check` 通过（新文件未纳入 diff 检查）。

## Concerns / 需要调用方裁决

1. 取消用例应改为“tool_call 已进入提交块后取消”，还是授权调整 `streamFn` 的迟到输出处理？后者可能改变既有取消语义。
2. 漂移暂停应使用独立提交结果（并在外层跳过 `enforceQualityGate`），还是给 `"stop"` 增加显式的 pause 上下文？需要确认 Task 5 main 异常收场与质量门的交互。
3. 在上述两点裁决前，不应按原 brief 提交，否则要么取消测试仍红，要么质量档暂停可能被改写成失败终态。

---

# Task 4 恢复实现报告

- 状态：**DONE**
- 恢复分支：`long-run-control-20261124`
- Base：`eb490b7139f5cc064e065077540fd2b766ae921b`
- 实现方式：保留上方 NEEDS_CONTEXT 与 RED 记录，按调用方三条裁决恢复实现。

## 调用方裁决的落实

1. 未修改 `streamFn` 的取消过滤。取消用例改为在 `events.append` 收到 `tool_call` 时 abort，使既有 in-claim 取消分支补 cancelled 回执；guard 未被调用，回执不伪造 `blockedBy`。
2. run 的 `SubmissionLedger` 结果联合增加 `"goal-drift"`。guard 返回 `"paused"` 或 `"stopped"` 时，均补配对 `tool_result{blockedBy:"goal-drift"}` 并返回该控制值；外层在普通 `"stop"` 质量门分支之前直接返回。
3. 新增 `requireGreenVerify:true` 回归：首轮 mock `write_file` 成功并置 `wroteThisRun`，次轮漂移暂停；runLoop resolve，`read_file` 执行次数为 0，漂移回执存在，且没有 `quality gate:` error。

生产实现使用 Task 3 的 `assessGoalDrift` / `latestUserMessage` / `goalDriftPauseReason`。评估在每个 `tool_call` 进入 claim 前取料；guard 调用位于取消、工具表、skill 摘除之后，verify、hook、权限门与工具执行之前。guard 抛错时先补配对 goal-drift 回执再原样抛出。`TOOL_BLOCK_REASONS` 末尾增加 `"goal-drift"`；witness 保留原六行并增加第七行，枚举分母与 loop 字面值证人同步扩到七道。

## RED 证据（恢复实现前，工作树）

先按裁决调整红测：取消在 tool_call append 时触发，并补 stopped 与写后漂移质量门回归；witness 增加第七行。未改生产代码时运行：

```bash
pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/loop-goal-drift.test.ts tests/tool-block-witness.test.ts tests/lesson-not-executed-bucket.test.ts
```

结果：退出码 1；3 files 中 2 failed / 1 passed；20 tests 中 6 failed / 14 passed，0 skipped。漂移用例因 guard 缺失走到 `maxSteps=50`；witness 第七行与枚举分母失败；lesson bucket 3/3 通过。裁决后的取消用例通过，证明不改变 `streamFn` 也能覆盖既有 in-claim 取消分支。

## GREEN 证据（工作树）

同一聚焦命令在生产实现后运行：

```bash
pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/loop-goal-drift.test.ts tests/tool-block-witness.test.ts tests/lesson-not-executed-bucket.test.ts
```

结果：退出码 0；3 files passed；20 tests passed，0 skipped（loop-goal-drift 5/5、tool-block-witness 12/12、lesson bucket 3/3）。

另跑既有 loop 回归：

```bash
pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 tests/loop-goal-drift.test.ts tests/loop.test.ts tests/tool-block-witness.test.ts tests/lesson-not-executed-bucket.test.ts
```

结果：退出码 0；4 files passed；44 tests passed，0 skipped（loop-goal-drift 5、loop 24、witness 12、lesson 3）。

类型检查：

```bash
node --import tsx scripts/typecheck.ts
```

结果：退出码 0；`tsc --noEmit` 通过，0 条报错。`git diff --check` 通过。

## 文件变更

- `/Users/ze/Downloads/Cairn/cairn/.worktrees/long-run-control-20261124/src/events/types.ts`
- `/Users/ze/Downloads/Cairn/cairn/.worktrees/long-run-control-20261124/src/agent/loop.ts`
- `/Users/ze/Downloads/Cairn/cairn/.worktrees/long-run-control-20261124/tests/tool-block-witness.test.ts`
- `/Users/ze/Downloads/Cairn/cairn/.worktrees/long-run-control-20261124/tests/loop-goal-drift.test.ts`
- 本报告（追加恢复实现记录，未覆盖上方 RED/NEEDS_CONTEXT 历史）

## Concerns

无实现阻断。上述证据覆盖工作树，不包含全量 core/desktop gates、mutation 或 HEAD certification；Task 5 尚未接线宿主 guard。

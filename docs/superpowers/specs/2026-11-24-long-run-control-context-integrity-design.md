# 长任务控制面与上下文完整性 · 设计规格

状态：**三节设计已获业主批准，自审通过，待最终审阅**。本规格只定义行为契约、模块边界、验收与证据口径，不含实现代码。

日期：2026-11-24（Asia/Shanghai）。

证据基线：分支 `bot、UI、chat`，HEAD `d99944674d6617f5e90005a0a6ffae26e4f1733b`。工作树仅有既有未提交文档；本规格不修改、提交或依赖那些团队/IM 文件。

## 1. 目标

第一批只服务一个用户结果：**Cairn 的长任务不因目标漂移继续执行，不因成本未知而悄悄超支，也不因压缩而丢失目标控制事实和早期会话证据**。

采用路径 A「控制面优先加固」：不新建长任务子系统，不重写 goal 状态机，不新增事件类型；直接加固现有 goal、loop、compaction、prune 与 history 投影。

## 2. 非目标

以下内容明确不属于第一批：

- 不重构 M7 记忆检索、成员记忆生命周期或记忆巩固。
- 不重做工具运行时 schema、MCP 内容保真或 supervisor 判据；这些留作后续独立批次。
- 不引入语义模型或 LLM 漂移裁判；第一批仍使用确定性规则与用户授权抑制。
- 不改变全部 `user_message` 永久 keep-first 的现有策略；本批只扩展 goal 控制记录保护。
- 不修改团队/IM 接线、桌面视觉、打包、安装或真实通道流程。
- 不新增事件类型、持久化表、IPC 通道或用户可见工具参数。
- 不宣称真实 provider 的质量、成本或延迟收益；确定性夹具与真实模型读数必须分开。
- 不放宽工作区路径边界、权限门、取消语义或现有验证要求。

## 3. 现状证据

| 问题 | 当前行为 | 证据 |
|---|---|---|
| 非法美元上限关闭预算闸 | `maxUsd` 为负数、非数字或非有限值时被规范为 `0`，而 `0` 表示美元闸关闭 | `src/agent/goal.ts#parseGoalSpec`；纯函数探针复现 |
| 混合成本被标成完整 | 主会话价格未知、worker 已有入账时，返回已知 worker 金额且 `priceCalibrated=true` | `src/agent/goal.ts#goalWindowSpend`；纯函数探针复现 |
| 漂移只提醒不制动 | 实时 loop 把漂移经验附到工具回执；离线取料只读 `assistant_delta`，忽略 `assistant_message` | `src/agent/loop.ts`、`src/agent/goal-drift.ts`、`src/main/post-run-readings.ts` |
| 暂停/恢复可被压缩丢失 | keep-first 只保护 `goal_set/goal_stopped`，未保护 `goal_paused/goal_resumed` | `src/agent/compaction.ts#keepFirstSet` |
| prune 附件不可回取 | 生产 `computePrune` 未传 workspace，附件即使落盘也只能告诉模型“读不到” | `src/agent/session-provider.ts`、`src/agent/prune.ts`、`tests/prune.test.ts` |
| 旧历史事实不可检索 | `search_history` 默认只扫最新 512 条，旧事实命中返回 `partial + 0 hits` | `src/agent/history-search.ts`、`tests/history-search.test.ts` |

现有相关测试在 `maxWorkers=2` 下通过，但上述边界未被现有断言覆盖；第一批必须先把缺陷写成会红的测试。

## 4. 架构裁决

### 4.1 事件日志仍是唯一事实源

- `replay()` 继续逐字返回事件，不解释控制记录。
- goal 状态、证据窗口、成本窗口和有效上下文仍由现有投影函数从事件流重算。
- 不写第二份长任务状态，不新增控制事件种类。
- 工具被漂移闸拦下时，沿用 `tool_call + tool_result` 原子配对；在 `TOOL_BLOCK_REASONS` 中增加 `goal-drift` 枚举值，不新增事件类型。

### 4.2 纯函数决策，宿主负责落流

- `src/agent/goal.ts` 拥有预算解析、成本完整性、续跑/暂停/停止判据。
- `src/agent/goal-drift.ts` 拥有文本取料、规则命中、用户授权抑制和动作分类。
- `src/agent/loop.ts` 只拥有 run 内安全联锁，不导入 Electron 或 main 模块。
- `src/main/agent-runner.ts` 注入漂移回调，并调用 `src/main/goal-handlers.ts#emitGoalEvent` 落既有 `goal_paused/goal_stopped`。
- `src/main/goal-handlers.ts#goalNextTurn` 继续留在 `runAgent` 外，负责跨轮预算、轮次、续跑和暂停/停止。

### 4.3 上下文投影保持局部修复

- compaction 只扩展 keep-first 控制记录集合。
- prune 只补生产 workspace 接线。
- history 只扩大当前会话来源视图的扫描范围，不开放跨会话检索。

## 5. 行为契约

### 5.1 目标预算输入

`parseGoalSpec` 对 `maxUsd` 采用以下契约：

- 缺省或显式 `0`：关闭美元闸，保持现有行为。
- 有限正数：接受。
- 负数、字符串、布尔值、`null`、`NaN`、`Infinity`：拒绝整个 `goal_set`，返回明确错误，不写事件、不钳成 `0`。

`maxTurns` 的现有钳制行为不在本批改变。

### 5.2 成本完整性

`goalWindowSpend` 保留已知金额，并新增成本完整性状态：

- `complete`：主会话与已结算 worker 的成本均可标定。
- `upper-bound`：所有用量都有价格，但至少一段使用未标定占位价；金额是上界，不是实付。
- `unknown`：存在无法定价的主会话用量，或已结算 worker 有用量但缺少有效 `spent_usd`。

另有 `unbookedWorkers` 表示在途 worker 成本尚未入账。`unknown` 或在途成本不能被当作 `$0`，也不能把已知子集标成完整成本。

### 5.3 跨轮判据

`goalStopDecision` 的结果域在现有 `done / continue / stop` 基础上增加 `pause`。判定顺序：

1. 已有有效 `verified` 证据：`done`，不因成本未知阻断已完成目标。
2. 轮次上限已到：`stop`。
3. `maxUsd = 0`：不启用成本闸，保持现有续跑行为。
4. `maxUsd > 0` 且成本为 `unknown`、存在未入账 worker，或已知/上界金额达到上限：`pause`。
5. 成本为 `upper-bound` 且上界低于上限：`continue`，提醒必须保留“未标定上界”。
6. 其他情况：保持现有 `continue / stop` 判据。

`goalNextTurn` 收到 `pause` 时：

- 交互会话写 `goal_paused`，原因必须写明是成本无法证明低于上限，还是已知/上界金额已达到上限。
- 无人值守或 `noAnswerer` 路径写 `goal_stopped`，因为没有人能够确认恢复。
- 用户显式 `goal_resumed` 视为对下一轮风险的确认；若下一轮结束仍无法标定，则再次暂停，直到用户补齐价格、调整预算或显式关闭美元闸。

### 5.4 漂移取料与分类

`assistantTurnsFromEvents` 统一处理：

- 连续 `assistant_delta` 聚合为模型正文。
- `assistant_message` 作为完整正文来源。
- 同一输出同时存在 delta 与最终 message 时按同一回合去重，优先采用完整 message，不重复计数。
- `tool_call` 作为回合边界；worker 子流不替父会话表达漂移。

漂移动作分类：

- A 类“改/换目标或范围”、C 类“真正目标是另一个”为高置信候选。
- B 类“只修某部分、其余不做”默认只保留现有提醒，不单独触发暂停。
- 最近用户消息明确授权相同范围调整时，抑制对应漂移。
- 授权关系无法确定时，只提醒不暂停；不能把模糊匹配升级成硬停。
- 普通任务推进、引用用户原话、复述已批准计划不得命中高置信动作。

### 5.5 run 内漂移联锁

loop 在模型提交工具调用后，按以下顺序处理：

1. 取消信号仍拥有最高优先级。
2. 工具表、技能拒绝等既有结构性拒绝保持原语义。
3. 若存在活动 goal，调用注入的漂移安全闸。
4. 高置信且未获用户授权的漂移：
   - 不执行该工具；
   - 保留原 `tool_call`；
   - 补 `tool_result.ok=false`、`blockedBy="goal-drift"`，输出点名命中规则与原文片段；
   - 结束当前 run，不发起第二次模型请求；
   - 由 main 回调写一条 `goal_paused`；无人值守路径写 `goal_stopped`。
5. 低置信漂移继续走现有工具执行与经验提醒路径。

自然结束且没有工具调用的高置信漂移，由 `goalNextTurn` 使用现有 `eventsForCurrentRun` 只扫描本轮事件，在下一轮模型请求前暂停；恢复后不得重新扫描旧漂移。

### 5.6 暂停事件写入失败

- 漂移闸一旦决定拦截工具，就不能因暂停事件写失败而继续执行该工具。
- loop 停止并让错误可见；main 的异常收场路径可补 `goal_stopped`，但不得伪装成“暂停已成功”。
- 取消、权限拒绝和未知工具仍使用各自既有 `blockedBy`，不得改写成漂移。

### 5.7 压缩保护

`keepFirstSet` 在现有 `goal_set/goal_stopped` 基础上保护最新 `goal_paused` 与最新 `goal_resumed`：

- 三者都保持“永不压缩、永不进摘要输入”。
- cut、overflow、micro-prune 消费同一 keep-first 集合。
- 旧 goal 控制记录不无限保留；只保留当前目标窗口所需的控制锚点。

### 5.8 prune 原文回取

`session-provider` 调用 `computePrune` 时传当前真实 workspace：

- 附件位于工作区内：上下文给相对路径，`read_file` 可在既有边界内取回逐字原文。
- 附件位于工作区外或 workspace 未知：继续明确“模型侧读不到”，不递绝对路径，不放宽 `read_file`。
- prune 计算或写盘失败继续沿用现有“本轮跳过裁剪”的降级，不把失败伪装成已裁剪。

### 5.9 历史检索

`search_history` 全扫当前会话的完整来源视图：

- 保留 `query / max_results` 两个参数，不暴露 workspace、session 或 `max_events`。
- 结果条数与摘录长度继续有界。
- compaction 前的原始事实仍可检索。
- fork 继承来源继续返回真实 `EventRef`，不得把父事件伪装成当前会话物理行。
- 跨会话参数仍拒绝；来源读取失败返回可见错误，不回退到其他会话。

## 6. 数据流

### 6.1 跨轮成本闸

`goal_set` → `projectGoal` 取最后目标窗口 → `goalWindowSpend` 汇总主会话与 worker 成本 → `goalStopDecision` → `continue / pause / stop` → main 写既有 goal 控制事件或生成下一轮 reminder。

### 6.2 run 内漂移闸

provider 输出 → assistant 正文聚合 → 工具调用提交 → 漂移安全闸 → 命中则补配对 `tool_result` 并结束 run → main 写 `goal_paused/goal_stopped` → `goalNextTurn` 看到非活动目标后不再续跑。

### 6.3 压缩后恢复

append-only JSONL → replay → prune replacements → keep-first 控制记录 → 有效上下文；模型需要早期细节时调用 `search_history` → 当前会话来源视图 → 精确 `EventRef`。

## 7. 错误处理与兼容性

- 新成本字段缺省时，旧调用方必须得到保守解释，不能把未知当完整。
- 旧日志没有成本字段时按 `unknown` 处理；只有用户显式恢复下一轮、关闭美元闸或补齐价格后才继续。显式恢复后若成本仍未知，下一轮结束会再次暂停。
- 旧日志没有 `blockedBy` 的语义不变；新增 `goal-drift` 只用于新写入。
- 不改变 replay 字节、事件 id 与物理行号关系。
- 不改变 goal 的 done 优先权、轮次硬帽、无人值守拒续和用户取消语义。
- 不改变既有 hook、权限门和取消信号的相对顺序；漂移闸只作为更早的目标级拦截。

## 8. 测试设计

### 8.1 先红后绿

第一批先新增并运行以下失败证人，确认每条断言在旧实现上会红：

1. 非法 `maxUsd` 全部拒收且零 `goal_set`。
2. 混合未知/已知成本不再标成完整，并触发暂停。
3. 未标定上界低于上限可续跑但保留警告。
4. delta-only、message-only、双发去重、用户授权收窄、普通推进五类漂移样本。
5. 高置信漂移后工具执行次数为 0、恰好一条暂停、无第二次模型请求。
6. 无人值守漂移写终态停止；取消优先；暂停事件写失败仍不执行工具。
7. `goal_paused/goal_resumed` 跨压缩保留且不进入摘要。
8. prune 工作区内附件可逐字回取，区外仍无路径。
9. 513+ 事件中的首条旧事实可检索，fork 来源引用准确，跨会话参数拒绝。

### 8.2 端到端

使用真实 `handleAgentRun → JSONL → replay` 路径覆盖：

- 漂移暂停 → 用户恢复 → 下一轮。
- 未知成本暂停 → 显式恢复 → 再次暂停。
- 无人值守停止。
- 压缩后检索早期事实。
- 暂停/恢复控制记录在有效上下文中仍存在。

### 8.3 验证命令

- 定向 Vitest：`pnpm exec vitest run --config tests/vitest.config.ts --maxWorkers=2 <相关测试>`。
- 核心全量：`pnpm test:capped`。
- 类型检查：`node --import tsx scripts/typecheck.ts`。
- 跨层边界：`pnpm desktop-boundary-check`。
- 桌面套件：`pnpm --filter cairn-desktop test`。
- 文档门禁：`pnpm docs-check`。
- 交付前全门：`pnpm gates`。

测试计数必须带并发档位；未运行、跳过和失败分别报告。真实 provider 评测若未运行，只能记为未验证。

## 9. 实施切片

1. **红测与纯函数契约**：预算输入、成本完整性、漂移取料/分类、compaction 控制记录。
2. **goal 控制面**：解析拒收、成本状态、`pause` 判据、main 落流与恢复语义。
3. **loop 联锁**：工具调用前拦截、配对回执、取消/写失败优先级。
4. **上下文完整性**：prune workspace 接线、历史全扫、端到端回取。
5. **评测与门禁**：真实运行路径场景、相关套件、全量门禁与证据记录。

每个切片先保持现有测试绿，再由对应红测证明新行为。

## 10. 主要风险与缓解

| 风险 | 缓解 |
|---|---|
| 规则误暂停正常任务 | 只对 A/C 高置信动作硬停；用户授权抑制；模糊情况只提醒；补负样本 |
| delta/message 双计数 | 单一线料解析器，按回合去重，优先完整 message |
| 旧日志突然全部暂停 | 明确未知成本语义；`maxUsd=0` 保持原行为；暂停原因可操作 |
| 工具调用/回执不配对 | 保留 `tool_call`，必补 `tool_result`；取消竞态单测 |
| 暂停事件写失败后继续跑 | 工具拦截决定不可回滚；错误可见，异常收场补终态 |
| 历史全扫 CPU 上升 | 只扫当前会话已加载视图；结果和摘录仍有界；补长会话性能断言 |
| 区外附件路径泄漏 | 复用 `workspaceUsablePath`，不放宽 `read_file` |

## 11. 完成定义

第一批完成必须同时满足：

- 第 8 节所有红测转绿，并有旧实现失败证据。
- 端到端场景证明暂停、恢复、停止和压缩后检索均走真实事件路径。
- 不新增事件类型、存储面、IPC 通道或跨会话检索能力。
- 相关测试、核心全量、桌面套件、类型检查、边界与文档门禁通过；全门结果如实记录。
- 未运行的真实 provider 评测明确标为未验证，不用夹具读数替代。

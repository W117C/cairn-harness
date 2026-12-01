# 下一批核心收口 · 设计规格

状态：**待业主复核**。本规格只定下一批的行为契约、批次、验收与证据边界，不含实现代码。
日期：2026-11-24（Asia/Shanghai）。
证据基线：分支 `bot、UI、chat`，HEAD `d42514e3`，工作树干净。`STATE.md` 的 `rev` 仍指向 `d6637c9e`，不是本规格的代码基线。
目标：用 1–2 周完成三件核心收口——团队/IM 关键接线、桌面黄金路径、当前代码冻结提交的 HEAD 认证与证据重签。

## 0. 一句话

按四批纵切推进：**先把缺陷写成会红的测试，再修团队/IM 执行语义，再证明真实 DOM 到 core 的黄金路径，最后只对代码冻结提交做一次完整认证**。本批不做安装包、四通道真机、远程 worker、动态 Flow 或桌面视觉改版。

## 1. 现状证据与问题定义

### 1.1 成员起跑没有消费成员配置

`teamMemberStart` 从团队名单确认成员存在，但起跑请求只传全局 `settings.mode`，没有传成员的 `tier/model/thinking/workdir`。名单投影已经提供这些字段，见 `src/agent/team/members.ts#projectMembers`；消费缺口在 `apps/desktop/src/main/index.ts#teamMemberStart`。

后果：成员权限档位、模型、思考档位和工作目录在“档案里可配”与“执行时生效”之间断开。

### 1.2 群波次生产路径没有写回

`apps/desktop/src/main/team-wave.ts#runWave` 顺序启动成员会话，并在每次启动前重读群流；它本身不等待成员收束，也不把最终 assistant 写回群流。

现有测试 `apps/desktop/tests/team-wave.test.ts` 在假 `start` 回调里手工 push 了 `assistant_message`，因此“第二人看到第一人结论”目前只被夹具模拟，没有被生产行为证明。

### 1.3 IM 会话根注入恒为空

`apps/desktop/src/main/index.ts` 给 `DesktopImHostInput.sessionsRoot` 注入的是 `explicitSessionsRoot(undefined)`；而 `explicitSessionsRoot` 对 `undefined/null/""` 直接返回 `undefined`。于是 `apps/desktop/src/main/im-host.ts#routeInbound` 会稳定得到“没有可用的会话根”。

### 1.4 IM 回复边界过宽

`apps/desktop/src/main/im-host.ts#lastAssistantText` 读取整份会话并返回最后一条 assistant。路由没有记录本轮起点，因此在“本轮没有新 assistant”或“历史已有 assistant”时可能重发旧回复。

### 1.5 桌面冒烟绕过真实发送链

`apps/desktop/src/main/smoke-probe.ts` 直接执行 `window.agent.run(...)`，绕过 `apps/desktop/src/renderer/state/run-queue.ts` 和 Composer 的 DOM 发送路径。现有冒烟能证明 IPC/core 可跑，不能证明用户真实点击发送的链路。

## 2. 设计裁决

### 2.1 成员配置源

- 成员名单中的 `tier/model/thinking/workdir` 是执行事实源。
- 全局 `settings.mode` 只作权限上限，不覆盖成员档位。
- 成员不存在、字段非法或工作目录越界时 fail-closed。
- 密钥授权继续走现有串行注入/撤离机制；群波次不得绕过 `memberRunLock`。

### 2.2 群波次写回

- 每位成员收束后，只把最终一条 `assistant_message` 写回群共享流。
- 使用既有 `agent_id = "member:<id>"` 归属字段，不新增事件类型。
- 写回失败立即停止波次，错误可见；不删除用户日志，不静默跳过。
- 下一位成员必须重新从群流投影任务书，确保真实看到前一位结论。
- 群轮次已经推进、成员会话已经创建时，代码回滚不等于数据回滚；保留日志，人工续跑。

### 2.3 IM 根、并发与回复

- 缺省 workspace 必须解析到真实当前工作区，不能恒为 `undefined`。
- 同一连接按消息串行处理；溢出进入可见队列，不并发写同一会话。
- 已有会话优先使用连接绑定；新建会话使用连接自己的 workspace。
- 回信只取本轮 run 开始后新产生的 assistant 文本。
- 路由失败必须回到 IM 宿主并可见，不得静默吞掉。

### 2.4 桌面黄金路径

真 Electron 中必须从 Composer DOM 发起，完整经过：

`Composer → run-queue → preload IPC → KernelHost → handleAgentRun → runLoop → JSONL → UI 投影`

最低验收：

1. 新建会话。
2. 输入并点击发送。
3. 助手回复可见。
4. running 终态正确清除。
5. 重开会话后 JSONL 与 UI 一致。
6. 用户消息恰好一条。

取消、排队只做相邻断言，不扩成新子系统。

### 2.5 证据与认证身份

- renderer 定稿后重新 build，再重签四份密封证据。
- 冻结代码提交 C，在隔离 worktree 对 C 做 HEAD 认证。
- 认证后只允许提交证据/台账 E；E 只记录 C 的读数。
- 最终报告必须分别写出 C 与 E，不得把 E 冒充为已认证 HEAD。
- 全量 core 固定 `maxWorkers=2`，与 `scripts/head-cert.ts#CERT_MAX_WORKERS` 一致。

## 3. 四批执行计划

### B1：最小裁决落成红测

工期：0.5 天。

目标：先证明缺陷真实存在，不先改实现。

主要落点：

- `apps/desktop/tests/team-dispatch.test.ts`
- `apps/desktop/tests/team-wave.test.ts`
- 新增 `apps/desktop/tests/im-host.test.ts`
- `tests/im/host.test.ts`

必须覆盖：

- 成员 `tier/model/thinking/workdir` 进入 run 请求；全局 mode 只作上限。
- 生产群波次写回最终 assistant，不依赖假 `start` 手工 push。
- IM 会话根非空且归属正确。
- 同连接串行，溢出可见。
- 只取本轮新 assistant；没有新回复时不重发历史。
- 路由失败可见。

验收：定向 Vitest，`maxWorkers=2`。每条新缺陷必须看到对应断言变红。

完成定义：不是“测试绿”，而是“缺陷有会红的证人”。

### B2：团队与 IM 关键接线

工期：2–3 天。

目标：修通真实执行语义。

主要落点：

- `apps/desktop/src/main/index.ts`
- `apps/desktop/src/main/team-dispatch.ts`
- `apps/desktop/src/main/team-wave.ts`
- `apps/desktop/src/main/im-host.ts`
- `src/im/host.ts`

实现要求：

- 成员按名单配置起跑，权限不高于全局上限。
- 密钥注入继续串行，群波次复用同一串行闸。
- 每位成员收束后写回一条最终 assistant；下一位重新读群流。
- IM 使用正确会话根，同连接串行，新建会话绑定连接 workspace。
- IM 只回本轮新 assistant，失败可见。

验收：

- B1 定向测试转绿。
- `pnpm --filter cairn-desktop test`。
- 团队窗格建群并 @ 两人：第二人任务书真实包含第一人结论。
- 选一个已配置 IM 通道验证“入站 → 绑定会话 → Agent 运行 → 出站”。

完成定义：无全局档位泄漏、无密钥串台、群流每人恰有一条最终回答、IM 不串根、不重发旧回复、失败可见。

### B3：桌面黄金路径

工期：1–2 天。

目标：证明真实 UI 到 core 的链路，不只直调 IPC。

主要落点：

- 新增 `apps/desktop/scripts/golden-path-smoke.cjs`
- `apps/desktop/package.json`
- 必要时只对 Composer 做可测试性最小调整

实现要求：

- 从 Composer DOM 点击发送，经过 run-queue。
- 使用临时 userData/workspace，不碰真实数据。
- 不把既有 `smoke-probe.ts` 继续堆大；新增聚焦脚本。
- 不做视觉改版。

验收：

```sh
pnpm --filter cairn-desktop build
pnpm --filter cairn-desktop smoke
pnpm --filter cairn-desktop smoke:golden
```

完成定义：新建会话 → 发送 → 助手可见 → running 清除 → 重开回放一致；用户消息恰一条，JSONL 与 UI 同源。

### B4：renderer 证据重签与 HEAD 认证

工期：1–2 天。

目标：给代码冻结提交 C 一份可复算证据。

主要落点：

- `apps/desktop/tests/helpers/renderer-evidence.ts#EVIDENCE_LEDGER` 登记的四份 evidence JSON
- `STATE.md`
- `PROGRESS.md`
- HEAD 认证与变异输出

流程：

1. renderer 定稿后重新 build。
2. 四支密封探针串行运行，显式输出到 `/tmp`：
   - `scripts/cds-values-probe.cjs`
   - `scripts/ime-guard-smoke.cjs`
   - `scripts/queue-key-smoke.cjs`
   - `scripts/overlay-mutex-smoke.cjs`
3. 更新对应 evidence JSON，确保 renderer digest 与当前源一致。
4. 冻结代码提交 C。
5. 在隔离 worktree 对 C 做 HEAD 认证。
6. 认证后只提交证据/台账 E，并明确 E 不被冒充为认证对象。

验收：

- `pnpm gates`
- `pnpm head-cert-check`
- `pnpm mutate-verify`
- `npx tsx scripts/verify-all.ts`

完成定义：

- 根门 40/40。
- 认证门 26/26。
- core 实数带 `maxWorkers=2`。
- 变异 `N/N` 且 0 存活。
- `verify-all=pass`。
- 四份证据匹配当前 renderer。
- 未证/跳过逐项披露。

## 4. 排期与并行

- 单人：7–10 个工作日。
- 双人：5–7 天。
- B1 后 B2/B3 可并行，但 run 链只设一个集成负责人。
- B4 必须独占窗口；四支探针串行，core 始终 `maxWorkers=2`。
- 时间超支时先保 B1/B2/B4；IM 真机只保留一个已配置通道。

## 5. 风险与回滚

| 风险 | 控制 | 回滚点 |
|---|---|---|
| 群波次部分完成 | 保留用户日志，写回失败立即停 | 只回滚 B2 代码提交，人工续跑 |
| 事件形状影响投影/压缩 | 不新增事件类型，只用既有 `agent_id` | 回滚 B2，核心/桌面全套回归 |
| IM 写错工作区 | 显式 workspace 优先，归属歧义拒绝 | 回滚宿主注入层 |
| renderer 证据过期 | 以 renderer digest 判断 | 重跑四支探针，不手改摘要 |
| 认证假绿或超时 | 隔离 worktree、独占窗口、真实退出码 | 单独复跑红门，不弱化判据 |
| 范围膨胀 | 固定不做清单，超范围另立批次 | 保留本批已完成提交，另开规格 |

## 6. 最终交付

1. B1 红测证据：每项缺陷先红。
2. B2 团队/IM 接线修复与定向回归。
3. B3 真实 DOM 黄金路径冒烟脚本。
4. B4 四份 renderer 证据重签。
5. 代码冻结提交 C 的 HEAD 认证、全门与变异读数。
6. 证据/台账提交 E，以及明确区分 C/E 的最终报告。
7. `STATE.md` 与 `PROGRESS.md` 按现有文档层规则更新。

## 7. 不做与约束

- 不做 macOS 安装包与安装后冒烟。
- 不做四通道逐条 IM 真机。
- 不做远程 worker、动态 Flow、更高并发。
- 不做桌面视觉改版；B3 只允许可测试性最小调整。
- 不新增事件类型。
- 不修改冻结判卷，不弱化断言，不降低验证要求。
- 不在 `outputs/` 放 TS 源码副本。
- 不在认证后继续改代码；否则认证对象失效，必须重新认证。

## 8. 实施前检查

- 确认工作树干净，记录起跑 HEAD。
- 确认本批只有一个 run 链集成负责人。
- 确认至少一个 IM 通道已配置，用于 B2 的真实验收。
- 确认 B4 有独占时间窗口，不与其他判卷并发。
- 确认任何 renderer 改动都会触发四份证据重签。

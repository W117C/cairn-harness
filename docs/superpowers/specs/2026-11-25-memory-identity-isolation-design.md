# 记忆身份与隔离闭环设计

- 日期：2026-11-25（Asia/Shanghai）
- 状态：设计已认可，待写实施计划
- 证据基线：`b158425f1ece35a5047ab2a53f0d12233778ebe9`
- 批次目标：成员私有记忆在真实运行中按可信身份隔离；成员移除后失权；同名恢复不继承旧记忆。

## 1. 目标

本批只解决一件事：**谁在运行，决定谁能读、写哪一代成员记忆。**

具体结果：

1. hybrid 与 lexical 召回共用同一套作用域过滤，未授权内容不读盘、不 embedding、不注入。
2. 成员会话的 `member` 归属从会话日志进入运行期，成为可信记忆主体。
3. 主会话、worker、`remember`、自动沉淀和巩固消费同一主体。
4. 成员移除立即阻止后续记忆读取与写入；同名恢复使用新世代。
5. 现有无世代字段的成员继续使用 legacy 目录，不做批量迁移。

## 2. 现状证据

- `src/agent/memory/semantic.ts` 的 hybrid 分支没有应用 `opts.scopes`，全部候选仍会进入 embedding 和排序。
- `src/agent/memory/inject.ts` 只对索引和 recall 做层过滤，未授权层的固定段仍可能被读取。
- `apps/desktop/src/main/team-dispatch.ts` 只把成员归属写进 `session_meta_update.patch.member`，run 请求没有携带该身份。
- `src/agent/session-provider.ts` 主会话固定使用 `scopesForAgent(undefined)`，成员会话不会读取自己的私有记忆。
- `src/agent/team/members.ts` 的移除只写墓碑，旧 `members/<id>` 目录保留；没有世代字段。
- `src/agent/memory/distill.ts` 的自动沉淀和巩固只覆盖 project/global。
- `apps/desktop/src/main/memory-panel.ts` 排除了 `MEMORY_INDEX.md`，但真实索引是 `MEMORY.md`，导致主题数多一。

现有 23 条 memory-scope/hybrid/team-identity/remember-member-scope 测试全部通过，但没有覆盖上述缺口；本批必须补行为判据，不能以现有绿灯代替证据。

## 3. 非目标

- 不优化检索排序、同义改写、命中率或真实 provider 质量。
- 不做封存记忆的浏览、导出、彻底删除 UI。
- 不新增事件种类、IPC 通道或模型可见工具参数。
- 不把成员身份放进 `RunRequest`，不允许渲染层或模型自报成员身份。
- 不批量迁移 legacy 记忆目录。
- 不重新解释成员档案现有 `memoryScope` 字段；本批它仍是面板分类读数，不作为授权或默认写入作用域。
- 不声称已经撤销上一轮 provider 请求中注入的内容。

## 4. 核心概念与不变量

### 4.1 MemoryPrincipal

核心定义可信记忆主体：

- `anonymous`：可读 project/team；
- `member`：带 `memberId` 与 `memoryGeneration`，可读 project/team/member。

主体还带来源标记，区分会话主体与 worker 主体，防止跨入口复用。会话入口只接受 `source=session`，worker 入口只接受 `source=worker`；宿主权威返回的来源不符时按 `invalid_principal` 拒绝。

### 4.2 不变量

1. 身份真源是团队事件日志与有效会话元数据，不是模型参数。
2. 作用域策略只有一份；hybrid 不得绕过 lexical 的过滤。
3. 未授权层不读索引、不读正文、不送 embedding。
4. 成员目录只能由 `memberId + memoryGeneration` 解析。
5. 身份失效不降级成匿名主体。
6. 成员移除/恢复与成员记忆写入按成员串行。
7. 旧世代数据保留但运行期不可达。
8. 错误不回显私有正文、完整记忆路径或凭据。

## 5. 架构与所有权

### 5.1 核心纯策略层

`src/agent/memory/` 拥有：

- `MemoryPrincipal` 类型；
- 作用域判定；
- 成员目录解析；
- 身份错误类型；
- 检索过滤；
- 按成员生命周期锁。

核心不读取团队日志，不 import Electron 或桌面模块。

### 5.2 桌面主进程身份解析层

桌面主进程拥有团队日志路径和会话日志路径，负责：

- 读取有效 `member` 补丁；
- 读取团队名单；
- 验证成员仍活跃；
- 取得当前 `memoryGeneration`；
- 生成 `MemoryPrincipal`；
- 提供主体复核与成员锁回调。

解析结果通过内部 `RunOverrides` 注入 `runAgent`，不进入 IPC 请求。

### 5.3 运行消费层

以下消费方必须使用同一主体：

- 主会话 `session-provider`；
- worker system prompt；
- `remember` 工具上下文；
- 会话结束沉淀；
- 当前成员世代的巩固。

`agent_id` 仍用于事件归因，但不再单独作为成员记忆授权真源。

### 5.4 存储层

`store.ts` 是唯一解析记忆目录的地方。成员写路径必须验证 id 与 generation，拒绝路径穿越和符号链接逃逸。读取使用 `O_NOFOLLOW`，原子写在临时文件创建前与 rename 前再次校验 canonical 目录；普通 IO 错误在进入模型/事件面前去掉私有世代路径。

Node 没有 `openat` 式目录句柄相对 IO。上述校验覆盖静态祖先符号链接与 Cairn 自身生命周期锁内的重排；防范另一个本地进程并发替换祖先目录仍以“本地文件系统可信、无敌对并发写入”为边界，不声称提供跨进程文件系统竞态免疫。

## 6. 身份解析与 run 数据流

1. run 启动时读取会话有效元数据；`session_rewind` 后的补丁以有效投影为准。
2. 若会话有 `member`（包括空串或其它非法值）：
   - 成员 id 非法：拒绝；
   - 团队日志不可读：拒绝；
   - 成员不存在或 `removed=1`：拒绝；
   - 没有可信主体 override：拒绝，不降级匿名。
3. 桌面主进程解析出成员主体，连同复核/锁回调传入 `runAgent`。
4. `runAgent` 在第一次 provider 请求前冻结本 run 主体。
5. 每次记忆读取或写入前复核主体；外部等待返回后、产生副作用前再次复核。
6. worker 由可信编排入口取得成员主体；模型只能选择已存在的成员，不能声明世代。崩溃重派从原 `agent_spawned.agent_id` 恢复成员归属，并走宿主内部通道，不把 member 重新暴露成模型可见参数。
7. 恢复时的父权限与中断 worker 扫描只读取应用 `session_rewind` 后的有效历史；被回退丢弃的权限留痕和 spawn 不得重新参与授权。
7. 每个模型传输边界都复核主体，包括主请求、worker 请求、同步/预测压缩摘要、prompt 钩子与手动压缩；复核失败时不得发出包含会话历史的请求。
8. prompt 钩子使用按主体与生命周期权威构造的不可变视图；手动压缩与 worker 不得复用未经目标主体复核的共享模型绑定。身份错误不得被 hook 引擎降级成普通非阻塞错误。
9. 模型可见的 `spawn_agent.member` 只要出现就必须是合法成员 id；空串、非字符串或非法值不得降级成匿名 worker。

匿名会话没有 `member` 补丁，继续使用 anonymous 主体。CLI、定时任务和临时日志默认匿名。

## 7. 成员世代与目录

### 7.1 档案字段

在现有成员补丁中增加内部字段：

```text
member.<id>.memoryGeneration
```

规则：

- 新成员：主进程生成随机 UUID；
- 普通编辑：保持不变；
- 移除：只写 `removed=1`，世代不变；
- 显式恢复：写 `removed=0`，同时生成新 UUID；
- 渲染层和模型不能传该字段。

成员 id 在档案层保持大小写敏感，但文件系统目录未必如此。生命周期写入拒绝与任何历史档案（含已移除档案）或磁盘上既有成员目录仅大小写不同的新 id；权威解析同时核对团队记录与现有成员目录，发现既有大小写冲突时 fail closed；成员生命周期锁使用 ASCII 小写归一键，避免 `Foo` 与 `foo` 并发穿过同一目录命名空间。

`TeamMemberInput` 增加可信的 `restore` 动作；本批不提供恢复 UI。恢复操作走既有 `teamMemberSave` 通道，不新增 IPC 通道。

### 7.2 目录形状

```text
<memory-home>/members/<id>/                              # legacy
<memory-home>/members/<id>/generations/<generation>/      # 新世代
```

- 老成员没有 `memoryGeneration`：解析为 `legacy`，继续使用原目录。
- 新成员：直接写世代目录。
- 同名恢复：使用新目录，旧目录保留但运行期不可达。
- `legacy` 与 UUID 都只能由存储层生成或校验，调用方不能拼任意路径。

### 7.3 迁移

不做批量迁移。首次实现后：

- 已有成员零操作继续可用；
- 新成员自动使用世代目录；
- 恢复成员自动产生新世代；
- 旧世代不参与检索、注入、沉淀或巩固。

## 8. 检索隔离

### 8.1 前置过滤

`buildMemoryInjection` 改为消费 `MemoryPrincipal`。生产调用不再单独传 `scopes` 与 `memberId`。

对每一层先判允许，再决定是否：

- 读索引；
- 读强度账；
- 读正文；
- 送 embedding；
- 注入固定段或 recall。

未授权层必须零读取，不能只在最终结果中过滤。

### 8.2 hybrid

`selectRecallHybrid` 在入口处过滤候选，然后使用同一份可见集合完成：

- lexical scoring；
- semantic text 构造；
- embedding 请求；
- 排序与 top-k。

embedding 失败只回退到同一可见集合的 lexical 结果。

### 8.3 撤销复核

embedding 是外部等待。返回后、构造注入文本前再次复核主体；失效则丢弃整批候选并抛出身份错误。

`buildMemoryInjectionSafe` 必须重新抛出身份错误，不能折成普通“记忆不可用”文本。

## 9. 写入、沉淀与巩固

### 9.1 remember

`scope=member` 必须同时满足：

- 上下文有可信成员主体；
- 主体来源允许该写入入口；
- 锁内复核成员仍活跃；
- 当前世代与档案一致；
- 目标目录由存储层从主体解析。

项目层和全局层保持既有审批语义。成员层是当前成员私有写入，自动沉淀按 project 同级免批处理，但仍有完整 tool_call/tool_result 审计。模型可见的 `remember.scope` 枚举包含 `member`，与动态沉淀指令一致；匿名或撤销主体仍由运行时拒绝。所有 `remember` 写分支（含 project/global 与根三文件）在写盘前复核当前主体，不能借共享作用域绕过撤销；成员主体的共享写与成员移除/恢复共用生命周期锁，复核通过到写盘完成之间移除不得插入。

### 9.2 自动沉淀

`runSessionEndDistill` 接收主体绑定上下文：

- anonymous 只能写 project/global；
- member 可写 project/global/member；
- 沉淀指令按主体动态说明可用 scope；
- 全局层合并审批保持不变；
- 确定性教训逐条写盘：成员主体每一条都在生命周期锁内复核后写入；撤销错误立即向上传播，不得作为普通 IO 失败继续下一条；
- 主体撤销后停止后续沉淀写入和模型调用。

### 9.3 强度落账

RECALL 命中待落账记录必须携带成员主体与世代，不能只保存目录。flush 时：

- 成员条目先取得生命周期锁并复核主体；
- 已移除或世代失效的命中直接丢弃；
- 复核通过后才写当前世代强度账；
- project/global 命中保持现有行为。

这避免“读取时授权、延迟落账时已撤销”的旁路。

### 9.4 巩固

会话结束对以下目录运行巩固：

- project；
- global/team；
- 成员主体的当前世代。

旧世代、已移除成员、其他成员目录不参与。查重条子可以标明成员私有层，但只能引导写当前成员可写作用域。成员主体触发的 project/global 共享层巩固也与成员移除/恢复共用生命周期锁，锁内复核后完成整段巩固，移除不得插入读取与强度账写入之间。

## 10. 失败、撤销与并发

### 10.1 身份错误

- `member_missing`：成员不存在；
- `member_removed`：成员已移除；
- `generation_mismatch`：世代不一致；
- `invalid_principal`：主体无效或来源不受信。

这些错误与普通记忆 IO 降级分开。

### 10.2 成员生命周期锁

新增按成员 id 的进程内串行锁，键为规范化 memory home + member id。该锁覆盖 Electron 单实例主进程内的团队档案写与成员记忆写；CLI/headless 没有成员主体，不能并发写成员层。若未来允许多进程成员写入，必须升级为文件锁，不能默默沿用进程内锁。

以下操作共用该锁：

- 新成员创建；
- 成员移除；
- 同名恢复；
- 成员记忆 append/replace；
- 成员主体触发的确定性教训逐条写入；
- 成员主体触发的 project/global 共享层巩固；
- 成员记忆注入的落盘读取阶段；
- 成员强度命中落账；
- 成员当前世代巩固。

embedding 网络等待不持锁；读取完成后释放锁，返回注入结果前再次复核主体。合法顺序只有：

1. 写入先完成，移除随后封存；
2. 移除先完成，写入被拒。

不存在“检查通过后移除插入，再写盘”的第三种顺序。

### 10.3 撤销边界

- 下一次记忆读取或写入边界立即拒绝；
- 身份失效阻止下一次 provider 请求；
- 已进入上一轮请求的内容无法即时收回，只能停止后续轮次；
- 匿名 project/team 会话不受成员撤销影响。

## 11. 记忆面板

- 使用 `store.ts` 的 `MEMORY_INDEX` 与 `MEMORY_STATS_FILE`，不再手写索引名。
- 主题数只统计 `.md` 主题，排除索引与强度账。
- 活跃成员只统计当前世代；legacy 成员统计原目录。
- 旧世代不计入活跃成员读数。
- 本批不展示封存记忆内容；移除提示必须说明记忆保留但不可继承。

## 12. 验收矩阵

| 能力 | 必须成立的断言 |
|---|---|
| hybrid 隔离 | 未授权候选不读正文、不送 embedding、不注入 |
| lexical 隔离 | 空允许集返回空；未授权层零读取 |
| 固定段隔离 | 未授权 project/team 层不读 ARCHITECTURE、DECISIONS、lessons 或索引 |
| 成员会话读取 | `member=m1` 读当前世代；匿名主会话与匿名 worker 读不到 |
| 成员会话写入 | 只写主体对应成员与世代；伪造 metadata/agentId 无效 |
| 自动沉淀 | 成员主体可写成员层；匿名不可写；撤销后零写入 |
| 巩固 | 当前世代参与；旧世代、已移除成员、其他成员不参与 |
| 延迟强度落账 | 撤销后的待落账命中被丢弃，不写旧世代 |
| 移除 | 下一次 run 在 provider 调用前失败；运行中下一次记忆边界终止 |
| 竞态 | lock 测试证明 remove 与 member read/write 只有合法先后顺序 |
| 同名恢复 | 新世代为空，旧文件保留且不可达 |
| legacy | 老成员继续使用原目录，无需迁移 |
| 回退 | rewind 撤销归属后按新有效身份解析 |
| 不可伪造 | `RunRequest.member` 不产生权限；模型不能指定世代 |
| 错误不被吞 | 身份撤销错误穿过 safe wrapper |
| embedding 后撤销 | 复核失败后整批丢弃 |
| 面板计数 | 排除 `MEMORY.md` 与 `memory-stats.json`，只计当前世代 |

## 13. 测试与验证

### 13.1 必写回归

- 纯策略：主体、作用域、世代目录、错误分型；
- 检索：hybrid/lexical/固定段零读取，fake embedder 收不到私有文本；
- 真实 run：`teamMemberStart → JSONL → runAgent → provider wire`；
- 真实文件：成员写入 → 移除 → 同名恢复 → 新世代为空；
- 并发：确定性 lock 门控；
- 撤销：运行中移除后没有下一次 provider 请求；
- legacy：现有目录逐字可读、可追加；
- 面板：真实 `MEMORY.md` 存在时主题数正确。

### 13.2 变异锚点

至少覆盖：

- hybrid 移除前置过滤；
- inject 先读后过滤；
- 成员目录忽略 generation；
- 身份错误被 safe wrapper 吞掉；
- embedding 后不复核；
- 成员写入绕过 lifecycle lock；
- 延迟强度落账绕过撤销复核；
- 恢复复用旧 generation；
- 面板重新把索引计为主题。

### 13.3 验证顺序

1. memory/team/identity 聚焦测试，`--maxWorkers=2`；
2. 桌面 team-dispatch、memory-panel、settings 聚焦测试；
3. `node --import tsx scripts/typecheck.ts`；
4. `pnpm desktop-boundary-check`；
5. `pnpm docs-check`；
6. `pnpm test:capped`，计数注明并发度；
7. 定向变异验证；
8. 全量门禁与 HEAD 认证单独报告。

聚焦测试通过不等于全量门禁通过；未运行项必须标为未验证。

## 14. 风险与回滚

- **风险：legacy 与新世代并存导致双读。** 目录解析只选一个世代，不做合并读取。
- **风险：成员撤销插入 embedding 等待。** 返回后复核并丢弃整批结果。
- **风险：移除与写入竞态。** 共用成员生命周期锁。
- **风险：核心反向依赖桌面。** 核心只定义策略与回调接口，桌面负责日志解析。
- **风险：旧数据不可见。** 本批明确封存但不删除；完整生命周期批次负责浏览、导出和彻底删除。
- **回滚：** 新成员世代目录不被旧版本识别；回滚前必须保留 legacy 读取兼容，或先完成数据导出。代码回滚不能以删除新世代文件为代价。

## 15. 已锁定决策

1. 首要验收是身份与隔离闭环。
2. 采用可信 MemoryPrincipal，不采用调用点补丁方案。
3. 成员世代写入既有补丁通道，不新增事件种类。
4. 新目录按世代隔离，legacy 不迁移。
5. 移除不自动删除记忆，同名恢复不继承旧记忆。
6. 身份失效 fail-closed，不降级匿名。
7. 检索质量与完整生命周期 UI 留到后续独立批次。

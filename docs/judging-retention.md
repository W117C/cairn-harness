# 判卷保留与退役清单

> 日期：2026-11-08（Asia/Shanghai）
> 基线：`product/public-candidate-20261108`（集成 tip `f6bece63` / 文档 tip `bcfff3f2`）
> 对应：[产品化执行清单](superpowers/plans/2026-11-08-productization.md) 清单「一、判卷保留与退役清单」

## 0. 结论

1. **判卷能力要留，判卷台账不必公开。** 产品契约相关的行为判卷是 Cairn「可重放 / 可审计 / fail-closed」的证明，应留在公开仓库并在每次 PR 跑；`docs-check`、`repo-hygiene-check`、`evidence-typecheck-check` 这类「判卷的判卷」只保护内部流程，应随 `PROGRESS.md`、`outputs/`、`archive/` 一起迁到私有审计仓。
2. **全量 40 道门不是同一档。** 建议分三层：L1 每次 PR 31 道（其中 `provider:check` 无 key 时只记「未证」）；L2 发布前 / 夜跑 6 道（`head-cert-check`、`mutate-verify`、`mutate-needles-check`、`bench-judge-spec-check`、`gym-check`、`head-import-check`）；L3 私有审计 3 道（`docs-check`、`repo-hygiene-check`、`evidence-typecheck-check`）。
3. **当前公开树的判卷占比是主问题。** 候选分支 8,594 个文件 / 310.4 MiB，其中 `outputs/` 5,425 个文件 / 228.4 MiB，按字节占 **73.6%**；`PROGRESS.md` 单文件 4.2 MiB。它们不是产品，是内部证据面。

## 1. 口径

- **判卷（judging）** 在本仓有三层含义，本清单把它们拆开：
  - **产品行为判卷**：测试产品的行为契约（工具、权限、沙箱、会话、回放、桌面）。
  - **发布验收判卷**：在干净 HEAD 上认证整棵树、跑变异测试与打包冒烟。
  - **历史审计判卷**：核对 `PROGRESS.md` 页号、`outputs/` 证据、`archive/` 引用。这一层只服务仓库自己的审计链。
- **消费者** 指实际运行这道门的主体：`CI`（GitHub Actions 每次 push/PR）、`本地`（贡献者/维护者手动）、`发布`（发布前收口）、`私有审计`（内部仓库/内部流程）。
- **成本** 只写有出处的读数；没有同口径实测的一律写「未测」，不用感觉补数。

## 2. 分层定义

| 层级 | 何时跑 | 目标 | 代价 |
|---|---|---|---|
| **L1 每次 PR** | 每次 push / pull_request / 本地提交前 | 产品契约不回归；公开贡献者能在一台普通机器上跑完 | 分钟级 |
| **L2 发布前 / 夜跑** | 发布候选、合并前、定时任务 | 证明「这一棵干净树」通过全量认证；变异测试证明断言有分辨力 | 十分钟到半小时 |
| **L3 私有审计** | 内部仓库、按需 | 维护 `PROGRESS.md` 台账、`outputs/` 证据、仓库体量等内部流程 | 不进入公开 CI |

## 3. 逐门决策表（GATES 全 40 道）

| 命令 | 保护的行为 | 依赖（网络/凭据/历史/证据） | 成本证据 | 拟运行层级 | 处置 | 退役条件 | 现役消费者 |
|---|---|---|---|---|---|---|---|
| `typecheck` | TypeScript 类型契约（src、scripts、tests、apps） | 无外部依赖 | 8.3s（2026-11-02 现读） | L1 每次 PR | 保留 | — | CI 已跑 |
| `test` | 核心行为契约：670 个测试文件 / 7,977 条 | 无网络；README/CLI 部分用例读文件 | 未测（现读只有条数，无同口径耗时） | L1 每次 PR | 保留 | — | CI 已跑 |
| `e2e` | CLI 端到端：真进程、真事件流 | 无网络 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `sandbox:check` | macOS Seatbelt 沙箱：写收敛、敏感目录拒读、默认断网 | 仅 macOS | 未测 | L1 每次 PR（macOS runner） | 保留 | — | CI 已跑 |
| `fork-check` | 会话分叉：前缀逐字一致、原会话字节不变 | 无 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `gate-check` | 写禁 / clarify / propose_plan / verify 全链 | 有 key 时加跑暗卷，无 key 跳过 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `docs-check` | 文档分层预算、PROGRESS 页号与提交引用（内部流程） | PROGRESS.md / STATE.md / archive/ / outputs/ / git 历史 | 未测 | L3 私有审计 | 退役公开面 | 公开仓库不再携带台账与证据后退役 | CI 现跑（25 道之一） |
| `autonomy-check` | 权限四档、规则库、审批记忆 | 有 key 时暗卷 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `compaction-check` | 压缩/裁剪三闸与降级链 | 有 key 时暗卷 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `tools-check` | 工具面与执行白名单、只读档工具集合 | git 清单 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `map-check` | 符号地图：预算、缓存、截断 | git 清单 | 53.0s（历史读数，2026-09-30） | L1 每次 PR | 保留 | — | CI 已跑 |
| `prune-check` | 工具结果修剪与附件回读 | 无 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `provider:check` | 真实 provider 流式连通与工具调用 | 网络 + CAIRN_API_KEY；无 key 记 UNVERIFIED | 未测 | L1（无 key 显式标未证） | 保留 | — | CI 现跑（无 key 时未证） |
| `memory-check` | 记忆两层布局、注入预算、生命周期 | 无网络 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `plugins-check` | 插件 / skill / hook / MCP 全链 | 本机子进程；无外网 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `security-check` | 变更集密钥脱敏与仿冒标签 | git 清单 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `gym-check` | 评测靶场自身：清单、冻结、回放确定性 | 无网络；读 fixtures | 未测 | L2 发布/夜跑 | 保留但降层 | 公开评测集稳定后改为按需运行 | CI 现跑（25 道之一） |
| `routing-check` | 路由 / bandit / 级联升档 | 有 key 时暗卷 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `supervisor-check` | 编排 supervisor 封闭性与有界性 | git 清单 | 8.0s（历史读数） | L1 每次 PR | 保留 | — | CI 已跑 |
| `model-surface-check` | 每轮固定成本：系统提示 + 工具规格总预算 | 只读源码常量 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `prefix-churn-check` | 提示词前缀单调性 / 缓存抖动 | 只读源码；历史读数在 outputs/ | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `prompt-surface-check` | 模型可见文本里的工具名可达性 | 无 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `replay-determinism-check` | 同输入同输出（身份字段不带时钟） | 无 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `no-progress-check` | 停滞检测的双向精度（该报/不该报） | 无 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `cost-per-progress-check` | 成本 ÷ 前进的可信度 | 无 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `head-import-check` | HEAD 导入面与门表一致性（发布前） | git 历史 | 1180ms（历史读数） | L2 发布前 | 保留但降层 | 公开仓库去掉历史台账后改为 release 专用 | CI 现跑（25 道之一） |
| `web-fetch-check` | web_fetch SSRF 边界与逐跳拒绝 | loopback，无外网 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `repo-hygiene-check` | 仓库体量、单文件行数、删除形状（内部流程） | git 清单 + outputs/ 占比 | 未测 | L3 私有审计 | 退役公开面 | 公开仓库不再以 outputs 占比作门时退役 | CI 现跑（25 道之一） |
| `head-cert-check` | 干净 HEAD 全量认证：切树→依赖→typecheck→全量测试→门面 | git 历史 + 全量依赖 | 116.0–123.7s（历史两读） | L2 发布前 | 保留但降层 | — | 不进每次 CI |
| `mutate-verify` | 变异测试全表：断言有没有分辨力 | git 工作树 + 全表锚点 | 1085.3s–1930.2s（历史两读） | L2 发布前/夜跑 | 保留但降层 | — | 不进每次 CI |
| `mutate-needles-check` | 变异锚点体检：针脚是否还在源文件里 | git 清单 | 9.8s（历史读数） | L2 发布前 | 保留但降层 | — | CI 现跑（25 道之一） |
| `evidence-typecheck-check` | outputs/ 证据面 TypeScript 编译水位 | outputs/ + tsconfig.evidence.json | 2.6s（历史读数） | L3 私有审计 | 退役公开面 | 公开仓库不再携带 outputs/ 后退役 | CI 现跑（25 道之一） |
| `bench-judge-spec-check` | bench 判分规格：任务、判据、结果口径 | fixtures/bench + 历史读数 | 未测 | L2 评测/夜跑 | 保留但降层 | — | 不进每次 CI |
| `renderer-layer-check` | 渲染层四层依赖纪律 | 无 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `event-semantics-check` | 事件语义：新事件型、脱敏桶、日志结构 | 无 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `session-semantics-check` | 会话语义：游标、指针分叉、提交幂等 | 无 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `session-search-check` | 会话全文检索三态 | 无 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `motion-policy-check` | 桌面动效纪律（时长令牌、减少动效） | 无 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `desktop-boundary-check` | core ↔ desktop 单向依赖 | 无 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |
| `desktop-test` | 桌面行为契约：336 个测试文件 / 2,298 条（集成 tip 现读） | 无网络；Electron 真窗口部分用例 | 未测 | L1 每次 PR | 保留 | — | CI 已跑 |

### 3.1 汇总

- **L1（31 道）**：typecheck、test、e2e、sandbox:check、fork-check、gate-check、autonomy-check、compaction-check、tools-check、map-check、prune-check、provider:check、memory-check、plugins-check、security-check、routing-check、supervisor-check、model-surface-check、prefix-churn-check、prompt-surface-check、replay-determinism-check、no-progress-check、cost-per-progress-check、web-fetch-check、renderer-layer-check、event-semantics-check、session-semantics-check、session-search-check、motion-policy-check、desktop-boundary-check、desktop-test。其中 `provider:check` 无 key 时只记「未证」，不写成通过。
- **L2（6 道）**：gym-check、head-import-check、head-cert-check、mutate-verify、mutate-needles-check、bench-judge-spec-check。
- **L3（3 道）**：docs-check、repo-hygiene-check、evidence-typecheck-check。

## 4. 测试套件

| 套件 | 现读规模 | 依赖 | 建议 |
|---|---|---|---|
| 核心 `tests/` | 670 个文件；集成 tip `f6bece63` 现读 **7,977/7,977 全绿** | 多数纯函数/假 provider；少数读 `outputs/`、`PROGRESS.md` | **保留主体**；把约 20 个「判卷的判卷」测试随 L3 迁出 |
| 桌面 `apps/desktop/tests/` | 336 个文件；集成 tip 现读 **332 文件 / 2,298 条全绿** | 部分真 Electron / 子进程 | **全部保留**；这是桌面产品契约的唯一证据 |
| 评测 `fixtures/bench` + `scripts/bench-*` | 任务集与判分规格 | 真模型/凭据 | 保留为**可选能力**，不放进每次 PR |
| 历史审计测试 | `docs-check`、`page-citation`、`page-claim`、`status-readings-dated`、`repo-hygiene`、`evidence-typecheck`、`head-cert-*`、`mutate-*` 等约 20 个文件 | `PROGRESS.md` / `outputs/` / `archive/` | **迁出公开仓库**（随 L3） |

判卷条数不写死在本文：事实源是 `pnpm facts` 与套件自己的输出。本文引用的两个数是 2026-11-08 集成 tip 的认证读数，换提交后应重跑再引用。

### 4.1 D-9 / D-11 的输入与消费者

| 判据 | 输入 | 消费者 | 性质 |
|---|---|---|---|
| `docs-check` D-9（读数回查） | `PROGRESS.md` 的凭证页 + 该页点名的 `outputs/<dir>/` 原文 | `docs-check` → CI 认证面 25 道之一 | **历史审计**：证明「我们当年写的读数有原文」，不是产品行为 |
| `docs-check` D-11（证人回查） | `PROGRESS.md` 台账点名的 dated 工件（日志/报告）+ HEAD 文件清单 | 同上 | **历史审计**：证明「台账引用的证人还在」，不是产品行为 |
| `docs-check` D-5（提交可达） | `PROGRESS.md` 引用的 445 个提交 sha + git 历史 | CI 必须 `fetch-depth: 0` 才能通过 | **历史审计**：公开仓库去掉台账后自然退役 |

这三条是「`PROGRESS.md` / `outputs/` / `archive/` 与 CI 强耦合」的具体位置；迁出 L3 时必须连同 `docs-check` 与上述输入一起迁，而不是只从 `GATES` 里删一个名字。

## 5. 重复执行与成本

- **重复 1：** `.github/workflows/verify.yml` 里 `pnpm test:capped` 与 `GATES` 的 `test` 是同一套核心判卷（只是执行器不同）；CI 不应再经 `pnpm gates` 跑一次 `test`。现 workflow 的 cert face 已排除 `test`/`typecheck`/`head-cert-check`/`mutate-verify`，这一点保持。
- **重复 2：** `head-cert-check` 内部会再跑一遍全量核心判卷（约 86.7s 历史读数）；它是发布档的独立取证，不要求与 PR 档共用缓存，但同一提交上不要重复手工跑两次。
- **重门成本（有出处的历史读数，只作量级）：** `mutate-verify` 1,085.3s–1,930.2s；`head-cert-check` 116.0–123.7s；`typecheck` 8.3s。其余写「未测」，不拿别的门单价顶。
- **CI 现状：** `macos-latest`、30 分钟超时、`fetch-depth: 0`（约 128 MB 历史）只为喂 `docs-check` 的 D-5 与 `mutate-needles-check` 的历史引用。公开仓库一旦退役 L3，这两项都能去掉，CI 会明显变快、变便宜。

## 6. 执行顺序（建议）

1. **先做证据分级，不动代码。** 用 `outputs/` 的 `inventory.jsonl` 标出「被现行判卷读取」的文件（3,701 条留仓 / 1,892 条待隐私审阅），确认公开树最小必需集。
2. **把 L3 三项与对应脚本/测试一起迁到私有审计仓。** 判据与被测实现必须同笔走，不能只删脚本留下悬空测试。
3. **再切 CI：** PR 只跑 L1；L2 放 `workflow_dispatch` 或 `schedule`（夜跑）；L3 不进公开 CI。
4. **最后删 `outputs/` / `PROGRESS.md` / `archive/`。** 删除前确认归档可恢复、隐私审阅逐条完成；历史重写另案讨论（当前公开历史已经包含它们，单纯删 HEAD 不会消除克隆体积）。

## 7. 不做的事

- 不因为「公开仓库要干净」而删掉有效断言或降低验证要求。
- 不把「未测」写成「通过」。
- 不在没有隐私审阅与恢复凭证的情况下整片删除 `outputs/`、`archive/` 或 `rescue` 分支。
- 不把 L3 的内部文档（`PROGRESS.md`、`STATE.md`、`docs/superpowers/`）当作产品文档发布。

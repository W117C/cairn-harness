# 记忆身份与隔离闭环 — Task 11 交付报告

- 基线：`b158425f1ece35a5047ab2a53f0d12233778ebe9`
- 最终测量提交：`5e9c11295f6ffcf859ec70947030fe28dbe2e0c7`
- 范围：记忆身份与隔离闭环；不代表记忆、上下文压缩、目标执行、工具层的总优化目标已经完成。
- 分支差异：82 文件，+8467 / -455（相对基线）。
- 并发口径：core 与 desktop Vitest 均为 `--maxWorkers=2`。

## 实现结果

- 可信 `MemoryPrincipal` 与宿主 `MemoryAuthority` 贯穿主会话、worker、恢复、prompt hook、压缩与工具写入。
- 成员记忆按 `members/<id>/generations/<uuid>` 隔离；创建/恢复轮换世代，编辑/移除保留世代，legacy 继续使用原目录。
- 检索在正文读取、词法评分、embedding、排序、fallback 与注入前完成作用域过滤；embedding 后与返回前再次复核身份。
- 成员触发的项目/全局/成员写入、确定性 lessons、共享巩固与延迟 RECALL 强度账均在生命周期锁内复核后落盘。
- 空 member、伪造 metadata、模型提供世代、回退丢弃的权限/spawn、符号链接与大小写别名均 fail closed。
- 桌面面板只统计当前世代主题，排除 `MEMORY.md` 与 `memory-stats.json`。

## 最终提交验证

| 项目 | 结果 | 证据 |
|---|---:|---|
| 静态门（typecheck / boundary / docs / evidence-typecheck） | 4/4 exit 0 | `static-gates-5e9c1129.log` |
| 变异针脚审计 | 1699 条，0 阻断，0 失效指针，10 loose | `mutate-needles-5e9c1129.log` |
| 聚焦 core | 335/335，20 文件 | `focused-core-5e9c1129.json` |
| 聚焦 desktop | 93/93，6 文件 | `focused-desktop-5e9c1129.json` |
| 全量 core | 8591/8591，729 文件 | `full-core-5e9c1129.json` |
| 全量 desktop | 2880/2882，438 文件；仅两项 CDS 上游漂移 | `full-desktop-5e9c1129.json` |
| 定向变异 | 24/24 killed，48 次判卷 spawn，0 坏选择子 | `mutations-5e9c1129.log` |
| 验收矩阵 | 17/17 映射到通过用例 | `acceptance-matrix-5e9c1129.json` |
| HEAD 认证 | 25/26 认证门通过；唯一红为已知 CDS `desktop-test`；core 8591/8591 | `head-cert-5e9c1129.log` |
| 全量 40 门 | 37/40 通过；红：`head-cert-check`、`mutate-verify`、`desktop-test`；6 项未证 | `full-gates-5e9c1129.log` |

## 已知外部阻断

全量 desktop 的两项失败均来自 `apps/desktop/tests/cds-upstream-drift.test.ts`，原始错误为 `没能从构建包里还原 tokens.vanilla.css`。本机 Claude 为 `7.37095.0`（asar `1aecd637…`），仓库记录为 `6.6395.1`（asar `a20c7f9f…`）。这是 CDS 上游漂移，不是记忆回归；本批没有手改 vendored tokens，需另开 CDS 重抽取批次。

全表变异另有 4 条基线存活：`budget-worker-priced-at-session-tier`、`spent-usd-claims-calibrated`、`goal-window-prices-worker-at-session-tier`、`rp-debt-prefix-not-checked`。它们不在记忆隔离 diff 的改动面，属于 goal/budget/repo-policy 的既有验证缺口，已纳入后续优化候选；本批不把 `mutate-verify` 写成通过。

## 自审清单

- `RunRequest` 无 `member` 或世代字段。
- 模型可见的 remember 参数只有 `scope=member`，没有世代参数；成员与世代由可信主体解析。
- 没有新增事件类型；新增的是严格授权读取与既有 `session_meta_update` 字段。
- 没有新增 IPC 通道；v82 仅在既有 `teamMemberSave` 上增加可信 `restore` 动作。
- 旧世代文件在移除后保留，同名恢复创建新空世代。
- `outputs/` 证据均为非 TypeScript 文件。
- 独立最终 reviewer 曾因远端 `403 Billing daily count exceeded` 未返回报告，记为 review-unverified；控制器完成了直接 diff/spec 自审，并把发现的安全缺口以 RED/GREEN 与变异锚点闭环。

## 收口状态

本批实现与验收矩阵已完成；全量门禁已据实收口为 `blocked`。未运行或失败项没有写成通过，后续优化批次继续处理 CDS 重抽取与 4 条基线变异存活。

# Cairn / DSH —— 现态

rev: 7568d71c

核对日期 2026-12-02（Asia/Shanghai）。主线 `tool` 已收齐全部在飞工作：批次 A（7.37095.0 重基线过渡态＋sandbox/lazy＋git-ops 加固）→ b1+auth 两线（协议 v83）→ **P1 九 task 全量＋P2 官方 Composer/Context/conversation 组件族收编**。CDS 基线钉现源 7.37095.0；6.28899.6 密封 PNG 语料已失，manifest、mask、几何与哈希留作历史封存。当前证据均覆盖工作树，不冒充提交或 HEAD 认证。

## 当前工作

### 工作树未提交：桌面改版 + 内核收尾（第 1345–1346 页）

- 桌面改版一批（设置页四组导航、壁纸折叠二级页、强调色收敛到三处、侧栏账户行整行、首页空状态四块居中、术语「会话→任务 / 通道→渠道」、对话页 680 列与悬浮输入卡）仍是**未提交工作树证据**，未做 HEAD 认证。
- 内核收尾（第 1346 页）：`src/events/log.ts` 增量重放改按 **0x0a 字节边界**切行（`scanCompletedLines` / `readRangeSync` / `adjudicateTail` / `mergeMidBad`），修掉 decode 有损导致的 `cached.offset` 漂移——非法 UTF-8 会让一条合法事件被静默吞掉；反重力 worktree 另五个文件已确认在主线。`Composer.tsx` / `strings.ts` 拆回 1200 行帽下。
- 门禁：`renderer-layer-check` 绿、`typecheck` 0 报错、事件重放五文件 79 条全绿、核心 736 文件 / 8689 条全绿、桌面 3191/3197（4 红为 P1/P2 证据代际陈旧）、`desktop-boundary-check`／`evidence-typecheck`／`docs-check` 绿。


### Claude Desktop 1:1 复刻（ADR 0019）

- P1 完成：双语 locale 运行时、SessionHeader（52px 实色，TitleBar/壁纸/玻璃退役）、会话级 Claude/Code surface mode（sidecar 持久化）、NewSessionHome 两卡首屏。侧栏已收敛为新会话、搜索、会话列表与账户；Claude/Code 不再是常驻外观开关，而是 Composer「开发工具」里的上下文权限模式。证据见 `apps/desktop/outputs/claude-parity-p1-2026-11-25/summary.json`。
- P2 实现完成：官方 ComposerDock/Editor/Chin、Context 三分区窗格、conversation 官方面、环境行/worktree 行、post-send suggestions、ComposerNotices、Queue 官方 dock 嵌套均已接线；审批标题与工具描述随 runtime locale 切换。Composer 底栏统一为附件、开发工具、模型、用量、发送；环境、文件夹、worktree、权限收进开发工具弹层，顶栏 Terminal/File/Browser/Changes 收进单一工作台工具菜单。
- P2 Task 7 证据已改为官方几何清单驱动：Composer 接缝、240px Context 与 header/sidebar 几何由 `apps/desktop/outputs/claude-parity-reference-2026-11-29/official-geometry.json` 钉住；几何匹配与像素签收是两道独立门，几何通过不再自动把任意像素差记为 `fixed`。部分调试运行写独立目录，不再覆盖正式证据。
- **P2 Task 7 视觉签收仍未闭合**：当前官方 add/model/permissions 截图是新会话首页态，不是会话态；queue/notice/approval/post-send/Effort/Usage/narrow-window/Context 等运行时态仍缺官方像素参考。缺失清单与未验证项见 `apps/desktop/outputs/claude-parity-p2-2026-11-27/summary.json`，不得用候选自测几何替代官方证据。

### bot ＋ 通道（v81 已提交；团队/IM 接线已收编）

- b1 线：成员 run 配置透传、群波次真实写回、IM 同连接串行/pending/失败可见、回复边界、fail-closed 会话根。
- auth 线：工具授权/侧聊取消 fail-closed、事件短写补全、预算保留、**记忆身份隔离线完整实现**、threshold predictions。

## 未决（业主）

- P1/P2 证据重签（`parity:p1` / `parity:p2` + 四探针重跑）：桌面 4 条红全是证据代际陈旧，重跑即清——按业主 2026-12-01 的「暂不重封基线」暂不动。
- P2 Task 7：补齐或明确接受缺失的官方会话菜单与运行时态参考；在此之前只认实现与语义/几何证据，不认全量像素一比一。
- 微信扫码全流程真机目验；内测许可与第三方素材外部分发权限发版前确认；ADR 0016 重复 id metadata 归属裁决（第 1241 页）。

## 代码入口

- 核心在 `src/`（IM 通道核心在 `src/im/`），应用服务在 `src/main/`，桌面在 `apps/desktop/`。依赖方向与 IPC 规则见 `AGENTS.md`；IM 密钥纪律：连接记录只有 safeStorage 键名。
- 桌面视觉契约见 `apps/desktop/design/desktop-design-spec.md`，稳定符号见 [CODE-WIKI](docs/CODE-WIKI.md)；P1/P2 计划与 spec 在 docs/superpowers/。

## 下一步

1. 关闭 P2 Task 7 官方参考缺口：会话态 Add/Model/Permissions 与全局状态矩阵；缺口未闭合前不宣称全量像素签收。
2. P3 设置窗口；长任务控制面实现；P4 CLI Import；P5 HEAD 认证补做。

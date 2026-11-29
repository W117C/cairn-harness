# Cairn / DSH —— 现态

rev: eb018047

核对日期 2026-11-29（Asia/Shanghai）。主线 `tool` 已收齐全部在飞工作：批次 A（7.37095.0 重基线过渡态＋sandbox/lazy＋git-ops 加固）→ b1+auth 两线（协议 v83）→ **P1 九 task 全量＋P2 官方 Composer/Context/conversation 组件族收编**（a5874c3a 抢救固化→merge→快照 512f14ab→红尾清零收尾提交）。CDS 基线钉现源 7.37095.0（6.28899.6 密封缓存已失，reference-css.json 留作历史封存）。桌面 460 文件 / 3142 条全绿（2 skip＝丢失工件 skipIf 守护）；核心 731 文件 / 8662 条全绿；四探针全绿重签；boundary/layer/docs-check 绿。

## 当前工作

### Claude Desktop 1:1 复刻（ADR 0019）

- P1 完成：双语 locale 运行时、SessionHeader（52px 实色，TitleBar/壁纸/玻璃退役）、侧栏四行＋Mode 控制、会话级 Claude/Code surface mode（sidecar 持久化）、NewSessionHome 两卡首屏。
- P2 半程：官方 ComposerDock/Editor/Chin、Context 三分区窗格、conversation 官方面（TurnStatus/MessageActions/AskUserQuestion）已入库；**环境行/worktree 行已接线点亮**（composer-actions 纯函数路由＋浮层互斥槽两层扩充，eb018047）；Task 6/7 余面（ComposerNotices/Queue/WorkspaceControls 官方件、post-send suggestions）待做。
- 唯一在册红面＝**重封欠账**：P0 密封 6.28899.6 截图随 gitignored 缓存丢失，smoke 19 条像素/几何预期红＋P2 语料四格 accounting——全部登记在 checks/summary/gaps（'sealed-P0-corpus-loss'）；业主已同意按 P0 授权对 7.37095.0 重封（parity:seal）。

### bot ＋ 通道（v81 已提交；团队/IM 接线已收编）

- b1 线：成员 run 配置透传、群波次真实写回、IM 同连接串行/pending/失败可见、回复边界、fail-closed 会话根。
- auth 线：工具授权/侧聊取消 fail-closed、事件短写补全、预算保留、**记忆身份隔离线完整实现**、threshold predictions。

## 未决（业主）

- 微信扫码全流程真机目验；内测许可与第三方素材外部分发权限发版前确认；ADR 0016 重复 id metadata 归属裁决（第 1241 页）。

## 代码入口

- 核心在 `src/`（IM 通道核心在 `src/im/`），应用服务在 `src/main/`，桌面在 `apps/desktop/`。依赖方向与 IPC 规则见 `AGENTS.md`；IM 密钥纪律：连接记录只有 safeStorage 键名。
- 桌面视觉契约见 `apps/desktop/design/desktop-design-spec.md`，稳定符号见 [CODE-WIKI](docs/CODE-WIKI.md)；P1/P2 计划与 spec 在 docs/superpowers/。

## 下一步

1. P2 环境行接线（composer-actions 纯函数＋overlay 层扩充＋Chin 三槽＋WorkbenchView 接线）。
2. 重封 7.37095.0 参考语料（parity:seal），恢复 smoke 像素/几何横账、P2 accounting 与 summary 分类账。
3. P3 设置窗口；长任务控制面实现；HEAD 认证补做。

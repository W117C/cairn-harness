# Cairn / DSH —— 现态

rev: d230eb99

核对日期 2026-11-29（Asia/Shanghai）。两线已整合入 `integration/auth-closure-20261129`（基座 tool@f0db1f8a）：merge 20465963 收 b1 线（B2 团队/IM 运行时接线，协议 81→82）——成员 run 配置透传（model/thinking/workdir，权限不宽于 maxMode）；群波次真实写回（assistant_message.agent_id，写回失败即停）；IM 同连接串行、pending 计数、路由失败可见；回复边界 afterEventId；defaultSessionsRoot fail-closed。merge d230eb99 收 auth 线 53 commits（协议 →83）——工具授权 fail-closed、侧聊取消 fail-closed、事件短写补全、预算保留、**记忆身份隔离线完整实现**、threshold predictions。四份真机证据按合并后 renderer 重签：CDS 0 错 / IME 6 绿 / 浮层互斥 5 绿 / 队列键 6 绿。typecheck 0；核心套件 730 文件 / 8648 条全绿（maxWorkers=2）；桌面 2922/2924 条绿（2 红为已登记的上游漂移对，解＝主树待提交的 CDS 重基线批次）。

## 分支拓扑（2026-11-29 盘点，第 1340 页）

- `tool` @ f0db1f8a：主线。b158425f / f0db1f8a 两笔无台账页（第 1340 页补记）。
- `integration/b1-closure-20261129` @ 3caf07d4：b1 线整合分支（协议 v82）。
- `integration/auth-closure-20261129` @ d230eb99：auth 线整合分支（协议 v83）——依次包含 b1 线与本线（53 commits：授权 fail-closed／侧聊取消／事件短写／预算保留／**记忆身份隔离线完整实现**／threshold predictions），主树脏批次提交后 tool 一次 ff 即收两线。
- 主树脏批次（11-28 会话）：CDS 重基线 6.6395.1→7.37095.0（.cds-stage/ 缓存）＋ git-ops 克隆加固＋四份证据重签＋旧设计轮 PNG 退役（清单第 1340 页）。
- P1 复刻线未开工；CDS 基线策略（钉 6.28899.6 vs 跟随 7.37095.0）裁决后更新 P1 计划 Task 1 并开工。

## 未决（业主）

- 微信扫码全流程真机目验（扫码 → 确认 → 外部消息进主 bot 会话 → 回信出通道）。
- 图片/文件消息 V1 不收（weixin 只收文本与语音转写；图片走 CDN＋AES 面，按需再做）。
- 玻璃观感与其余通道真机全流程目验（第 1318 页 §五）。
- 助手行 fluid stop 右缘、设置分段控件强调色边界（沿第 1316 页）。
- 内测许可与第三方素材外部分发权限发版前确认；ADR 0016 重复 id metadata 归属裁决（第 1241 页）。

## 代码入口

- 核心在 `src/`（IM 通道核心在 `src/im/`），应用服务在 `src/main/`，桌面在 `apps/desktop/`。依赖方向与 IPC 规则见 `AGENTS.md`；IM 密钥纪律：连接记录只有 safeStorage 键名。
- 桌面视觉契约见 `apps/desktop/design/desktop-design-spec.md`，稳定符号见 [CODE-WIKI](docs/CODE-WIKI.md)。

## 下一步

1. 主树脏批次提交后，tool 一次 ff 到 integration/auth-closure-20261129（同时收入 b1 线与 auth 线）。
2. CDS 基线策略裁决（钉 6.28899.6 vs 跟随 7.37095.0）→ 主树重基线批次入库，上游漂移对转绿。
3. CDS 基线裁决后 P1 开工（9 tasks，计划在 docs/superpowers/plans/2026-11-25-claude-parity-p1-shell-home.md）。
4. 长任务控制面实现（设计已入库 b158425f）。

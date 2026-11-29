# Cairn / DSH —— 现态

rev: 14ae2c8c

核对日期 2026-11-29（Asia/Shanghai）。主线 `tool` 已收齐全部在飞工作：批次 A（CDS 7.37095.0 重基线 + sandbox/lazy 加固 + git-ops 克隆加固，ab6418e7）→ b1+auth 两线 merge（14ae2c8c，协议 v83）→ 本 merge 收入 P1+P2 复刻实现（a5874c3a：P1 九个 task 全量 + P2 官方 Composer/Context/conversation 组件族，vendored CDS 钉回 sealed 6.28899.6）。四份真机证据按合并后 renderer 重签：CDS 0 错 / IME 6 绿 / 浮层互斥 5 绿 / 队列键 6 绿。

## 分支拓扑（2026-11-29）

- `tool`：主线。全部在飞线已收齐；台账页 1340/1341/1342 逐批记录。
- `feat/claude-parity-p0-20261124` @ a5874c3a：P1+P2 wip 固化分支（已被 tool 收编，保留作历史）。
- P2 尾巴：composer-running、runtime computed styles、connectors、context-details、post-send suggestions 证据缺口未补；P3 设置窗口、P4 CLI 导入、P5 全表面矩阵未开工（见第 1342 页）。

## 未决（业主）

- 微信扫码全流程真机目验（扫码 → 确认 → 外部消息进主 bot 会话 → 回信出通道）。
- 图片/文件消息 V1 不收（weixin 只收文本与语音转写；图片走 CDN＋AES 面，按需再做）。
- 内测许可与第三方素材外部分发权限发版前确认；ADR 0016 重复 id metadata 归属裁决（第 1241 页）。

## 代码入口

- 核心在 `src/`（IM 通道核心在 `src/im/`），应用服务在 `src/main/`，桌面在 `apps/desktop/`。依赖方向与 IPC 规则见 `AGENTS.md`；IM 密钥纪律：连接记录只有 safeStorage 键名。
- 桌面视觉契约见 `apps/desktop/design/desktop-design-spec.md`，稳定符号见 [CODE-WIKI](docs/CODE-WIKI.md)。

## 下一步

1. P2 收尾：composer-running/runtime computed styles/connectors/context-details/post-send suggestions 五个证据缺口（gaps.json 已登记）。
2. P3 设置窗口（官方 11 项导航 + Cairn 分区重映射）。
3. 长任务控制面实现（设计已入库 b158425f）。
4. HEAD 认证补做（mutate-verify/head-cert 测 HEAD）。

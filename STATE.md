# Cairn / DSH —— 现态

rev: 87298312

核对日期 2026-12-08（Asia/Shanghai）。实时门禁与全仓统计以 `pnpm facts`、`pnpm gates` 与 `pnpm --dir apps/desktop verify` 为准；当前分支已提交 Codex 前端重构（Batch 1–3）与桌面骨架收口（ADR 0021，四批），尚未完成 HEAD 认证；其余在飞脏文件保留于工作树。

## 当前工作

### 已提交（待 HEAD 认证）：桌面骨架收口（ADR 0021，四批 + 两处修正）

- **契约**：[ADR 0021](docs/adr/0021-desktop-skeleton-contract.md) 定「每类信息只有一个主场」，机器面收在 `derived/skeleton.ts`，判卷 `tests/skeleton-contract.test.tsx` 钉四件事：顶栏控件集合、右栏固定页签集合、指挥台 ≤2 层、中栏保底 520。ADR 0020 的「四页签」「五按钮」两项已标注被取代。
- **右栏**：概览页下架（`OverviewPane` / `session-overview` 删除）；固定 `改动/文件/浏览器` + 可关临时页 `会话预览/团队/旁聊/插件`，只有一个 `PaneDock`；插件面板从独立第四列并入，`PluginSidebar` 与 `.mod-sidebar` 一组 CSS 删除，`⌘⌥B` 改为开右栏并切插件页。
- **顶栏**：收成 4 个控件（改动 / 终端 / 右栏开关 / ⋮），⋮ 去掉重复的「显示/隐藏右栏」、收进「目录」；目标胶囊与运行状态胶囊下架（`WorkStatusPanel` 删除），只留一枚「在跑」小点。
- **指挥台**：门卡在场时进度条收成一行；`NoticeStrip` 改走 `toast.notice`（时长单源在 `toast.ts`）。
- **宽度让路**：`widthPlanForInspector` 三级（不动 / 收左栏 / 覆盖层）；中栏 `minSize` 读 `CENTER_MIN_PX`，chrome 不再自己写 764。

### 历史主线（已并入 HEAD）

- 视觉体系转向 Codex 工程工作台（ADR 0020）；内核事件重放按字节边界切行、bot + 通道（含记忆身份隔离与群波次写回）、桌面权限闸门与 `ipc-protocol` 冻结均已落入主线提交。

## 未决（业主）

- 是否删除或归档盘上残留的 `vendor/cds-official/` 与历史 `cds:*` / `parity:*` 脚本及测试中的历史基线项。
- 本轮骨架收口与预存脏文件的分拆提交与 HEAD 认证。
- ADR 0016 重复 id metadata 归属裁决与内测许可对外分发确认。

## 代码入口

- 核心与 IM 通道：`src/`（`src/main/` 为应用服务），依赖边界见 `AGENTS.md`。
- 桌面端：`apps/desktop/`，骨架契约见 [ADR 0021](docs/adr/0021-desktop-skeleton-contract.md) 与 `src/renderer/derived/skeleton.ts`；视觉与主题入口为 `codex-palette.css`、`tokens.css` 与 `cairn-theme.css`。
- 历史设计盘点见 [DESIGN](apps/desktop/DESIGN.md)，稳定符号见 [CODE-WIKI](docs/CODE-WIKI.md)。

## 下一步

1. 骨架四批已过 `pnpm --dir apps/desktop verify`（0 新增失败）、`pnpm docs-check`，并出 880 / 1280 / 1600 实机截图（`apps/desktop/screenshots/skeleton-*`）。
2. 待后续完成 HEAD 认证（`pnpm head-cert-check` / `pnpm mutate-verify`）及按业主裁决处理 `vendor/cds-official/` 去留。
3. 视觉打磨按 ADR 0021 的约定排在骨架之后。

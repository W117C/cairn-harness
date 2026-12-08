# Cairn / DSH —— 现态

rev: 9078e860

核对日期 2026-12-08（Asia/Shanghai）。实时门禁与全仓统计以 `pnpm facts`、`pnpm gates` 与 `pnpm --dir apps/desktop verify` 为准；当前分支已提交 Codex 前端重构（Batch 1–3），尚未完成 HEAD 认证；其余在飞脏文件保留于工作树。

## 当前工作

### 已提交（待 HEAD 认证）：桌面前端 Codex 化重构（Batch 1–3）

- **视觉体系转向（ADR 0020）**：从 Claude Desktop 1:1 复刻（ADR 0019）切换为自有 Codex 工程工作台语言（冷中性明暗双盘、纯无衬线与等宽字体栈、高对比单色主按钮、1px 细描边、`color-scheme` 与标准滚动条）；`main.tsx` 已摘除外部皮肤与适配器样式导入，实测指标由 `codex-palette.css` / `tokens.css` / `cairn-theme.css` 单源承担。
- **多栏外壳与交互升级**：会话头收紧并增加高频工作台快切（改动 / 终端 / 文件 / 浏览器 / 目录）；右侧工作台简化为单行四页签与比例宽度持久化；终端迁入中栏底部可拖拽抽屉并保活 PTY；修复内置浏览器最大化越界与原生视图 Esc 透传；侧栏突出项目与线程层级并展示实时改动数。
- **对话流、首页与思考滑块**：首页收敛为紧凑工作台锚与无衬线标题；过程带拆出 `ProcessBand.tsx` 与纯投影 `process-summary.ts`，支持动词短语分隔聚合、收起态悬停预览、子项折叠与输出截断；模型菜单集成原生 `<input type="range">` 思考强度滑块。
- **测试契约迁移**：同步迁移桌面受影响的单文件源码测试与设计契约判卷至 Codex 新规格，经 `expect-count-guard` 核查无断言缩水，并保持 `renderer-layer-check` 零新增违例。

### 历史主线（已并入 HEAD）

- 内核事件重放按字节边界切行、bot + 通道（含记忆身份隔离与群波次写回）、桌面权限闸门与 `ipc-protocol` 冻结均已落入主线提交。

## 未决（业主）

- 是否删除或归档盘上残留的 `vendor/cds-official/` 与历史 `cds:*` / `parity:*` 脚本及测试中的历史基线项。
- 本轮 Codex 桌面前端重构三批改动与预存脏文件的分拆提交与 HEAD 认证。
- ADR 0016 重复 id metadata 归属裁决与内测许可对外分发确认。

## 代码入口

- 核心与 IM 通道：`src/`（`src/main/` 为应用服务），依赖边界见 `AGENTS.md`。
- 桌面端：`apps/desktop/`，视觉与主题入口为 `codex-palette.css`、`tokens.css` 与 `cairn-theme.css`，设计决策见 [ADR 0020](docs/adr/0020-codex-workbench-design.md)。
- 历史设计盘点见 [DESIGN](apps/desktop/DESIGN.md)，稳定符号见 [CODE-WIKI](docs/CODE-WIKI.md)。

## 下一步

1. 已通过 `pnpm --dir apps/desktop verify`、`pnpm desktop-boundary-check`、`pnpm docs-check` 与 Electron 实机截图验收（见当前对话交付记录）。
2. 待后续完成 HEAD 认证（`pnpm head-cert-check` / `pnpm mutate-verify`）及按业主裁决处理 `vendor/cds-official/` 去留。

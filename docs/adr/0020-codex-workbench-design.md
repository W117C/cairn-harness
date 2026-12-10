# ADR 0020：桌面端转向自有 Codex 工程工作台设计语言

- **状态**：**Accepted**（2026-12-08，业主裁定重塑桌面视觉与布局）
- **部分作废（2026-12-08）**：右侧工作台「四页签（含详情/概览）」与「顶栏五按钮」两项已由 [ADR 0021](0021-desktop-skeleton-contract.md) 取代（去概览、固定三页 + 可关临时页、顶栏收成 4 个控件、插件并入右栏）。视觉体系与紧凑顶栏仍以本 ADR 为准。
- **日期**：2026-12-08
- **替代关系**：取代 [ADR 0019](0019-claude-desktop-1to1-design.md) 的视觉皮肤与多栏布局规范

## 裁决

桌面端视觉体系与外壳布局由 Claude Desktop 1:1 复刻正式转向自有 Codex 工程工作台设计语言：

1. **视觉系统**：采用冷中性纯白（亮色）与石墨灰阶（暗色）双主题（[codex-palette.css](../../apps/desktop/src/renderer/codex-palette.css) + [tokens.css](../../apps/desktop/src/renderer/tokens.css) + [cairn-theme.css](../../apps/desktop/src/renderer/cairn-theme.css)），全站 100% 无衬线 + 等宽字体栈，高对比单色主按钮，1px 细描边，标准滚动条，脱离外部 `dsh-claude-style` / `cds-adapter` 样式加载链路。**注（2026-12-10 业主裁恢复）**：`cds-adapter` / `cds-components` 两行 import 已加回 `main.tsx`（cairn-theme 之前）并补 body 三属性，官方薄重新进入产物；`dsh-claude-style` 仍脱链。脱链裁决的其余部分不变。
2. **紧凑顶栏**：会话头收紧至 42px 实色，右侧收敛为高频直达快切（改动 / 终端 / 文件 / 浏览器 / 目录 + 更多菜单，见 [HeaderQuickActions.tsx](../../apps/desktop/src/renderer/components/HeaderQuickActions.tsx)）。
3. **多栏工作台与终端抽屉**：
   - 右侧工作台扁平化为单行四页签（改动 / 文件 / 浏览器 / 详情，[ContextPane.tsx](../../apps/desktop/src/renderer/components/context/ContextPane.tsx)），比例制宽（默认 36%，范围 28%–55%，最小 340px，[inspector-ratio.ts](../../apps/desktop/src/renderer/derived/inspector-ratio.ts)）；
   - 终端独立为中栏底部可拖拽抽屉（[TerminalDrawer.tsx](../../apps/desktop/src/renderer/components/TerminalDrawer.tsx)，140–520px，收起保活 PTY）；
   - 修复内置浏览器最大化越界问题并支持 `WebContentsView` 的 Esc 键恢复（[browser-host.ts](../../apps/desktop/src/main/browser-host.ts)）。
4. **项目线程侧栏**：展示按项目分组的线程视图（单项目亦显示文件夹标题与悬浮 `+` 新建线程按钮，[SidebarProjectGroup.tsx](../../apps/desktop/src/renderer/components/SidebarProjectGroup.tsx)），单行线程条目配真实改动徽标。
5. **对话流与输入区**：
   - 首页收紧为 26px 单色标 + 22px 无衬线标题与 30px 紧凑 Composer 控制芯片；
   - 过程带拆入 [ProcessBand.tsx](../../apps/desktop/src/renderer/components/ProcessBand.tsx)，动作类别以 `" · "` 聚合为语义动词短语，支持 300ms 收起态悬停预览、默认 8 条子项截断、子项展开去卡套卡及 12 行输出折叠；
   - 模型菜单接入原生 `<input type="range">` 思考强度滑块（[ThinkingEffortSlider.tsx](../../apps/desktop/src/renderer/components/ThinkingEffortSlider.tsx)），严格跟随当前模型声明档位。

## 遗留项管理

- `vendor/cds-official/` 与历史 parity 证据暂留盘，未删除未确认目录；待业主确认后再行决定是否整体归档清理。
- 原工程交互契约（`ExpectCountGuard`、IPC 协议、桌面边界约束与组件语义 `data-cds` 锚点）继续保留并随新设计更新对应测试判卷。

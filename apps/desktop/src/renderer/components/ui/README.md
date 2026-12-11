# 页面骨架（ui/）

2026-12-02 业主第 1 条：**先做共用组件，再逐页迁移。所有页面只能用这些组件。**

## 组件

| 组件 | 用途 | 约束 |
|---|---|---|
| `PageShell` | 页面标题 + 说明 + 内容列 | 内容列只有两档：`width="settings"` = 720，`width="list"` = 960。页面内不许再写 `max-width`。 |
| `Section` | 小节标题 + 卡片 | 小节之间 32，标题到卡片 8；这两个数只在这里定义。 |
| `Card` | 唯一的卡片形制 | 底 + 细描边 + 14 圆角。行式卡片不补上下内距（行自带 10），表单卡自动补 14。 |
| `ToggleRow` | 开关行 | 布尔值一律用它；不再写裸 `<input type="checkbox">`。 |
| `SelectRow` | 选择行 | 下拉选择一律用它（原生 `<select>`，设置行专用）。 |
| `UiSelect` | popover-listbox 选择器 | 专用原语：仅供需要自定义弹层/键盘导航的场景（如工具栏、浮层内）；**禁止**替代 `SelectRow` 做设置行（原生裁决见 `index.tsx` SelectRow 注释）。 |
| `UiDialog` | 原生 `<dialog>` 弹层 | 浮层外壳：焦点陷阱/Esc/遮罩；业务弹窗走它。 |
| `UiTooltip` | popover 提示 | `title=` 的替代：悬停/聚焦显示，Esc 关闭。 |
| `InputRow` | 输入行 | 名称在上、输入框占满卡片、说明在下；校验错误用 `error` 显示在行内。 |
| `Row` | 兜底行 | 只读值、按钮行用它；没有第四种行。 |
| `EmptyState` | 空状态 | **一个图标、一句话、一个操作**。不许再写第二句解释；动作能不给就不给。 |
| `ErrorBanner` | 错误 | 一句人话 + 「技术详情」折叠 + 可选重试/跳转。技术原文、环境变量名、内部术语只许住在这里。 |
| `NeedsSetup` | 前置说明 | 「还没轮到这一步」，不是坏了（没打开项目、没配市场地址）。**刻意不用错误色** —— 红色会让人去排查配置，而正确动作是去开项目 / 去配置。 |
| `TextInput` / `TextArea` | 输入框 | 统一暗色样式；页面里不再出现裸 `<input>` / `<textarea>` 的样式。密钥用 `uncontrolled`。 |
| `Button` | 按钮 | `default / primary / danger / ghost` 四档。 |
| `TechDetails` | 技术详情折叠 | 原始计数串、环境变量名、模型 id 这类术语的唯一去处。 |

## 页面迁移清单

- `PageFrame` 已改成 `PageShell(width="list")` 的兼容层（搜索 / 筛选 / 刷新映射到 `tools`）。
- 设置页的 `SettingsPage / SettingsSection / SettingsRow` 也是薄适配层；迁移 = 把调用点换成
  `PageShell / Section + Card / ToggleRow·SelectRow·InputRow·Row`。
- 页面标题由**外层**给（设置页由 `SettingsPanel`，主窗口由 `AppPageBody`），页面组件自己
  不再渲染第二个 `<h1>`。

## 文案

- 用户可见处不出现环境变量名（如 `M2D_MEMORY_HOME`）、协议名、内部代号；需要保留的放进
  `TechDetails`。
- 统一用词：子 Agent（不叫智能体）、Hooks（不叫钩子）、供应商（不叫通道）、任务（按
  2026-12-01 约定：新会话 → 新任务）。
